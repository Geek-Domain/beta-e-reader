import Foundation
import Tauri
import UIKit

struct PersonalVoiceArgs: Decodable {
  let action: String?
  let id: String?
  let name: String?
  let reference: String?
  let fingerprint: String?
  let text: String?
  let requestId: String?
}

final class PersonalVoiceCommands {
  private let files = PersonalVoiceFiles()
  private let worker = DispatchQueue(
    label: "com.geekdomain.betaereader.personal-voice", qos: .userInitiated)

  private let kokoroEngine = KokoroOfflineEngine()
  private let supertonicEngine = SupertonicOfflineEngine()
  private let pocketEngine = PocketOfflineEngine()

  private let stateLock = NSLock()
  private var jobs = [String: CancelFlag]()
  private var cancelledRequests = [String]()
  private var refCache = [String: [Float]]()
  private var refOrder = [String]()

  private var progressActive = false
  private var progressTarget = ""
  private var progressPhase = ""
  private var progressBytes: Int64 = 0
  private var progressTotalBytes: Int64 = 0
  private var memoryObserver: NSObjectProtocol?

  var isSupported: Bool {
    #if arch(arm64) && os(iOS)
      return true
    #else
      return false
    #endif
  }

  init() {
    memoryObserver = NotificationCenter.default.addObserver(
      forName: UIApplication.didReceiveMemoryWarningNotification,
      object: nil,
      queue: nil
    ) { [weak self] _ in
      self?.worker.async {
        self?.closeAllEngines()
      }
    }
  }

  deinit {
    if let obs = memoryObserver {
      NotificationCenter.default.removeObserver(obs)
    }
    closeAllEngines()
  }

  private func closeAllEngines() {
    pocketEngine.close()
    kokoroEngine.close()
    supertonicEngine.close()
    refCache.removeAll()
    refOrder.removeAll()
  }

  private func setProgress(active: Bool, target: String, phase: String, bytes: Int64, total: Int64)
  {
    stateLock.lock()
    progressActive = active
    progressTarget = target
    progressPhase = phase
    progressBytes = bytes
    progressTotalBytes = total
    stateLock.unlock()
  }

  private func snapshotProgress() -> JSObject {
    stateLock.lock()
    let obj: JSObject = [
      "active": progressActive,
      "target": progressTarget,
      "phase": progressPhase,
      "bytes": Int(progressBytes),
      "totalBytes": Int(progressTotalBytes),
    ]
    stateLock.unlock()
    return obj
  }

  private func cachedReference(id: String, fingerprint: String) throws -> [Float] {
    let key = "\(id):\(fingerprint)"
    if let hit = refCache[key] {
      return hit
    }
    let wavData = try files.loadProfileReference(id: id, fingerprint: fingerprint)
    let samples = try PersonalVoiceWav.decodeReferenceSamples(wavData)
    refCache[key] = samples
    refOrder.removeAll { $0 == key }
    refOrder.append(key)
    while refOrder.count > 4 {
      let evict = refOrder.removeFirst()
      refCache.removeValue(forKey: evict)
    }
    return samples
  }

  func handle(_ args: PersonalVoiceArgs, _ invoke: Invoke) {
    let action = args.action ?? "status"
    let requestIdRaw = args.requestId ?? ""

    // Synchronous control & status actions bypass supported gate and worker queue.
    switch action {
    case "cancel":
      if !requestIdRaw.isEmpty && requestIdRaw.count <= 80 {
        stateLock.lock()
        if !cancelledRequests.contains(requestIdRaw) {
          cancelledRequests.append(requestIdRaw)
          if cancelledRequests.count > 256 {
            cancelledRequests.removeFirst()
          }
        }
        let flag = jobs[requestIdRaw]
        stateLock.unlock()
        flag?.cancel()
      }
      invoke.resolve()
      return

    case "status":
      let supported = isSupported
      let profiles: [JSObject] = files.listProfiles().map { p in
        [
          "id": p.id,
          "name": p.name,
          "lang": p.lang,
          "fingerprint": p.fingerprint,
          "ready": p.ready,
        ]
      }
      invoke.resolve([
        "supported": supported,
        "installed": supported && files.pocketInstalled(),
        "modelBytes": Int(PocketModelPin.bytes),
        "modelId": PocketModelPin.dirName,
        "profiles": profiles,
      ])
      return

    case "kokoro_status":
      let supported = isSupported
      invoke.resolve([
        "supported": supported,
        "installed": supported && files.kokoroInstalled(),
        "modelBytes": Int(KokoroModelPin.bytes),
        "modelId": KokoroModelPin.dirName,
      ])
      return

    case "supertonic_status":
      let supported = isSupported
      invoke.resolve([
        "supported": supported,
        "installed": supported && files.supertonicInstalled(),
        "modelBytes": Int(SupertonicModelPin.bytes),
        "modelId": SupertonicModelPin.dirName,
      ])
      return

    case "install_progress":
      invoke.resolve(snapshotProgress())
      return

    default:
      break
    }

    guard isSupported else {
      invoke.reject("PERSONAL_VOICE_UNSUPPORTED_DEVICE")
      return
    }
    guard requestIdRaw.count <= 80 else {
      invoke.reject("INVALID_REQUEST_ID")
      return
    }
    let reqId = requestIdRaw.isEmpty ? UUID().uuidString : requestIdRaw
    let cancelFlag = CancelFlag()

    stateLock.lock()
    if jobs[reqId] != nil {
      stateLock.unlock()
      invoke.reject("VOICE_REQUEST_EXISTS")
      return
    }
    if cancelledRequests.contains(reqId) {
      cancelFlag.cancel()
    }
    jobs[reqId] = cancelFlag
    stateLock.unlock()

    worker.async { [weak self] in
      guard let self = self else {
        invoke.reject("PERSONAL_VOICE_FAILED")
        return
      }
      defer {
        self.stateLock.lock()
        self.jobs.removeValue(forKey: reqId)
        self.stateLock.unlock()
      }
      do {
        if cancelFlag.isCancelled {
          throw PersonalVoiceError("VOICE_CANCELLED")
        }
        try self.runQueued(action: action, args: args, cancelFlag: cancelFlag, invoke: invoke)
      } catch let pv as PersonalVoiceError {
        invoke.reject(pv.code)
      } catch {
        let msg = String(error.localizedDescription.prefix(120))
        invoke.reject(msg.isEmpty ? "PERSONAL_VOICE_FAILED" : msg)
      }
    }
  }

  private func runQueued(
    action: String,
    args: PersonalVoiceArgs,
    cancelFlag: CancelFlag,
    invoke: Invoke
  ) throws {
    let id = args.id ?? ""
    let name = args.name ?? ""
    let reference = args.reference ?? ""
    let fingerprint = args.fingerprint ?? ""
    let text = args.text ?? ""

    switch action {
    case "install":
      if !files.verifyPocket() {
        closeAllEngines()
        defer { setProgress(active: false, target: "", phase: "", bytes: 0, total: 0) }
        try files.installArchive(
          urlString: PocketModelPin.url,
          expectedBytes: PocketModelPin.bytes,
          expectedSha256: PocketModelPin.sha256,
          tarPrefix: PocketModelPin.prefix,
          destDir: files.pocketDir(),
          maxExtractedBytes: PocketModelPin.maxExtractedBytes,
          cancelFlag: cancelFlag,
          onProgress: { [weak self] phase, bytes, total in
            self?.setProgress(active: true, target: "pocket", phase: phase, bytes: bytes, total: total)
          },
          verifyExtracted: { dir in
            PocketModelPin.files.allSatisfy { fileName, info in
              guard let hash = try? PersonalVoiceCrypto.sha256File(dir.appendingPathComponent(fileName))
              else { return false }
              let attrs = try? FileManager.default.attributesOfItem(
                atPath: dir.appendingPathComponent(fileName).path)
              let sz = (attrs?[.size] as? NSNumber)?.int64Value ?? -1
              return sz == info.0 && hash == info.1
            }
          })
      }
      invoke.resolve()

    case "kokoro_install":
      if !files.kokoroInstalled() {
        closeAllEngines()
        defer { setProgress(active: false, target: "", phase: "", bytes: 0, total: 0) }
        try files.installArchive(
          urlString: KokoroModelPin.url,
          expectedBytes: KokoroModelPin.bytes,
          expectedSha256: KokoroModelPin.sha256,
          tarPrefix: KokoroModelPin.prefix,
          destDir: files.kokoroDir(),
          maxExtractedBytes: KokoroModelPin.maxExtractedBytes,
          cancelFlag: cancelFlag,
          onProgress: { [weak self] phase, bytes, total in
            self?.setProgress(active: true, target: "kokoro", phase: phase, bytes: bytes, total: total)
          },
          verifyExtracted: { dir in
            KokoroModelPin.requiredFiles.allSatisfy { fileName in
              let p = dir.appendingPathComponent(fileName).path
              guard let attrs = try? FileManager.default.attributesOfItem(atPath: p),
                let sz = attrs[.size] as? NSNumber
              else { return false }
              return sz.int64Value > 0
            }
          })
        // Remove superseded v0.19 folder if present.
        let legacy = files.rootDir.appendingPathComponent("kokoro-int8-en-v0_19", isDirectory: true)
        try? FileManager.default.removeItem(at: legacy)
      }
      invoke.resolve()

    case "supertonic_install":
      if !files.supertonicInstalled() {
        closeAllEngines()
        defer { setProgress(active: false, target: "", phase: "", bytes: 0, total: 0) }
        try files.installArchive(
          urlString: SupertonicModelPin.url,
          expectedBytes: SupertonicModelPin.bytes,
          expectedSha256: SupertonicModelPin.sha256,
          tarPrefix: SupertonicModelPin.prefix,
          destDir: files.supertonicDir(),
          maxExtractedBytes: SupertonicModelPin.maxExtractedBytes,
          cancelFlag: cancelFlag,
          onProgress: { [weak self] phase, bytes, total in
            self?.setProgress(
              active: true, target: "supertonic", phase: phase, bytes: bytes, total: total)
          },
          verifyExtracted: { dir in
            SupertonicModelPin.requiredFiles.allSatisfy { fileName in
              let p = dir.appendingPathComponent(fileName).path
              guard let attrs = try? FileManager.default.attributesOfItem(atPath: p),
                let sz = attrs[.size] as? NSNumber
              else { return false }
              return sz.int64Value > 0
            }
          })
      }
      invoke.resolve()

    case "save":
      guard reference.count <= PersonalVoiceWav.maxReferenceBase64Length,
        let wavData = Data(base64Encoded: reference, options: .ignoreUnknownCharacters)
      else {
        throw PersonalVoiceError("INVALID_REFERENCE_WAV")
      }
      try files.saveProfile(id: id, name: name, wavData: wavData)
      invoke.resolve()

    case "delete":
      pocketEngine.close()
      let prefix = "\(id):"
      refCache = refCache.filter { !$0.key.hasPrefix(prefix) }
      refOrder.removeAll { $0.hasPrefix(prefix) }
      files.deleteProfile(id: id)
      invoke.resolve()

    case "synthesize":
      guard files.pocketInstalled() else {
        throw PersonalVoiceError("MODEL_NOT_INSTALLED")
      }
      kokoroEngine.close()
      supertonicEngine.close()
      let refSamples = try cachedReference(id: id, fingerprint: fingerprint)
      let res = try pocketEngine.synthesize(
        modelDir: files.pocketDir(),
        referenceAudio: refSamples,
        text: text,
        cancelFlag: cancelFlag)
      files.markProfileReady(id: id)
      invoke.resolve([
        "audio": res.wavBase64,
        "elapsedMs": Int(res.elapsedMs),
        "firstAudioMs": Int(res.firstAudioMs),
        "durationMs": Int(res.durationMs),
      ])

    case "kokoro_synthesize":
      guard files.kokoroInstalled() else {
        throw PersonalVoiceError("MODEL_NOT_INSTALLED")
      }
      guard let sid = Int32(id), sid >= 0 && sid <= 53 else {
        throw PersonalVoiceError("INVALID_KOKORO_SPEAKER")
      }
      pocketEngine.close()
      supertonicEngine.close()
      refCache.removeAll()
      refOrder.removeAll()
      let res = try kokoroEngine.synthesize(
        modelDir: files.kokoroDir(),
        speakerId: sid,
        text: text,
        cancelFlag: cancelFlag)
      invoke.resolve([
        "audio": res.wavBase64,
        "elapsedMs": Int(res.elapsedMs),
        "firstAudioMs": Int(res.firstAudioMs),
        "durationMs": Int(res.durationMs),
      ])

    case "supertonic_synthesize":
      guard files.supertonicInstalled() else {
        throw PersonalVoiceError("MODEL_NOT_INSTALLED")
      }
      guard let sid = Int32(id), sid >= 0 && sid <= 9 else {
        throw PersonalVoiceError("INVALID_SUPERTONIC_SPEAKER")
      }
      pocketEngine.close()
      kokoroEngine.close()
      refCache.removeAll()
      refOrder.removeAll()
      let res = try supertonicEngine.synthesize(
        modelDir: files.supertonicDir(),
        speakerId: sid,
        text: text,
        cancelFlag: cancelFlag)
      invoke.resolve([
        "audio": res.wavBase64,
        "elapsedMs": Int(res.elapsedMs),
        "firstAudioMs": Int(res.firstAudioMs),
        "durationMs": Int(res.durationMs),
      ])

    case "release":
      refCache.removeAll()
      refOrder.removeAll()
      pocketEngine.close()
      invoke.resolve()

    case "kokoro_release":
      kokoroEngine.close()
      invoke.resolve()

    case "supertonic_release":
      supertonicEngine.close()
      invoke.resolve()

    default:
      throw PersonalVoiceError("UNKNOWN_VOICE_ACTION")
    }
  }
}
