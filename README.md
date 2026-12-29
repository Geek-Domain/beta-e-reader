![Beta E-Reader for Android, read and listen to EPUB and PDF books](docs/branding/beta-reader.jpg)

# βeta E-Reader

An Android and iOS reader for EPUB and PDF books with a personal library, reading themes, PDF Reflow, offline OCR, and neural narration. Geek-Domain maintains this independent modification of [Readest](https://github.com/readest/readest). The original project and contributors retain their respective credits.

## Watch the app walkthrough & voice demo

[![Watch the βeta E-Reader full app walkthrough and live voice demo](docs/branding/beta-e-reader-walkthrough-poster.jpg)](https://github.com/Geek-Domain/beta-e-reader/releases/download/v0.12.32-beta-reader/Beta-E-Reader-Walkthrough.mp4)

*Full step-by-step interface guide (3:00, 720p MP4 — [direct download](https://github.com/Geek-Domain/beta-e-reader/releases/download/v0.12.32-beta-reader/Beta-E-Reader-Walkthrough.mp4) · [repository copy](docs/branding/beta-e-reader-walkthrough.mp4)): Settings → Voice Library, Gemini TTS (free BYOK) & OmniRoute key setup, Voice Studio imports, all 6 voice sources, two live voice previews, and a 16-second in-book playback demo with word-by-word highlighting.*

*Looking for a quick overview? Watch the shorter [1:28 feature tour](https://github.com/Geek-Domain/beta-e-reader/releases/download/v0.12.32-beta-reader/Beta-E-Reader-Demo.mp4) ([repository copy](docs/branding/beta-e-reader-demo.mp4)).*

## Try the reader

Download **βeta E-Reader 0.12.33** from [GitHub Releases](https://github.com/Geek-Domain/beta-e-reader/releases/tag/v0.12.33-beta-reader) (checksums and QA notes included):

| Platform | Asset | Requirements | Size | SHA-256 |
| --- | --- | --- | --- | --- |
| **Android** (ARM64) | [Beta-E-Reader-0.12.33-arm64.apk](https://github.com/Geek-Domain/beta-e-reader/releases/download/v0.12.33-beta-reader/Beta-E-Reader-0.12.33-arm64.apk) | Android 8 or later | `125,340,645` bytes | `ba57233bb48501ef01bf6d3f3c2cd4b6a1b9f058daa6d991b54c05a144174d53` |
| **iOS** (ARM64, unsigned sideload) | [Beta-E-Reader-0.12.33-ios-unsigned.ipa](https://github.com/Geek-Domain/beta-e-reader/releases/download/v0.12.33-beta-reader/Beta-E-Reader-0.12.33-ios-unsigned.ipa) | iOS 16.4 or later | `76,188,852` bytes | `24ea58272fbac492077a2d4d36eb893b09c0dae5b418c3317afa0b324fbc200f` |

* **Android install / upgrade:** Install the APK over the existing playback preview in place to keep your library intact. Back up your books before testing.
* **iOS sideload (full offline parity):** Download the unsigned `.ipa` and install it with **AltStore**, **SideStore**, or **Sideloadly** (uses 1 free Apple ID App ID slot; refresh every 7 days on a free account). Trust your developer profile under **Settings → General → VPN & Device Management** if prompted. Includes full offline Sherpa-ONNX neural narration (**Kokoro** 27 voices, **Supertonic** 10 voices, and **Pocket TTS** + **Voice Studio** personal voice cloning with microphone recording), PDF Reflow, built-in Apple Vision offline OCR (no language pack downloads required), Edge TTS, Gemini TTS (BYOK), OmniRoute, iOS System voices, Sync, and Commute Mode. Offline voice model packs download on demand inside the app and stay on your device.

* **Reading & layout:** Swipe left to advance to the next page and right to go back in paginated mode, with configurable page-turn animations and a reverse-swipe toggle.
* **PDF Reflow & offline OCR:** Reflow dense multi-column PDFs into clean single-column text with adjustable typography and themes. Run on-device Tesseract OCR across 21 downloadable language packs (with background book OCR) without uploading pages.
* **Offline & cloud narration:** Listen privately offline with 27 Kokoro and 10 Supertonic neural voices, clone a personal voice from a 10-second recording in Voice Studio, or connect free Edge TTS and Gemini TTS (BYOK). Online providers send text for speech synthesis; offline voices and personal recordings stay on your device.
* **Smart listening:** Word-by-word highlighting, natural date and range reading, Novel and Academic auto-skip profiles (skipping headers, page numbers, website links, and reference lists), Commute Mode, silence trimming, and sleep timer fade-out.
* **Sync & privacy:** Free end-to-end encrypted cross-device sync (AES-256-GCM) via WebDAV, Google Drive (`appDataFolder` BYOK), or your own self-hosted HTTP server, plus Private Collections and local Health Check diagnostics.

## Source map

| Directory | Contents |
| --- | --- |
| [Reader](apps/readest-app/src/app/reader) | Page turns, reading controls and narration interface |
| [Library](apps/readest-app/src/app/library) | Bookshelves, import and progress |
| [Speech](apps/readest-app/src/services/tts) | Speech providers, spoken text, pauses and caching |
| [Android](apps/readest-app/src-tauri/gen/android) | Android packaging and launcher resources |
| [iOS sideload](.github/workflows/ios-beta-build.yml) | Unsigned ARM64 iOS cloud build and sideload packaging ([helper](tools/building-hub/prepare-ios-sideload.py)) |
| [Tests](apps/readest-app/src/__tests__) | Reader and speech regression tests |
| [Build tools](tools/building-hub) | Preview identity and packaging checks |

## Build the Android preview

Start with the [upstream development instructions](README.upstream.md#building-from-source). The inherited workspace and dependency names remain in place for compatibility. Initialise the pinned dependencies from the repository root, then apply the reader patch once.

```sh
git submodule update --init --recursive
git -C packages/foliate-js apply ../../patches/foliate-js-tts-header-footer-filter.patch
pnpm install --frozen-lockfile
cd apps/readest-app
export NEXT_PUBLIC_BUILDING_HUB=true
export BUILDING_HUB_PREVIEW=1
export BUILDING_HUB_PLAYBACK_REPAIR=1
pnpm run build-tauri
pnpm exec tauri android build --target aarch64 --config src-tauri/tauri.playback-preview.conf.json
```

Use your own signing key for your own builds. The Android preview uses `com.geekdomain.buildinghub.reader.preview.playback`. Historical [development notes](docs/building-hub) refer to earlier identifiers and builds. They are retained for context.

## Build the iOS sideload IPA

The unsigned ARM64 `.ipa` (`com.geekdomain.betaereader`) builds on GitHub Actions via [`.github/workflows/ios-beta-build.yml`](.github/workflows/ios-beta-build.yml) (`workflow_dispatch`, defaults to `macos-15-intel`). It fetches hash-pinned static Sherpa-ONNX and ONNX Runtime XCFrameworks via [`apps/readest-app/scripts/prepare-personal-voice-ios.py`](apps/readest-app/scripts/prepare-personal-voice-ios.py), applies [`tools/building-hub/prepare-ios-sideload.py`](tools/building-hub/prepare-ios-sideload.py) to exclude paid entitlements, widgets, and CarPlay extensions, embeds Apple Vision offline OCR, strips unreferenced framework stubs, and verifies the resulting `.ipa`.

## Origin and licence

The starting point is [Readest commit 2d003c36](https://github.com/readest/readest/commit/2d003c3671af642c787a2340b1f7f91eb7d13ac0). Changes by Geek-Domain from November 2026 onwards include Android preview isolation, offline narration, Voice Studio, the reading dashboard, custom themes and speech filtering. See [the commit history](https://github.com/Geek-Domain/beta-e-reader/commits) for dated changes.

This project retains the [GNU Affero General Public License](LICENSE), version 3 or later, and the [original documentation and dependency credits](README.upstream.md#license). Third party components retain their own licences. The upstream documentation describes Readest products and services, not releases by Geek-Domain.
