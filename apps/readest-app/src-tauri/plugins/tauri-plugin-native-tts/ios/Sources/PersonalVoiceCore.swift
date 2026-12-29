import CSherpaOnnx
import CryptoKit
import Foundation

struct PersonalVoiceError: Error, LocalizedError {
  let code: String
  init(_ code: String) { self.code = code }
  var errorDescription: String? { code }
}

final class CancelFlag {
  private let lock = NSLock()
  private var flag = false
  private var activeTask: URLSessionTask?

  func setActiveTask(_ task: URLSessionTask?) {
    lock.lock()
    activeTask = task
    let alreadyCancelled = flag
    lock.unlock()
    if alreadyCancelled {
      task?.cancel()
    }
  }

  func cancel() {
    lock.lock()
    flag = true
    let task = activeTask
    lock.unlock()
    task?.cancel()
  }

  var isCancelled: Bool {
    lock.lock()
    let v = flag
    lock.unlock()
    return v
  }
}

struct PersonalVoiceProfile: Codable {
  let id: String
  var name: String
  let lang: String
  let fingerprint: String
  var ready: Bool
}

enum PersonalVoiceCrypto {
  static func sha256Hex(_ data: Data) -> String {
    let digest = SHA256.hash(data: data)
    return digest.map { String(format: "%02x", $0) }.joined()
  }

  static func sha256File(_ url: URL) throws -> String {
    let handle = try FileHandle(forReadingFrom: url)
    defer { try? handle.close() }
    var hasher = SHA256()
    while true {
      let chunk = try handle.read(upToCount: 1024 * 1024)
      guard let data = chunk, !data.isEmpty else { break }
      hasher.update(data: data)
    }
    return hasher.finalize().map { String(format: "%02x", $0) }.joined()
  }
}

enum PersonalVoiceWav {
  static let referenceRate: Int32 = 24_000
  static let minReferenceBytes = 44
  static let maxReferenceBytes = 720_044
  static let maxReferenceBase64Length = 960_064
  static let minReferenceSamples = 120_000  // 5s @ 24kHz
  static let maxReferenceSamples = 360_000  // 15s @ 24kHz

  private static func readUInt32LE(_ bytes: [UInt8], _ offset: Int) -> UInt32 {
    UInt32(bytes[offset])
      | (UInt32(bytes[offset + 1]) << 8)
      | (UInt32(bytes[offset + 2]) << 16)
      | (UInt32(bytes[offset + 3]) << 24)
  }

  private static func readUInt16LE(_ bytes: [UInt8], _ offset: Int) -> UInt16 {
    UInt16(bytes[offset]) | (UInt16(bytes[offset + 1]) << 8)
  }

  static func decodeReferenceSamples(_ data: Data) throws -> [Float] {
    guard data.count >= minReferenceBytes && data.count <= maxReferenceBytes else {
      throw PersonalVoiceError("INVALID_REFERENCE_WAV")
    }
    let bytes = [UInt8](data)
    let riff = String(bytes: bytes[0..<4], encoding: .ascii)
    let waveFmt = String(bytes: bytes[8..<16], encoding: .ascii)
    let dataTag = String(bytes: bytes[36..<40], encoding: .ascii)
    guard riff == "RIFF", waveFmt == "WAVEfmt ", dataTag == "data" else {
      throw PersonalVoiceError("INVALID_REFERENCE_WAV")
    }
    let chunkSize = Int(readUInt32LE(bytes, 4))
    let fmtSize = readUInt32LE(bytes, 16)
    let audioFormat = readUInt16LE(bytes, 20)
    let channels = readUInt16LE(bytes, 22)
    let sampleRate = readUInt32LE(bytes, 24)
    let bitsPerSample = readUInt16LE(bytes, 34)
    let dataSize = Int(readUInt32LE(bytes, 40))

    guard chunkSize == bytes.count - 8,
      fmtSize == 16,
      audioFormat == 1,
      channels == 1,
      sampleRate == UInt32(referenceRate),
      bitsPerSample == 16,
      dataSize == bytes.count - 44,
      dataSize % 2 == 0
    else {
      throw PersonalVoiceError("INVALID_REFERENCE_WAV")
    }

    let sampleCount = dataSize / 2
    guard sampleCount >= minReferenceSamples && sampleCount <= maxReferenceSamples else {
      throw PersonalVoiceError("REFERENCE_DURATION_5_15")
    }

    var out = [Float]()
    out.reserveCapacity(sampleCount)
    var hasSignal = false
    for i in 0..<sampleCount {
      let off = 44 + i * 2
      let raw = Int16(bitPattern: readUInt16LE(bytes, off))
      let sample = Float(raw) / 32_768.0
      if abs(sample) > 0.001 {
        hasSignal = true
      }
      out.append(sample)
    }
    guard hasSignal else {
      throw PersonalVoiceError("SILENT_REFERENCE")
    }
    return out
  }

  static func encode(samples: UnsafePointer<Float>, count: Int, sampleRate: Int32) throws -> Data {
    guard sampleRate >= 8_000 && sampleRate <= 48_000 else {
      throw PersonalVoiceError("INVALID_SAMPLE_RATE")
    }
    guard count > 0 else {
      throw PersonalVoiceError("NO_GENERATED_AUDIO")
    }
    let maxSamples = Int(sampleRate) * 120
    guard count <= maxSamples else {
      throw PersonalVoiceError("OUTPUT_TOO_LONG")
    }

    let dataSize = count * 2
    var data = Data(capacity: 44 + dataSize)
    data.append(contentsOf: "RIFF".utf8)
    appendLE32(&data, UInt32(36 + dataSize))
    data.append(contentsOf: "WAVE".utf8)
    data.append(contentsOf: "fmt ".utf8)
    appendLE32(&data, 16)
    appendLE16(&data, 1)  // PCM
    appendLE16(&data, 1)  // mono
    appendLE32(&data, UInt32(sampleRate))
    appendLE32(&data, UInt32(sampleRate * 2))  // byte rate
    appendLE16(&data, 2)  // block align
    appendLE16(&data, 16)  // bits per sample
    data.append(contentsOf: "data".utf8)
    appendLE32(&data, UInt32(dataSize))

    for i in 0..<count {
      let s = samples[i]
      guard s.isFinite else {
        throw PersonalVoiceError("INVALID_AUDIO_SAMPLE")
      }
      let clamped = max(-1.0, min(1.0, s))
      let pcm = Int16((clamped * 32_767.0).rounded())
      let u = UInt16(bitPattern: pcm)
      data.append(UInt8(u & 0xff))
      data.append(UInt8((u >> 8) & 0xff))
    }
    return data
  }

  private static func appendLE32(_ data: inout Data, _ v: UInt32) {
    data.append(UInt8(v & 0xff))
    data.append(UInt8((v >> 8) & 0xff))
    data.append(UInt8((v >> 16) & 0xff))
    data.append(UInt8((v >> 24) & 0xff))
  }

  private static func appendLE16(_ data: inout Data, _ v: UInt16) {
    data.append(UInt8(v & 0xff))
    data.append(UInt8((v >> 8) & 0xff))
  }
}

private final class ExtractProgressBox {
  let cancelFlag: CancelFlag
  let onProgress: (Int64) -> Void
  var lastReported: Int64 = 0

  init(cancelFlag: CancelFlag, onProgress: @escaping (Int64) -> Void) {
    self.cancelFlag = cancelFlag
    self.onProgress = onProgress
  }
}

private let extractProgressBridge: bh_tar_progress_cb = { written, ctx in
  guard let raw = ctx else { return 1 }
  let box = Unmanaged<ExtractProgressBox>.fromOpaque(raw).takeUnretainedValue()
  if box.cancelFlag.isCancelled {
    return 0
  }
  if written - box.lastReported >= 1_048_576 {
    box.lastReported = written
    box.onProgress(written)
  }
  return 1
}

final class PersonalVoiceFiles {
  let rootDir: URL
  private let fm = FileManager.default

  init() {
    let base = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
      ?? fm.urls(for: .libraryDirectory, in: .userDomainMask).first!
    rootDir = base.appendingPathComponent("building-hub-voice", isDirectory: true)
    ensureDir(rootDir)
    excludeFromBackup(rootDir)
  }

  private func ensureDir(_ url: URL) {
    try? fm.createDirectory(at: url, withIntermediateDirectories: true)
  }

  private func excludeFromBackup(_ url: URL) {
    var copy = url
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? copy.setResourceValues(values)
  }

  // MARK: - Pocket Profiles

  var profilesDir: URL {
    let dir = rootDir.appendingPathComponent("personal-voices", isDirectory: true)
    ensureDir(dir)
    return dir
  }

  static func isValidProfileId(_ id: String) -> Bool {
    guard !id.isEmpty && id.count <= 80 else { return false }
    return id.unicodeScalars.allSatisfy { scalar in
      let v = scalar.value
      return (v >= 48 && v <= 57) || (v >= 65 && v <= 90) || (v >= 97 && v <= 122)
        || v == 95 || v == 45
    }
  }

  func profileDir(id: String) -> URL {
    profilesDir.appendingPathComponent(id, isDirectory: true)
  }

  func listProfiles() -> [PersonalVoiceProfile] {
    guard let entries = try? fm.contentsOfDirectory(
      at: profilesDir, includingPropertiesForKeys: [.isDirectoryKey], options: [.skipsHiddenFiles])
    else {
      return []
    }
    var result = [PersonalVoiceProfile]()
    for entry in entries {
      let id = entry.lastPathComponent
      guard PersonalVoiceFiles.isValidProfileId(id) else { continue }
      let metaUrl = entry.appendingPathComponent("profile.json")
      let wavUrl = entry.appendingPathComponent("reference.wav")
      guard fm.fileExists(atPath: wavUrl.path),
        let metaData = try? Data(contentsOf: metaUrl),
        let profile = try? JSONDecoder().decode(PersonalVoiceProfile.self, from: metaData)
      else {
        continue
      }
      result.append(profile)
    }
    return result.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
  }

  func saveProfile(id: String, name: String, wavData: Data) throws {
    guard PersonalVoiceFiles.isValidProfileId(id) else {
      throw PersonalVoiceError("INVALID_PROFILE_ID")
    }
    let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmedName.isEmpty && trimmedName.count <= 80 else {
      throw PersonalVoiceError("INVALID_PROFILE_NAME")
    }
    _ = try PersonalVoiceWav.decodeReferenceSamples(wavData)
    let hash = PersonalVoiceCrypto.sha256Hex(wavData)

    let dir = profileDir(id: id)
    let wavUrl = dir.appendingPathComponent("reference.wav")
    let metaUrl = dir.appendingPathComponent("profile.json")
    if fm.fileExists(atPath: wavUrl.path) {
      let existingHash = try PersonalVoiceCrypto.sha256File(wavUrl)
      if existingHash == hash {
        return
      }
      throw PersonalVoiceError("PROFILE_ALREADY_EXISTS")
    }

    ensureDir(dir)
    excludeFromBackup(dir)
    let tmpWav = dir.appendingPathComponent("reference.wav.tmp")
    let tmpMeta = dir.appendingPathComponent("profile.json.tmp")
    try wavData.write(to: tmpWav, options: .atomic)
    let profile = PersonalVoiceProfile(
      id: id, name: trimmedName, lang: "en", fingerprint: hash, ready: false)
    let metaData = try JSONEncoder().encode(profile)
    try metaData.write(to: tmpMeta, options: .atomic)
    if fm.fileExists(atPath: wavUrl.path) { try? fm.removeItem(at: wavUrl) }
    try fm.moveItem(at: tmpWav, to: wavUrl)
    if fm.fileExists(atPath: metaUrl.path) { try? fm.removeItem(at: metaUrl) }
    try fm.moveItem(at: tmpMeta, to: metaUrl)
  }

  func markProfileReady(id: String) {
    let dir = profileDir(id: id)
    let metaUrl = dir.appendingPathComponent("profile.json")
    guard let data = try? Data(contentsOf: metaUrl),
      var profile = try? JSONDecoder().decode(PersonalVoiceProfile.self, from: data),
      !profile.ready
    else { return }
    profile.ready = true
    if let updated = try? JSONEncoder().encode(profile) {
      try? updated.write(to: metaUrl, options: .atomic)
    }
  }

  func loadProfileReference(id: String, fingerprint: String) throws -> Data {
    guard PersonalVoiceFiles.isValidProfileId(id) else {
      throw PersonalVoiceError("PROFILE_NOT_FOUND")
    }
    let dir = profileDir(id: id)
    let wavUrl = dir.appendingPathComponent("reference.wav")
    let metaUrl = dir.appendingPathComponent("profile.json")
    guard fm.fileExists(atPath: wavUrl.path),
      let data = try? Data(contentsOf: metaUrl),
      let profile = try? JSONDecoder().decode(PersonalVoiceProfile.self, from: data),
      profile.fingerprint == fingerprint
    else {
      throw PersonalVoiceError("PROFILE_NOT_FOUND")
    }
    let actualHash = try PersonalVoiceCrypto.sha256File(wavUrl)
    guard actualHash == fingerprint else {
      throw PersonalVoiceError("PROFILE_HASH_MISMATCH")
    }
    return try Data(contentsOf: wavUrl)
  }

  func deleteProfile(id: String) {
    guard PersonalVoiceFiles.isValidProfileId(id) else { return }
    let dir = profileDir(id: id)
    try? fm.removeItem(at: dir)
  }

  // MARK: - Model Directory Checks

  func pocketDir() -> URL { rootDir.appendingPathComponent(PocketModelPin.dirName, isDirectory: true) }
  func kokoroDir() -> URL { rootDir.appendingPathComponent(KokoroModelPin.dirName, isDirectory: true) }
  func supertonicDir() -> URL {
    rootDir.appendingPathComponent(SupertonicModelPin.dirName, isDirectory: true)
  }

  func pocketInstalled() -> Bool {
    let dir = pocketDir()
    guard let marker = try? String(contentsOf: dir.appendingPathComponent("verified"), encoding: .utf8),
      marker.trimmingCharacters(in: .whitespacesAndNewlines) == PocketModelPin.sha256
    else { return false }
    return PocketModelPin.files.allSatisfy { name, info in
      let path = dir.appendingPathComponent(name).path
      guard let attrs = try? fm.attributesOfItem(atPath: path),
        let size = attrs[.size] as? NSNumber
      else { return false }
      return size.int64Value == info.0
    }
  }

  func verifyPocket() -> Bool {
    guard pocketInstalled() else { return false }
    let dir = pocketDir()
    return PocketModelPin.files.allSatisfy { name, info in
      guard let hash = try? PersonalVoiceCrypto.sha256File(dir.appendingPathComponent(name)) else {
        return false
      }
      return hash == info.1
    }
  }

  func kokoroInstalled() -> Bool {
    let dir = kokoroDir()
    guard let marker = try? String(contentsOf: dir.appendingPathComponent("verified"), encoding: .utf8),
      KokoroModelPin.acceptedInstalledSha256s.contains(
        marker.trimmingCharacters(in: .whitespacesAndNewlines))
    else { return false }
    return KokoroModelPin.requiredFiles.allSatisfy { name in
      let path = dir.appendingPathComponent(name).path
      guard let attrs = try? fm.attributesOfItem(atPath: path),
        let size = attrs[.size] as? NSNumber
      else { return false }
      return size.int64Value > 0
    }
  }

  func supertonicInstalled() -> Bool {
    let dir = supertonicDir()
    guard let marker = try? String(contentsOf: dir.appendingPathComponent("verified"), encoding: .utf8),
      marker.trimmingCharacters(in: .whitespacesAndNewlines) == SupertonicModelPin.sha256
    else { return false }
    return SupertonicModelPin.requiredFiles.allSatisfy { name in
      let path = dir.appendingPathComponent(name).path
      guard let attrs = try? fm.attributesOfItem(atPath: path),
        let size = attrs[.size] as? NSNumber
      else { return false }
      return size.int64Value > 0
    }
  }

  // MARK: - Download, Verify & Atomic Extract

  func installArchive(
    urlString: String,
    expectedBytes: Int64,
    expectedSha256: String,
    tarPrefix: String,
    destDir: URL,
    maxExtractedBytes: Int64,
    cancelFlag: CancelFlag,
    onProgress: @escaping (_ phase: String, _ bytes: Int64, _ totalBytes: Int64) -> Void,
    verifyExtracted: (URL) -> Bool
  ) throws {
    guard let url = URL(string: urlString), url.scheme?.lowercased() == "https" else {
      throw PersonalVoiceError("INVALID_MODEL_URL")
    }
    let stageRoot = rootDir.appendingPathComponent("staging-\(UUID().uuidString)", isDirectory: true)
    let archiveUrl = stageRoot.appendingPathComponent("archive.tar.bz2")
    let extractUrl = stageRoot.appendingPathComponent("extracted", isDirectory: true)
    defer { try? fm.removeItem(at: stageRoot) }

    ensureDir(stageRoot)
    ensureDir(extractUrl)
    excludeFromBackup(stageRoot)

    onProgress("downloading", 0, expectedBytes)
    try downloadHttpsStreaming(
      url: url,
      dest: archiveUrl,
      expectedBytes: expectedBytes,
      cancelFlag: cancelFlag,
      onBytes: { bytes in onProgress("downloading", bytes, expectedBytes) })

    if cancelFlag.isCancelled { throw PersonalVoiceError("VOICE_CANCELLED") }
    onProgress("verifying", expectedBytes, expectedBytes)

    let attrs = try fm.attributesOfItem(atPath: archiveUrl.path)
    let actualSize = (attrs[.size] as? NSNumber)?.int64Value ?? -1
    guard actualSize == expectedBytes else {
      throw PersonalVoiceError("MODEL_ARCHIVE_SIZE")
    }
    let actualSha = try PersonalVoiceCrypto.sha256File(archiveUrl)
    guard actualSha == expectedSha256 else {
      throw PersonalVoiceError("MODEL_ARCHIVE_HASH")
    }

    if cancelFlag.isCancelled { throw PersonalVoiceError("VOICE_CANCELLED") }
    onProgress("extracting", 0, maxExtractedBytes)

    let box = ExtractProgressBox(cancelFlag: cancelFlag) { written in
      onProgress("extracting", min(written, maxExtractedBytes), maxExtractedBytes)
    }
    let boxPtr = Unmanaged.passUnretained(box).toOpaque()
    let extractRc = withExtendedLifetime(box) {
      archiveUrl.path.withCString { archC in
        tarPrefix.withCString { prefixC in
          extractUrl.path.withCString { destC in
            bh_extract_tar_bz2_prefix(
              archC, prefixC, destC, maxExtractedBytes, extractProgressBridge, boxPtr)
          }
        }
      }
    }
    switch extractRc {
    case 0: break
    case -2: throw PersonalVoiceError("VOICE_CANCELLED")
    case -3: throw PersonalVoiceError("MODEL_ARCHIVE_LIMIT")
    case -4: throw PersonalVoiceError("MODEL_ARCHIVE_UNSAFE")
    default: throw PersonalVoiceError("MODEL_EXTRACT_FAILED")
    }

    if cancelFlag.isCancelled { throw PersonalVoiceError("VOICE_CANCELLED") }
    onProgress("verifying", 1, 1)

    let markerUrl = extractUrl.appendingPathComponent("verified")
    try expectedSha256.write(to: markerUrl, atomically: true, encoding: .utf8)

    guard verifyExtracted(extractUrl) else {
      throw PersonalVoiceError("MODEL_FILES_INCOMPLETE")
    }

    let backupUrl = rootDir.appendingPathComponent("backup-\(UUID().uuidString)", isDirectory: true)
    let hadExisting = fm.fileExists(atPath: destDir.path)
    if hadExisting {
      try fm.moveItem(at: destDir, to: backupUrl)
    }
    do {
      try fm.moveItem(at: extractUrl, to: destDir)
      excludeFromBackup(destDir)
      if hadExisting { try? fm.removeItem(at: backupUrl) }
    } catch {
      if hadExisting && fm.fileExists(atPath: backupUrl.path) && !fm.fileExists(atPath: destDir.path) {
        try? fm.moveItem(at: backupUrl, to: destDir)
      }
      throw error
    }
  }

  private func downloadHttpsStreaming(
    url: URL,
    dest: URL,
    expectedBytes: Int64,
    cancelFlag: CancelFlag,
    onBytes: @escaping (Int64) -> Void
  ) throws {
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 60
    config.timeoutIntervalForResource = 600

    final class StreamState {
      let lock = NSLock()
      var error: Error?
      var done = false
    }

    let state = StreamState()
    let sem = DispatchSemaphore(value: 0)
    var request = URLRequest(url: url)
    request.httpMethod = "GET"
    request.setValue("beta-e-reader-ios", forHTTPHeaderField: "User-Agent")

    final class FileDownloadDelegate: NSObject, URLSessionDataDelegate, URLSessionTaskDelegate {
      let dest: URL
      let expectedBytes: Int64
      let cancelFlag: CancelFlag
      let onBytes: (Int64) -> Void
      let state: StreamState
      let sem: DispatchSemaphore
      var handle: FileHandle?
      var written: Int64 = 0
      var lastReport: Int64 = 0
      var redirects = 0

      init(
        dest: URL,
        expectedBytes: Int64,
        cancelFlag: CancelFlag,
        onBytes: @escaping (Int64) -> Void,
        state: StreamState,
        sem: DispatchSemaphore
      ) {
        self.dest = dest
        self.expectedBytes = expectedBytes
        self.cancelFlag = cancelFlag
        self.onBytes = onBytes
        self.state = state
        self.sem = sem
      }

      func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
      ) {
        redirects += 1
        guard redirects <= 6, let scheme = request.url?.scheme?.lowercased(), scheme == "https" else {
          state.lock.lock()
          state.error = PersonalVoiceError("MODEL_REDIRECT_REJECTED")
          state.lock.unlock()
          completionHandler(nil)
          return
        }
        completionHandler(request)
      }

      func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
      ) {
        if cancelFlag.isCancelled {
          completionHandler(.cancel)
          return
        }
        guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
          state.lock.lock()
          state.error = PersonalVoiceError("MODEL_DOWNLOAD_HTTP")
          state.lock.unlock()
          completionHandler(.cancel)
          return
        }
        FileManager.default.createFile(atPath: dest.path, contents: nil)
        do {
          handle = try FileHandle(forWritingTo: dest)
          completionHandler(.allow)
        } catch {
          state.lock.lock()
          state.error = error
          state.lock.unlock()
          completionHandler(.cancel)
        }
      }

      func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        if cancelFlag.isCancelled {
          dataTask.cancel()
          return
        }
        if written + Int64(data.count) > expectedBytes + 1_048_576 {
          state.lock.lock()
          state.error = PersonalVoiceError("MODEL_ARCHIVE_SIZE")
          state.lock.unlock()
          dataTask.cancel()
          return
        }
        guard let h = handle else { return }
        do {
          try h.write(contentsOf: data)
          written += Int64(data.count)
          if written - lastReport >= 524_288 {
            lastReport = written
            onBytes(written)
          }
        } catch {
          state.lock.lock()
          state.error = error
          state.lock.unlock()
          dataTask.cancel()
        }
      }

      func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        didCompleteWithError error: Error?
      ) {
        try? handle?.close()
        handle = nil
        state.lock.lock()
        if state.error == nil {
          if cancelFlag.isCancelled {
            state.error = PersonalVoiceError("VOICE_CANCELLED")
          } else if let error = error {
            state.error = error
          }
        }
        state.done = true
        state.lock.unlock()
        sem.signal()
      }
    }

    let dlDelegate = FileDownloadDelegate(
      dest: dest,
      expectedBytes: expectedBytes,
      cancelFlag: cancelFlag,
      onBytes: onBytes,
      state: state,
      sem: sem)
    let dlSession = URLSession(configuration: config, delegate: dlDelegate, delegateQueue: nil)
    defer { dlSession.invalidateAndCancel() }
    let task = dlSession.dataTask(with: request)
    cancelFlag.setActiveTask(task)
    defer { cancelFlag.setActiveTask(nil) }
    task.resume()
    sem.wait()

    state.lock.lock()
    let err = state.error
    state.lock.unlock()
    if let err = err {
      throw err
    }
  }
}
