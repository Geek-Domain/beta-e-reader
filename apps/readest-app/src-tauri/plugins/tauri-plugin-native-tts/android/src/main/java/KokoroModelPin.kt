package com.readest.native_tts

// Pinned official Kokoro-82M v1.0 multi-lang INT8 archive and metadata.
// Upstream k2-fsa/sherpa-onnx re-uploaded kokoro-int8-multi-lang-v1_0.tar.bz2 on 26 December 2026
// (132,371,493 B). Keep the previous 20 December 2026 SHA-256 accepted for already-installed devices.
object KokoroModelPin {
  const val URL =
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-int8-multi-lang-v1_0.tar.bz2"
  const val SHA256 = "986f8279096a8feeba7debbb229c9d878cb52caed46ad53279b2a0557bf121d7"
  const val PREVIOUS_SHA256 = "72c347230107ef8a31098ec4d468a605244beef5f1ed00db97efa13518800653"
  val ACCEPTED_INSTALLED_SHA256S = setOf(SHA256, PREVIOUS_SHA256)
  const val BYTES = 132371493L
  const val DIR_NAME = "kokoro-int8-multi-lang-v1_0"
  const val PREFIX = "kokoro-int8-multi-lang-v1_0/"
  val REQUIRED_FILES =
    listOf("model.int8.onnx", "voices.bin", "tokens.txt", "lexicon-us-en.txt", "lexicon-gb-en.txt")
}
