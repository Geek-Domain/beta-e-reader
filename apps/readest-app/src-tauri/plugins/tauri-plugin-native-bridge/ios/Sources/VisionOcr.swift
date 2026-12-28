import Foundation
import PDFKit
import UIKit
import Vision

struct OcrPdfPageArgs: Decodable {
  let filePath: String
  let pageIndex: Int
  let maxLongEdge: Int?
  let lang: String?
}

enum VisionOcrEngine {
  // Map Tesseract 3-letter ISO-639-2 codes used by the cross-platform UI to
  // Apple Vision BCP-47 recognition language identifiers.
  private static let codeToVision: [String: String] = [
    "eng": "en-US",
    "fra": "fr-FR",
    "spa": "es-ES",
    "deu": "de-DE",
    "por": "pt-BR",
    "ita": "it-IT",
    "nld": "nl-NL",
    "pol": "pl-PL",
    "rus": "ru-RU",
    "ara": "ar-SA",
    "chi_sim": "zh-Hans",
    "chi_tra": "zh-Hant",
    "jpn": "ja-JP",
    "kor": "ko-KR",
    "ukr": "uk-UA",
    "tur": "tr-TR",
    "vie": "vi-VN",
    "ind": "id-ID",
    "tha": "th-TH",
    "hin": "hi-IN",
    "swe": "sv-SE",
  ]

  private static let orderedCodes: [String] = [
    "eng", "fra", "spa", "deu", "por", "ita", "nld", "pol", "rus", "ara",
    "chi_sim", "chi_tra", "jpn", "kor", "ukr", "tur", "vie", "ind", "tha", "hin", "swe",
  ]

  private static func configuredRequest() -> VNRecognizeTextRequest {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    if #available(iOS 16.0, *) {
      request.revision = VNRecognizeTextRequestRevision3
    }
    return request
  }

  private static func supportedVisionSet() -> Set<String> {
    let request = configuredRequest()
    if let supported = try? request.supportedRecognitionLanguages() {
      return Set(supported)
    }
    return Set(["en-US"])
  }

  private static func matchVisionIdentifier(_ bcp47: String, in supported: Set<String>) -> String? {
    if supported.contains(bcp47) {
      return bcp47
    }
    let prefix = bcp47.split(separator: "-").first.map(String.init) ?? bcp47
    return supported.first { $0 == prefix || $0.hasPrefix("\(prefix)-") }
  }

  static func listSupportedLanguages() -> [[String: Any]] {
    let supported = supportedVisionSet()
    var results: [[String: Any]] = []
    var seen = Set<String>()
    for code in orderedCodes {
      guard let target = codeToVision[code] else { continue }
      if code == "eng" || matchVisionIdentifier(target, in: supported) != nil {
        if seen.insert(code).inserted {
          results.append([
            "code": code,
            "sizeBytes": 0,
            "bundled": true,
          ])
        }
      }
    }
    if !seen.contains("eng") {
      results.insert(["code": "eng", "sizeBytes": 0, "bundled": true], at: 0)
    }
    return results
  }

  static func ocrPdfPage(args: OcrPdfPageArgs) throws -> [String: Any] {
    let resolvedUrl: URL
    if args.filePath.hasPrefix("file://"), let parsed = URL(string: args.filePath) {
      resolvedUrl = parsed
    } else {
      resolvedUrl = URL(fileURLWithPath: args.filePath)
    }

    guard let document = PDFDocument(url: resolvedUrl) else {
      throw NSError(
        domain: "VisionOcrEngine",
        code: 1,
        userInfo: [NSLocalizedDescriptionKey: "Could not open PDF document at path."]
      )
    }
    guard args.pageIndex >= 0 && args.pageIndex < document.pageCount,
          let page = document.page(at: args.pageIndex)
    else {
      throw NSError(
        domain: "VisionOcrEngine",
        code: 2,
        userInfo: [NSLocalizedDescriptionKey: "Requested PDF page index is out of range."]
      )
    }

    let bounds = page.bounds(for: .mediaBox)
    let rawMax = max(bounds.width, bounds.height, 1.0)
    let targetLongEdge = CGFloat(min(max(args.maxLongEdge ?? 2200, 800), 3200))
    let scale = targetLongEdge / rawMax
    let pixelSize = CGSize(
      width: max(1.0, ceil(bounds.width * scale)),
      height: max(1.0, ceil(bounds.height * scale))
    )

    let format = UIGraphicsImageRendererFormat()
    format.scale = 1.0
    format.opaque = true
    let renderer = UIGraphicsImageRenderer(size: pixelSize, format: format)
    let image = renderer.image { ctx in
      UIColor.white.setFill()
      ctx.fill(CGRect(origin: .zero, size: pixelSize))
      let cg = ctx.cgContext
      cg.saveGState()
      cg.translateBy(x: 0, y: pixelSize.height)
      cg.scaleBy(x: scale, y: -scale)
      page.draw(with: .mediaBox, to: cg)
      cg.restoreGState()
    }

    guard let cgImage = image.cgImage else {
      throw NSError(
        domain: "VisionOcrEngine",
        code: 3,
        userInfo: [NSLocalizedDescriptionKey: "Failed to rasterize PDF page for OCR."]
      )
    }

    let request = configuredRequest()
    let supported = supportedVisionSet()
    let requestedHint = (args.lang ?? "eng").trimmingCharacters(in: .whitespacesAndNewlines)
    let langHint = requestedHint.isEmpty ? "eng" : requestedHint

    var visionLangs: [String] = []
    for rawPart in langHint.split(separator: "+") {
      let code = rawPart.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      guard let target = codeToVision[code] ?? (code.contains("-") ? code : nil),
            let matched = matchVisionIdentifier(target, in: supported)
      else { continue }
      if !visionLangs.contains(matched) {
        visionLangs.append(matched)
      }
    }

    if !visionLangs.isEmpty {
      request.recognitionLanguages = visionLangs
    } else if #available(iOS 16.0, *) {
      request.automaticallyDetectsLanguage = true
    }

    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
    try handler.perform([request])

    let observations = request.results ?? []
    if observations.isEmpty {
      return [
        "text": "",
        "confidence": 0.0,
        "rotationDeg": 0,
        "columnsDetected": 1,
        "langHint": langHint,
      ]
    }

    struct LineItem {
      let text: String
      let confidence: Double
      let box: CGRect
    }

    let items: [LineItem] = observations.compactMap { obs in
      guard let top = obs.topCandidates(1).first else { return nil }
      let cleaned = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !cleaned.isEmpty else { return nil }
      return LineItem(text: cleaned, confidence: Double(top.confidence), box: obs.boundingBox)
    }

    if items.isEmpty {
      return [
        "text": "",
        "confidence": 0.0,
        "rotationDeg": 0,
        "columnsDetected": 1,
        "langHint": langHint,
      ]
    }

    // Column-aware reading order using normalized bottom-left Vision coords.
    let leftItems = items.filter { $0.box.midX < 0.48 }
    let rightItems = items.filter { $0.box.midX > 0.52 }
    let spanningCount = items.filter { $0.box.minX < 0.48 && $0.box.maxX > 0.52 }.count
    let isTwoColumn =
      items.count >= 6
      && leftItems.count >= 2
      && rightItems.count >= 2
      && Double(spanningCount) / Double(items.count) < 0.15

    let readingComparator: (LineItem, LineItem) -> Bool = { a, b in
      let yDiff = abs(a.box.maxY - b.box.maxY)
      if yDiff > 0.015 {
        return a.box.maxY > b.box.maxY
      }
      return a.box.minX < b.box.minX
    }

    let ordered: [LineItem]
    let columnsDetected: Int
    if isTwoColumn {
      columnsDetected = 2
      let centerItems = items.filter { $0.box.midX >= 0.48 && $0.box.midX <= 0.52 }
      ordered =
        leftItems.sorted(by: readingComparator)
        + centerItems.sorted(by: readingComparator)
        + rightItems.sorted(by: readingComparator)
    } else {
      columnsDetected = 1
      ordered = items.sorted(by: readingComparator)
    }

    let joinedText = ordered.map(\.text).joined(separator: "\n")
    let avgConfidence = ordered.reduce(0.0) { $0 + $1.confidence } / Double(ordered.count)

    return [
      "text": joinedText,
      "confidence": avgConfidence,
      "rotationDeg": 0,
      "columnsDetected": columnsDetected,
      "langHint": langHint,
    ]
  }
}
