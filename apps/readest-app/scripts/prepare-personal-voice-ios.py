#!/usr/bin/env python3
"""Fetch hash-pinned Sherpa-ONNX v2.0.1 and ONNX Runtime 1.28.2 static iOS XCFrameworks."""

from __future__ import annotations

import argparse
import hashlib
import pathlib
import shutil
import sys
import urllib.request
import zipfile

APP = pathlib.Path(__file__).resolve().parents[1]
ROOT = APP.parents[1]
CACHE = ROOT / ".runtime" / "personal-voice-ios"
DEST = APP / "src-tauri" / "gen" / "apple" / "Externals" / "ios-sherpa"
COMMITTED_HEADER = (
    APP
    / "src-tauri"
    / "plugins"
    / "tauri-plugin-native-tts"
    / "ios"
    / "CSherpaOnnx"
    / "include"
    / "sherpa-onnx"
    / "c-api"
    / "c-api.h"
)

COMMITTED_HEADER_SHA256 = "5698f38ba09ad2bdf085c56a6cbbd7741acf15e25f4ce5c7097b9702cadf437f"

ARCHIVES = (
    {
        "name": "sherpa-onnx-v2.0.1-ios-static.xcframework.zip",
        "url": "https://github.com/k2-fsa/sherpa-onnx/releases/download/xcframework/sherpa-onnx-v2.0.1-ios-static.xcframework.zip",
        "sha256": "88aa569f71b7903e0bbdfbe6e2e114b3b95862b1ef0759eea3024f82926d7374",
        "framework_dir": "sherpa-onnx.xcframework",
        "arm64_binary": "sherpa-onnx.xcframework/ios-arm64/SherpaOnnxC.framework/SherpaOnnxC",
        "arm64_header": "sherpa-onnx.xcframework/ios-arm64/SherpaOnnxC.framework/Headers/sherpa-onnx/c-api/c-api.h",
    },
    {
        "name": "onnxruntime-ios-static-xcframework-1.28.2.xcframework.zip",
        "url": "https://github.com/csukuangfj/onnxruntime-libs/releases/download/v1.28.2/onnxruntime-ios-static-xcframework-1.28.2.xcframework.zip",
        "sha256": "2c2299acbb461d26d4bac4bc85985d40e7c7177ed6072703ae0846d88b0b4599",
        "framework_dir": "onnxruntime.xcframework",
        "arm64_binary": "onnxruntime.xcframework/ios-arm64/onnxruntime.framework/onnxruntime",
        "arm64_header": None,
    },
)


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def verify_committed_header() -> None:
    if not COMMITTED_HEADER.is_file():
        raise FileNotFoundError(f"Missing committed header: {COMMITTED_HEADER}")
    actual = sha256_file(COMMITTED_HEADER)
    if actual != COMMITTED_HEADER_SHA256:
        raise RuntimeError(
            f"Committed c-api.h SHA-256 mismatch: {actual} != {COMMITTED_HEADER_SHA256}"
        )
    print(f"COMMITTED_HEADER_OK sha256={actual} path={COMMITTED_HEADER}")


def fetch_zip(entry: dict) -> pathlib.Path:
    CACHE.mkdir(parents=True, exist_ok=True)
    target = CACHE / entry["name"]
    if target.is_file() and sha256_file(target) == entry["sha256"]:
        print(f"CACHE_HIT {entry['name']} sha256={entry['sha256']}")
        return target
    temp = target.with_suffix(".download")
    try:
        print(f"DOWNLOADING {entry['url']}")
        req = urllib.request.Request(entry["url"], headers={"User-Agent": "beta-e-reader-ios-build"})
        with urllib.request.urlopen(req, timeout=180) as resp, temp.open("wb") as out:
            shutil.copyfileobj(resp, out, length=1024 * 1024)
        actual = sha256_file(temp)
        if actual != entry["sha256"]:
            raise RuntimeError(
                f"SHA-256 mismatch for {entry['name']}: {actual} != {entry['sha256']}"
            )
        temp.replace(target)
        print(f"VERIFIED_DOWNLOAD {entry['name']} sha256={actual}")
        return target
    finally:
        temp.unlink(missing_ok=True)


def extract_safe(zip_path: pathlib.Path, dest: pathlib.Path) -> None:
    dest_resolved = dest.resolve()
    with zipfile.ZipFile(zip_path, "r") as zf:
        for info in zf.infolist():
            member = pathlib.PurePosixPath(info.filename)
            if member.is_absolute() or ".." in member.parts:
                raise RuntimeError(f"Unsafe zip path in {zip_path.name}: {info.filename}")
            out_path = (dest / info.filename).resolve()
            if not str(out_path).startswith(str(dest_resolved)):
                raise RuntimeError(f"Zip slip rejected in {zip_path.name}: {info.filename}")
            if info.is_dir():
                out_path.mkdir(parents=True, exist_ok=True)
            else:
                out_path.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info, "r") as src, out_path.open("wb") as dst:
                    shutil.copyfileobj(src, dst, length=1024 * 1024)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--verify-header-only",
        action="store_true",
        help="Verify committed c-api.h SHA-256 and archive pin definitions without downloading",
    )
    args = parser.parse_args()

    verify_committed_header()
    if args.verify_header_only:
        for entry in ARCHIVES:
            assert len(entry["sha256"]) == 64
        print(f"PINS_OK count={len(ARCHIVES)}")
        return 0

    DEST.mkdir(parents=True, exist_ok=True)
    for entry in ARCHIVES:
        zip_path = fetch_zip(entry)
        fw_dir = DEST / entry["framework_dir"]
        if fw_dir.exists():
            shutil.rmtree(fw_dir)
        extract_safe(zip_path, DEST)
        arm64_bin = DEST / entry["arm64_binary"]
        if not arm64_bin.is_file() or arm64_bin.stat().st_size == 0:
            raise RuntimeError(f"Missing expected static binary: {arm64_bin}")
        print(f"EXTRACTED_OK {entry['arm64_binary']} size={arm64_bin.stat().st_size}")

        if entry["arm64_header"]:
            hdr = DEST / entry["arm64_header"]
            if not hdr.is_file():
                raise RuntimeError(f"Missing extracted header: {hdr}")
            ext_bytes = hdr.read_bytes()
            com_bytes = COMMITTED_HEADER.read_bytes()
            if ext_bytes != com_bytes:
                raise RuntimeError(
                    f"Extracted c-api.h differs from committed {COMMITTED_HEADER} "
                    f"(ext_sha256={hashlib.sha256(ext_bytes).hexdigest()}, "
                    f"com_sha256={hashlib.sha256(com_bytes).hexdigest()})"
                )
            print("HEADER_MATCH=OK (byte-for-byte identical)")

    print(f"PREPARE_IOS_SHERPA_OK dest={DEST}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
