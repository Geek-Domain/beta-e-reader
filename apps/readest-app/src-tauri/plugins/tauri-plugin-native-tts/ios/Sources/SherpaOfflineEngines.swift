import CSherpaOnnx
import Foundation

struct SynthesizedAudioResult {
  let wavBase64: String
  let elapsedMs: Int64
  let firstAudioMs: Int64
  let durationMs: Int64
}

private final class CStringPool {
  private var pointers = [UnsafeMutablePointer<CChar>]()

  func dup(_ value: String) -> UnsafePointer<CChar> {
    let p = strdup(value)!
    pointers.append(p)
    return UnsafePointer(p)
  }

  deinit {
    for p in pointers {
      free(p)
    }
  }
}

private final class SynthesisCallbackState {
  let startedAt: CFAbsoluteTime
  let maxSamples: Int64
  let cancelFlag: CancelFlag
  var firstAudioMs: Int64 = -1
  var collectedSamples: Int64 = 0
  var tooLong = false

  init(startedAt: CFAbsoluteTime, sampleRate: Int32, cancelFlag: CancelFlag) {
    self.startedAt = startedAt
    self.maxSamples = Int64(sampleRate) * 120
    self.cancelFlag = cancelFlag
  }
}

private let sherpaProgressBridge: SherpaOnnxGeneratedAudioProgressCallbackWithArg = {
  _, n, _, arg in
  guard let raw = arg else { return 1 }
  let state = Unmanaged<SynthesisCallbackState>.fromOpaque(raw).takeUnretainedValue()
  if state.cancelFlag.isCancelled {
    return 0
  }
  if n > 0 {
    if state.firstAudioMs < 0 {
      state.firstAudioMs = max(0, Int64((CFAbsoluteTimeGetCurrent() - state.startedAt) * 1000.0))
    }
    state.collectedSamples += Int64(n)
    if state.collectedSamples > state.maxSamples {
      state.tooLong = true
      return 0
    }
  }
  return 1
}

private func optimalThreadCount() -> Int32 {
  Int32(min(4, max(1, ProcessInfo.processInfo.activeProcessorCount)))
}

private func runGeneration(
  tts: OpaquePointer,
  text: String,
  sid: Int32,
  speed: Float,
  referenceAudio: [Float]?,
  referenceSampleRate: Int32,
  numSteps: Int32,
  extraJson: String?,
  cancelFlag: CancelFlag
) throws -> SynthesizedAudioResult {
  let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !trimmed.isEmpty && text.count <= 4000 else {
    throw PersonalVoiceError("TEXT_LENGTH_LIMIT")
  }
  if cancelFlag.isCancelled { throw PersonalVoiceError("VOICE_CANCELLED") }

  let sampleRate = SherpaOnnxOfflineTtsSampleRate(tts)
  guard sampleRate >= 8_000 && sampleRate <= 48_000 else {
    throw PersonalVoiceError("INVALID_SAMPLE_RATE")
  }

  let startedAt = CFAbsoluteTimeGetCurrent()
  let cbState = SynthesisCallbackState(
    startedAt: startedAt, sampleRate: sampleRate, cancelFlag: cancelFlag)
  let cbPtr = Unmanaged.passUnretained(cbState).toOpaque()
  let pool = CStringPool()

  var genCfg = SherpaOnnxGenerationConfig()
  genCfg.silence_scale = 0.2
  genCfg.speed = speed
  genCfg.sid = sid
  genCfg.reference_sample_rate = referenceSampleRate
  genCfg.num_steps = numSteps
  if let extra = extraJson {
    genCfg.extra = pool.dup(extra)
  }

  let audioPtr: UnsafePointer<SherpaOnnxGeneratedAudio>? = withExtendedLifetime(pool) {
    withExtendedLifetime(cbState) {
      text.withCString { textC in
        if let ref = referenceAudio, !ref.isEmpty {
          return ref.withUnsafeBufferPointer { buf in
            genCfg.reference_audio = buf.baseAddress
            genCfg.reference_audio_len = Int32(buf.count)
            return SherpaOnnxOfflineTtsGenerateWithConfig(
              tts, textC, &genCfg, sherpaProgressBridge, cbPtr)
          }
        } else {
          return SherpaOnnxOfflineTtsGenerateWithConfig(
            tts, textC, &genCfg, sherpaProgressBridge, cbPtr)
        }
      }
    }
  }

  defer {
    if let ptr = audioPtr {
      SherpaOnnxDestroyOfflineTtsGeneratedAudio(ptr)
    }
  }

  if cancelFlag.isCancelled { throw PersonalVoiceError("VOICE_CANCELLED") }
  if cbState.tooLong { throw PersonalVoiceError("OUTPUT_TOO_LONG") }
  guard let generated = audioPtr?.pointee,
    let samples = generated.samples,
    generated.n > 0
  else {
    throw PersonalVoiceError("NO_GENERATED_AUDIO")
  }

  let outRate = generated.sample_rate > 0 ? generated.sample_rate : sampleRate
  let wavData = try PersonalVoiceWav.encode(
    samples: samples, count: Int(generated.n), sampleRate: outRate)
  let elapsedMs = max(0, Int64((CFAbsoluteTimeGetCurrent() - startedAt) * 1000.0))
  let firstAudioMs = cbState.firstAudioMs >= 0 ? cbState.firstAudioMs : elapsedMs
  let durationMs = Int64(generated.n) * 1000 / Int64(outRate)
  return SynthesizedAudioResult(
    wavBase64: wavData.base64EncodedString(),
    elapsedMs: elapsedMs,
    firstAudioMs: firstAudioMs,
    durationMs: durationMs)
}

final class KokoroOfflineEngine {
  private var tts: OpaquePointer?
  private var loadedDirPath: String?

  func close() {
    if let ptr = tts {
      SherpaOnnxDestroyOfflineTts(ptr)
      tts = nil
      loadedDirPath = nil
    }
  }

  deinit { close() }

  private func ensureLoaded(modelDir: URL) throws -> OpaquePointer {
    if let ptr = tts, loadedDirPath == modelDir.path {
      return ptr
    }
    close()
    let pool = CStringPool()
    var cfg = SherpaOnnxOfflineTtsConfig()
    cfg.max_num_sentences = 1
    cfg.silence_scale = 0.2
    cfg.model.num_threads = optimalThreadCount()
    cfg.model.debug = 0
    cfg.model.provider = pool.dup("cpu")
    cfg.model.kokoro.model = pool.dup(modelDir.appendingPathComponent("model.int8.onnx").path)
    cfg.model.kokoro.voices = pool.dup(modelDir.appendingPathComponent("voices.bin").path)
    cfg.model.kokoro.tokens = pool.dup(modelDir.appendingPathComponent("tokens.txt").path)
    cfg.model.kokoro.data_dir = pool.dup("")
    let lexicon = [
      modelDir.appendingPathComponent("lexicon-us-en.txt").path,
      modelDir.appendingPathComponent("lexicon-gb-en.txt").path,
    ].joined(separator: ",")
    cfg.model.kokoro.lexicon = pool.dup(lexicon)
    cfg.model.kokoro.length_scale = 1.0

    guard let created = withExtendedLifetime(pool, { SherpaOnnxCreateOfflineTts(&cfg) }) else {
      throw PersonalVoiceError("VOICE_RUNTIME_UNAVAILABLE")
    }
    tts = created
    loadedDirPath = modelDir.path
    return created
  }

  func synthesize(modelDir: URL, speakerId: Int32, text: String, cancelFlag: CancelFlag) throws
    -> SynthesizedAudioResult
  {
    guard speakerId >= 0 && speakerId <= 53 else {
      throw PersonalVoiceError("INVALID_KOKORO_SPEAKER")
    }
    let handle = try ensureLoaded(modelDir: modelDir)
    return try runGeneration(
      tts: handle,
      text: text,
      sid: speakerId,
      speed: 1.0,
      referenceAudio: nil,
      referenceSampleRate: 0,
      numSteps: 0,
      extraJson: nil,
      cancelFlag: cancelFlag)
  }
}

final class SupertonicOfflineEngine {
  private var tts: OpaquePointer?
  private var loadedDirPath: String?

  func close() {
    if let ptr = tts {
      SherpaOnnxDestroyOfflineTts(ptr)
      tts = nil
      loadedDirPath = nil
    }
  }

  deinit { close() }

  private func ensureLoaded(modelDir: URL) throws -> OpaquePointer {
    if let ptr = tts, loadedDirPath == modelDir.path {
      return ptr
    }
    close()
    let pool = CStringPool()
    var cfg = SherpaOnnxOfflineTtsConfig()
    cfg.max_num_sentences = 1
    cfg.silence_scale = 0.2
    cfg.model.num_threads = optimalThreadCount()
    cfg.model.debug = 0
    cfg.model.provider = pool.dup("cpu")
    cfg.model.supertonic.duration_predictor = pool.dup(
      modelDir.appendingPathComponent("duration_predictor.int8.onnx").path)
    cfg.model.supertonic.text_encoder = pool.dup(
      modelDir.appendingPathComponent("text_encoder.int8.onnx").path)
    cfg.model.supertonic.vector_estimator = pool.dup(
      modelDir.appendingPathComponent("vector_estimator.int8.onnx").path)
    cfg.model.supertonic.vocoder = pool.dup(
      modelDir.appendingPathComponent("vocoder.int8.onnx").path)
    cfg.model.supertonic.tts_json = pool.dup(modelDir.appendingPathComponent("tts.json").path)
    cfg.model.supertonic.unicode_indexer = pool.dup(
      modelDir.appendingPathComponent("unicode_indexer.bin").path)
    cfg.model.supertonic.voice_style = pool.dup(modelDir.appendingPathComponent("voice.bin").path)

    guard let created = withExtendedLifetime(pool, { SherpaOnnxCreateOfflineTts(&cfg) }) else {
      throw PersonalVoiceError("VOICE_RUNTIME_UNAVAILABLE")
    }
    tts = created
    loadedDirPath = modelDir.path
    return created
  }

  func synthesize(modelDir: URL, speakerId: Int32, text: String, cancelFlag: CancelFlag) throws
    -> SynthesizedAudioResult
  {
    guard speakerId >= 0 && speakerId <= 9 else {
      throw PersonalVoiceError("INVALID_SUPERTONIC_SPEAKER")
    }
    let handle = try ensureLoaded(modelDir: modelDir)
    return try runGeneration(
      tts: handle,
      text: text,
      sid: speakerId,
      speed: 1.0,
      referenceAudio: nil,
      referenceSampleRate: 0,
      numSteps: 5,
      extraJson: nil,
      cancelFlag: cancelFlag)
  }
}

final class PocketOfflineEngine {
  private var tts: OpaquePointer?
  private var loadedDirPath: String?

  func close() {
    if let ptr = tts {
      SherpaOnnxDestroyOfflineTts(ptr)
      tts = nil
      loadedDirPath = nil
    }
  }

  deinit { close() }

  private func ensureLoaded(modelDir: URL) throws -> OpaquePointer {
    if let ptr = tts, loadedDirPath == modelDir.path {
      return ptr
    }
    close()
    let pool = CStringPool()
    var cfg = SherpaOnnxOfflineTtsConfig()
    cfg.max_num_sentences = 1
    cfg.silence_scale = 0.2
    cfg.model.num_threads = optimalThreadCount()
    cfg.model.debug = 0
    cfg.model.provider = pool.dup("cpu")
    cfg.model.pocket.lm_flow = pool.dup(modelDir.appendingPathComponent("lm_flow.int8.onnx").path)
    cfg.model.pocket.lm_main = pool.dup(modelDir.appendingPathComponent("lm_main.int8.onnx").path)
    cfg.model.pocket.encoder = pool.dup(modelDir.appendingPathComponent("encoder.onnx").path)
    cfg.model.pocket.decoder = pool.dup(modelDir.appendingPathComponent("decoder.int8.onnx").path)
    cfg.model.pocket.text_conditioner = pool.dup(
      modelDir.appendingPathComponent("text_conditioner.onnx").path)
    cfg.model.pocket.vocab_json = pool.dup(modelDir.appendingPathComponent("vocab.json").path)
    cfg.model.pocket.token_scores_json = pool.dup(
      modelDir.appendingPathComponent("token_scores.json").path)
    cfg.model.pocket.voice_embedding_cache_capacity = 8

    guard let created = withExtendedLifetime(pool, { SherpaOnnxCreateOfflineTts(&cfg) }) else {
      throw PersonalVoiceError("VOICE_RUNTIME_UNAVAILABLE")
    }
    tts = created
    loadedDirPath = modelDir.path
    return created
  }

  func synthesize(
    modelDir: URL,
    referenceAudio: [Float],
    text: String,
    cancelFlag: CancelFlag
  ) throws -> SynthesizedAudioResult {
    let handle = try ensureLoaded(modelDir: modelDir)
    return try runGeneration(
      tts: handle,
      text: text,
      sid: 0,
      speed: 1.0,
      referenceAudio: referenceAudio,
      referenceSampleRate: PersonalVoiceWav.referenceRate,
      numSteps: 5,
      extraJson: #"{"temperature":"0.7","chunk_size":"15"}"#,
      cancelFlag: cancelFlag)
  }
}
