import Foundation

// Exact model archive pins mirroring Android PocketModelPin.kt, KokoroModelPin.kt,
// and SupertonicModelPin.kt for sherpa-onnx v2.0.1 + onnxruntime 1.28.2.

enum PocketModelPin {
  static let url =
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/sherpa-onnx-pocket-tts-int8-2026-01-26.tar.bz2"
  static let sha256 = "f4da7c7bd465f7b91e89191487fe90504396a51d6f0bcf94d0787633e2657293"
  static let bytes: Int64 = 98_337_865
  static let dirName = "pocket-en-int8-20260126"
  static let prefix = "sherpa-onnx-pocket-tts-int8-2026-01-26/"
  static let maxExtractedBytes: Int64 = 512 * 1024 * 1024
  static let files: [String: (Int64, String)] = [
    "lm_main.int8.onnx": (76_341_079, "bfc0c7e7e3d72864fa3bb2ee499f62f21ddc1474b885f5f3ca570f8be73e787e"),
    "vocab.json": (69_478, "6fb646346cf931016f70c4921aab0900ce7a304b893cb02135c74e294abfea01"),
    "decoder.int8.onnx": (22_693_618, "12b0857402d31aead94df19d6783b4350d1f740e811f3a3202c70ad89ae11eea"),
    "lm_flow.int8.onnx": (9_962_530, "8d627d235c44a597da908e1085ebe241cbbe358964c502c5a5063d18851a5529"),
    "encoder.onnx": (72_713_165, "e8f2f6d301ffb96e398b138a7dc6d3038622d236044636b73d920bab85890260"),
    "README.md": (499, "57398d41e9091ba710054999362805361a5826090711f43c2fe0861abe534678"),
    "text_conditioner.onnx": (16_388_343, "0b84e837d7bfaf2c896627b03e3f080320309f37f4fc7df7698c644f7ba5e6b1"),
    "token_scores.json": (123_616, "5be2f278caf9b9800741f0fd82bff677f4943ec764c356f907213434b622d958"),
    "LICENSE": (18_655, "fe7b4ce83b8381cc5b216bbb4af73c570688d1b819c73bbaed8ca401f4677cd6"),
  ]
}

enum KokoroModelPin {
  static let url =
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-int8-multi-lang-v1_0.tar.bz2"
  static let sha256 = "986f8279096a8feeba7debbb229c9d878cb52caed46ad53279b2a0557bf121d7"
  static let previousSha256 = "72c347230107ef8a31098ec4d468a605244beef5f1ed00db97efa13518800653"
  static let acceptedInstalledSha256s: Set<String> = [sha256, previousSha256]
  static let bytes: Int64 = 132_371_493
  static let dirName = "kokoro-int8-multi-lang-v1_0"
  static let prefix = "kokoro-int8-multi-lang-v1_0/"
  static let maxExtractedBytes: Int64 = 512 * 1024 * 1024
  static let requiredFiles = [
    "model.int8.onnx",
    "voices.bin",
    "tokens.txt",
    "lexicon-us-en.txt",
    "lexicon-gb-en.txt",
  ]
}

enum SupertonicModelPin {
  static let url =
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/sherpa-onnx-supertonic-tts-int8-2026-03-06.tar.bz2"
  static let sha256 = "8c74359f63edd5045d47747f65331f0f6dbcbc91d7e898dd756d631295fe3259"
  static let bytes: Int64 = 84_692_981
  static let dirName = "sherpa-onnx-supertonic-tts-int8-2026-03-06"
  static let prefix = "sherpa-onnx-supertonic-tts-int8-2026-03-06/"
  static let maxExtractedBytes: Int64 = 512 * 1024 * 1024
  static let requiredFiles = [
    "duration_predictor.int8.onnx",
    "text_encoder.int8.onnx",
    "vector_estimator.int8.onnx",
    "vocoder.int8.onnx",
    "tts.json",
    "unicode_indexer.bin",
    "voice.bin",
  ]
}
