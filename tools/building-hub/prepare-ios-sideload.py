#!/usr/bin/env python3
"""Prepare and verify the unsigned sideloadable iOS build of βeta E-Reader."""

from __future__ import annotations

import argparse
import hashlib
import json
import plistlib
import re
import shutil
import sys
import tempfile
import zipfile
from pathlib import Path

BUNDLE_ID = "com.geekdomain.betaereader"
DISPLAY_NAME = "βeta E-Reader"
PRODUCT_NAME = "BetaEReader"
MIN_IOS = "16.4"


def repo_root() -> Path:
    return Path(__file__).resolve().parents[2]


def read_app_version(root: Path) -> str:
    pkg = json.loads((root / "apps/readest-app/package.json").read_text(encoding="utf-8"))
    return str(pkg["version"])


def write_empty_entitlements(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("wb") as f:
        plistlib.dump({}, f)


def install_ios_appicon(root: Path, apple_dir: Path) -> None:
    src = root / "apps/readest-app/src-tauri/icons/ios/beta-appicon-1024.png"
    if not src.is_file():
        raise FileNotFoundError(f"Missing iOS AppIcon source: {src}")
    appicon_dir = apple_dir / "Assets.xcassets/AppIcon.appiconset"
    appicon_dir.mkdir(parents=True, exist_ok=True)
    for existing in appicon_dir.glob("*.png"):
        existing.unlink()
    shutil.copy2(src, appicon_dir / "AppIcon-512@2x.png")
    contents = {
        "images": [
            {
                "filename": "AppIcon-512@2x.png",
                "idiom": "universal",
                "platform": "ios",
                "size": "1024x1024",
            }
        ],
        "info": {"author": "xcode", "version": 1},
    }
    (appicon_dir / "Contents.json").write_text(
        json.dumps(contents, indent=2) + "\n", encoding="utf-8"
    )
    xcassets_contents = apple_dir / "Assets.xcassets/Contents.json"
    if not xcassets_contents.exists():
        xcassets_contents.write_text(
            json.dumps({"info": {"author": "xcode", "version": 1}}, indent=2) + "\n",
            encoding="utf-8",
        )


def patch_project_yml(yml_text: str, version: str, build_num: str) -> str:
    """Rewrite project.yml for an unsigned single-target sideloadable ARM64 app."""
    # Update core identifiers and strip paid development team.
    out = yml_text.replace("bundleIdPrefix: com.bilingify.readest", f"bundleIdPrefix: {BUNDLE_ID}")
    out = re.sub(
        r"(PRODUCT_NAME:\s*)Readest\b",
        rf"\1{PRODUCT_NAME}",
        out,
    )
    out = re.sub(
        r"(PRODUCT_BUNDLE_IDENTIFIER:\s*)com\.bilingify\.readest\b",
        rf"\1{BUNDLE_ID}",
        out,
    )
    out = re.sub(
        r"(DEVELOPMENT_TEAM:\s*)(?:J5W48D69VR|UNSIGNED00)\b",
        r'\1""',
        out,
    )

    # Exclude CarPlay sources inside Readest_iOS target (requires paid entitlement).
    if "CarPlayBootstrap.m" not in out:
        out = out.replace(
            "      - path: Readest_iOS\n",
            "      - path: Readest_iOS\n"
            "        excludes:\n"
            "          - CarPlayBootstrap.m\n"
            "          - CarPlaySceneDelegate.swift\n",
            1,
        )

    # Remove ShareExtension and ReadestWidget dependencies so sideloading uses 1 free App ID.
    out = re.sub(
        r"      - target: ShareExtension\n        embed: true\n        codeSign: true\n",
        "",
        out,
    )
    out = re.sub(
        r"      - target: ReadestWidget\n        embed: true\n        codeSign: true\n",
        "",
        out,
    )

    # Remove CarPlay.framework / WidgetKit.framework from main app and add Vision + PDFKit.
    out = out.replace("      - sdk: CarPlay.framework\n", "")
    out = out.replace("      - sdk: WidgetKit.framework\n", "")
    if "Vision.framework" not in out:
        out = out.replace(
            "      - sdk: WebKit.framework\n",
            "      - sdk: WebKit.framework\n"
            "      - sdk: Vision.framework\n"
            "      - sdk: PDFKit.framework\n",
            1,
        )

    # Inject unsigned signing settings + version into Readest_iOS target settings.
    marker = "        SWIFT_VERSION: \"5.0\"\n"
    inject = (
        "        SWIFT_VERSION: \"5.0\"\n"
        "        CODE_SIGNING_ALLOWED: \"NO\"\n"
        "        CODE_SIGNING_REQUIRED: \"NO\"\n"
        "        CODE_SIGN_IDENTITY: \"\"\n"
        "        PROVISIONING_PROFILE_SPECIFIER: \"\"\n"
        f"        MARKETING_VERSION: \"{version}\"\n"
        f"        CURRENT_PROJECT_VERSION: \"{build_num}\"\n"
        "        ASSETCATALOG_COMPILER_APPICON_NAME: AppIcon\n"
        "        FRAMEWORK_SEARCH_PATHS[arch=arm64]: $(inherited) $(PROJECT_DIR)/Externals/ios-sherpa/sherpa-onnx.xcframework/ios-arm64 $(PROJECT_DIR)/Externals/ios-sherpa/onnxruntime.xcframework/ios-arm64\n"
        "        OTHER_LDFLAGS[arch=arm64]: $(inherited) -framework SherpaOnnxC -framework onnxruntime -framework CoreML -framework Accelerate -lc++ -lbz2\n"
    )
    if "CODE_SIGNING_ALLOWED" not in out:
        out = out.replace(marker, inject, 1)

    # Replace `tauri ios xcode-script` (which panics outside `tauri ios build` waiting for a
    # WebSocket server-addr IPC file) with a verification check against the prebuilt libapp.a.
    out = re.sub(
        r"      - script: pnpm tauri ios xcode-script[^\n]*\n",
        '      - script: test -f "${SRCROOT}/Externals/arm64/${CONFIGURATION}/libapp.a" && echo "Using prebuilt Externals/arm64/${CONFIGURATION}/libapp.a"\n',
        out,
    )

    # Remove ShareExtension and ReadestWidget top-level targets completely so Xcode doesn't build/sign them.
    for ext_name in ("ShareExtension", "ReadestWidget"):
        pattern = rf"\n  #[^\n]*\n(?:  #[^\n]*\n)*  {ext_name}:.*?(?=\n  [A-Za-z_][A-Za-z0-9_]*:|\Z)"
        out = re.sub(pattern, "\n", out, flags=re.DOTALL)
        # Fallback if there is no comment block right above the target.
        pattern_bare = rf"\n  {ext_name}:.*?(?=\n  [A-Za-z_][A-Za-z0-9_]*:|\Z)"
        out = re.sub(pattern_bare, "\n", out, flags=re.DOTALL)

    return out


def merge_info_plist(
    base_plist_path: Path,
    beta_plist_path: Path,
    version: str,
    build_num: str,
    common_plist_path: Path | None = None,
) -> None:
    if base_plist_path.is_file():
        with base_plist_path.open("rb") as f:
            info = plistlib.load(f)
    else:
        info = {}

    if common_plist_path is not None and common_plist_path.is_file():
        with common_plist_path.open("rb") as f:
            common = plistlib.load(f)
        for k, v in common.items():
            info[k] = v

    with beta_plist_path.open("rb") as f:
        beta = plistlib.load(f)

    # Copy all beta keys, overwriting upstream Readest identity/scene/iCloud entries.
    for k, v in beta.items():
        info[k] = v

    info.pop("NSUbiquitousContainers", None)
    info["NSFaceIDUsageDescription"] = f"{DISPLAY_NAME} uses Face ID to unlock the app."
    info["CFBundleExecutable"] = "$(EXECUTABLE_NAME)"
    info["CFBundlePackageType"] = "APPL"
    info["CFBundleInfoDictionaryVersion"] = "6.0"
    info["CFBundleIdentifier"] = "$(PRODUCT_BUNDLE_IDENTIFIER)"
    info["CFBundleName"] = "$(PRODUCT_NAME)"
    info["CFBundleDisplayName"] = DISPLAY_NAME
    info["CFBundleShortVersionString"] = version
    info["CFBundleVersion"] = build_num
    info["MinimumOSVersion"] = MIN_IOS
    info.setdefault("LSRequiresIPhoneOS", True)
    info.setdefault("UILaunchStoryboardName", "LaunchScreen")
    info.setdefault("UIRequiredDeviceCapabilities", ["arm64"])
    info.setdefault(
        "UISupportedInterfaceOrientations",
        ["UIInterfaceOrientationPortrait", "UIInterfaceOrientationLandscapeLeft", "UIInterfaceOrientationLandscapeRight"],
    )
    info.setdefault(
        "UISupportedInterfaceOrientations~ipad",
        [
            "UIInterfaceOrientationPortrait",
            "UIInterfaceOrientationPortraitUpsideDown",
            "UIInterfaceOrientationLandscapeLeft",
            "UIInterfaceOrientationLandscapeRight",
        ],
    )

    base_plist_path.parent.mkdir(parents=True, exist_ok=True)
    with base_plist_path.open("wb") as f:
        plistlib.dump(info, f)


def _deep_merge(base: dict, override: dict) -> dict:
    merged = dict(base)
    for k, v in override.items():
        if isinstance(v, dict) and isinstance(merged.get(k), dict):
            merged[k] = _deep_merge(merged[k], v)
        else:
            merged[k] = v
    return merged


def merge_tauri_conf(base_conf_path: Path, beta_conf_path: Path) -> None:
    base = json.loads(base_conf_path.read_text(encoding="utf-8"))
    beta = json.loads(beta_conf_path.read_text(encoding="utf-8"))
    merged = _deep_merge(base, beta)
    base_conf_path.write_text(json.dumps(merged, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(
        f"MERGED_TAURI_CONF id={merged.get('identifier')} name={merged.get('productName')} "
        f"path={base_conf_path}"
    )


def prepare(root: Path, build_num: str) -> None:
    version = read_app_version(root)
    src_tauri = root / "apps/readest-app/src-tauri"
    apple_dir = src_tauri / "gen/apple"
    project_yml = apple_dir / "project.yml"
    if not project_yml.is_file():
        raise FileNotFoundError(f"Missing {project_yml}")

    patched = patch_project_yml(project_yml.read_text(encoding="utf-8"), version, build_num)
    project_yml.write_text(patched, encoding="utf-8")

    write_empty_entitlements(apple_dir / "Readest_iOS/Readest_iOS.entitlements")
    (apple_dir / "Externals").mkdir(parents=True, exist_ok=True)
    (apple_dir / "assets").mkdir(parents=True, exist_ok=True)
    install_ios_appicon(root, apple_dir)
    merge_info_plist(
        apple_dir / "Readest_iOS/Info.plist",
        src_tauri / "Info-ios-beta.plist",
        version,
        build_num,
        common_plist_path=src_tauri / "Info.plist",
    )
    print(f"PREPARED_IOS_SIDELOAD version={version} build={build_num} id={BUNDLE_ID}")


def verify_ipa(ipa_path: Path) -> None:
    if not ipa_path.is_file():
        raise FileNotFoundError(f"Missing IPA: {ipa_path}")

    size = ipa_path.stat().st_size
    sha256 = hashlib.sha256(ipa_path.read_bytes()).hexdigest()

    with zipfile.ZipFile(ipa_path, "r") as zf:
        names = zf.namelist()
        app_prefixes = sorted({n.split("/", 2)[0] + "/" + n.split("/", 2)[1] + "/" for n in names if n.startswith("Payload/") and n.count("/") >= 2 and n.split("/")[1].endswith(".app")})
        if len(app_prefixes) != 1:
            raise AssertionError(f"Expected 1 .app bundle under Payload/, found: {app_prefixes}")
        app_prefix = app_prefixes[0]

        appex = [n for n in names if n.startswith(app_prefix + "PlugIns/") and ".appex/" in n]
        if appex:
            raise AssertionError(f"Unexpected embedded extensions (should be 0 for free Apple ID sideload): {appex[:5]}")

        # Reject invalid framework stubs (e.g. Sentry.framework MinimumOSVersion 100.0) that break sideloaders.
        fw_plists = [
            n
            for n in names
            if n.startswith(app_prefix + "Frameworks/")
            and n.endswith(".framework/Info.plist")
        ]
        for fw_plist in fw_plists:
            fw_info = plistlib.loads(zf.read(fw_plist))
            fw_min = str(fw_info.get("MinimumOSVersion", ""))
            major_part = fw_min.split(".", 1)[0]
            if major_part.isdigit() and int(major_part) >= 50:
                raise AssertionError(
                    f"Embedded framework {fw_plist} has invalid MinimumOSVersion={fw_min!r} (breaks sideloading)"
                )

        info_name = app_prefix + "Info.plist"
        if info_name not in names:
            raise AssertionError(f"Missing {info_name} inside IPA")
        info = plistlib.loads(zf.read(info_name))

        bid = info.get("CFBundleIdentifier")
        dname = info.get("CFBundleDisplayName")
        bg = info.get("UIBackgroundModes") or []
        min_os = info.get("MinimumOSVersion")
        if bid != BUNDLE_ID:
            raise AssertionError(f"CFBundleIdentifier mismatch: {bid!r} != {BUNDLE_ID!r}")
        if dname != DISPLAY_NAME:
            raise AssertionError(f"CFBundleDisplayName mismatch: {dname!r} != {DISPLAY_NAME!r}")
        if "audio" not in bg:
            raise AssertionError(f"UIBackgroundModes missing 'audio': {bg!r}")
        if min_os != MIN_IOS:
            raise AssertionError(f"MinimumOSVersion mismatch: {min_os!r} != {MIN_IOS!r}")

        has_chunks = any("_next/static/chunks/" in n for n in names)
        has_index = any(n.endswith("/index.html") for n in names)
        exec_name = info.get("CFBundleExecutable", "")
        exec_entry = app_prefix + exec_name if exec_name else ""
        if not exec_name or exec_entry not in names:
            raise AssertionError(f"CFBundleExecutable missing or not present in IPA: {exec_name!r}")
        if info.get("CFBundlePackageType") != "APPL":
            raise AssertionError(f"CFBundlePackageType mismatch: {info.get('CFBundlePackageType')!r} != 'APPL'")
        if not info.get("CFBundleDocumentTypes"):
            raise AssertionError("CFBundleDocumentTypes missing from Info.plist")
        exec_size = zf.getinfo(exec_entry).file_size
        # Tauri v2 with `tauri/custom-protocol` embeds frontendDist inside the compiled Mach-O
        # binary (compressed), so either loose web files or a substantial embedded binary is valid.
        if not (has_chunks or has_index or exec_size >= 5_000_000):
            raise AssertionError(
                f"No embedded frontend web assets found inside .app bundle (exec={exec_entry}, size={exec_size})!"
            )

        has_icon = any("AppIcon" in n and n.endswith(".png") for n in names) or any(
            n.endswith("Assets.car") for n in names
        )
        if not has_icon:
            raise AssertionError("No AppIcon PNG or Assets.car found inside .app bundle!")

    print(f"IPA_VERIFIED=OK path={ipa_path} size={size} sha256={sha256}")
    print(f"IPA_INFO id={bid} name={dname} minOS={min_os} bg={bg} chunks={has_chunks} index={has_index} execSize={exec_size}")


def self_test() -> None:
    root = repo_root()
    version = read_app_version(root)
    orig = (root / "apps/readest-app/src-tauri/gen/apple/project.yml").read_text(encoding="utf-8")
    patched = patch_project_yml(orig, version, "12032")
    assert f"PRODUCT_BUNDLE_IDENTIFIER: {BUNDLE_ID}" in patched
    assert "J5W48D69VR" not in patched
    assert "UNSIGNED00" not in patched
    assert "ShareExtension:" not in patched
    assert "ReadestWidget:" not in patched
    assert "CarPlayBootstrap.m" in patched  # inside excludes
    assert "Vision.framework" in patched
    assert "PDFKit.framework" in patched
    assert "CODE_SIGNING_ALLOWED: \"NO\"" in patched
    assert "SherpaOnnxC" in patched
    assert "onnxruntime" in patched
    assert "CoreML" in patched
    assert "Accelerate" in patched
    assert "-lc++" in patched
    assert "-lbz2" in patched
    assert "xcode-script" not in patched
    assert "Using prebuilt Externals/arm64/${CONFIGURATION}/libapp.a" in patched
    assert "com.bilingify.readest" not in "\n".join(
        line for line in patched.splitlines() if not line.lstrip().startswith("#")
    )

    with tempfile.TemporaryDirectory() as td:
        tmp_conf = Path(td) / "tauri.conf.json"
        shutil.copy2(root / "apps/readest-app/src-tauri/tauri.conf.json", tmp_conf)
        merge_tauri_conf(tmp_conf, root / "apps/readest-app/src-tauri/tauri.ios-beta.conf.json")
        merged_conf = json.loads(tmp_conf.read_text(encoding="utf-8"))
        assert merged_conf["identifier"] == BUNDLE_ID
        assert merged_conf["productName"] == DISPLAY_NAME
        assert merged_conf["build"]["beforeBuildCommand"] == ""
        assert merged_conf["bundle"]["iOS"]["developmentTeam"] == "UNSIGNED00"
        assert merged_conf["bundle"]["iOS"]["infoPlist"] == "./Info-ios-beta.plist"

        tmp_plist = Path(td) / "Info.plist"
        merge_info_plist(
            tmp_plist,
            root / "apps/readest-app/src-tauri/Info-ios-beta.plist",
            version,
            "12032",
            common_plist_path=root / "apps/readest-app/src-tauri/Info.plist",
        )
        info = plistlib.loads(tmp_plist.read_bytes())
        assert info["CFBundleDisplayName"] == DISPLAY_NAME
        assert info["CFBundleExecutable"] == "$(EXECUTABLE_NAME)"
        assert info["CFBundlePackageType"] == "APPL"
        assert info["CFBundleInfoDictionaryVersion"] == "6.0"
        assert info["UIRequiredDeviceCapabilities"] == ["arm64"]
        assert info["CFBundleDocumentTypes"]
        assert info["NSFaceIDUsageDescription"] == f"{DISPLAY_NAME} uses Face ID to unlock the app."
        assert info["UIBackgroundModes"] == ["audio"]
        assert "NSUbiquitousContainers" not in info
        assert info["CFBundleShortVersionString"] == version
        assert info["MinimumOSVersion"] == MIN_IOS

        fake_ipa = Path(td) / "fake.ipa"
        info["CFBundleIdentifier"] = BUNDLE_ID
        info["CFBundleExecutable"] = "BetaEReader"
        with zipfile.ZipFile(fake_ipa, "w") as zf:
            zf.writestr("Payload/BetaEReader.app/Info.plist", plistlib.dumps(info))
            zf.writestr("Payload/BetaEReader.app/BetaEReader", b"MACHO")
            zf.writestr("Payload/BetaEReader.app/assets/index.html", b"<html></html>")
            zf.writestr("Payload/BetaEReader.app/assets/_next/static/chunks/app.js", b"console.log(1)")
            zf.writestr("Payload/BetaEReader.app/Assets.car", b"CAR")
        verify_ipa(fake_ipa)

        bad_ipa = Path(td) / "bad_sentry.ipa"
        with zipfile.ZipFile(bad_ipa, "w") as zf:
            zf.writestr("Payload/BetaEReader.app/Info.plist", plistlib.dumps(info))
            zf.writestr("Payload/BetaEReader.app/BetaEReader", b"MACHO")
            zf.writestr("Payload/BetaEReader.app/assets/index.html", b"<html></html>")
            zf.writestr("Payload/BetaEReader.app/Assets.car", b"CAR")
            zf.writestr(
                "Payload/BetaEReader.app/Frameworks/Sentry.framework/Info.plist",
                plistlib.dumps({"CFBundleIdentifier": "io.sentry.Sentry", "MinimumOSVersion": "100.0"}),
            )
        rejected = False
        try:
            verify_ipa(bad_ipa)
        except AssertionError as exc:
            rejected = "MinimumOSVersion='100.0'" in str(exc)
        assert rejected, "verify_ipa did not reject MinimumOSVersion=100.0 framework stub"

    print("SELF_TEST=OK")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--merge-tauri-conf", action="store_true")
    parser.add_argument("--prepare", action="store_true")
    parser.add_argument("--build-number", default="1")
    parser.add_argument("--verify-ipa", type=Path)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()

    if args.self_test:
        self_test()
        return 0
    if args.merge_tauri_conf:
        src_tauri = repo_root() / "apps/readest-app/src-tauri"
        merge_tauri_conf(src_tauri / "tauri.conf.json", src_tauri / "tauri.ios-beta.conf.json")
    if args.prepare:
        prepare(repo_root(), args.build_number)
    if args.verify_ipa:
        verify_ipa(args.verify_ipa)
    return 0


if __name__ == "__main__":
    sys.exit(main())
