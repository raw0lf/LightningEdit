#!/bin/bash

# Build a downloadable macOS Installer package containing the current
# Lightning Edit source tree. The package installs the CEP extension for all
# users and enables PlayerDebugMode for the logged-in user.

set -euo pipefail
export COPYFILE_DISABLE=1

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
MANIFEST="$PROJECT_ROOT/CSXS/manifest.xml"
OUTPUT_DIR="$PROJECT_ROOT/dist"

if ! command -v pkgbuild >/dev/null 2>&1; then
    echo "Error: pkgbuild is required. Run this script on macOS with Xcode Command Line Tools installed." >&2
    exit 1
fi

VERSION="$(sed -n 's/.*ExtensionBundleVersion="\([^"]*\)".*/\1/p' "$MANIFEST" | head -n 1)"
if [[ -z "$VERSION" ]]; then
    echo "Error: could not read ExtensionBundleVersion from $MANIFEST" >&2
    exit 1
fi

REQUIRED_DEPENDENCIES=(
    "$PROJECT_ROOT/assets/bin/ffmpeg"
    "$PROJECT_ROOT/assets/bin/whispercpp/whisper-cli"
    "$PROJECT_ROOT/assets/bin/whispercpp/ggml-base.bin"
)
for dependency in "${REQUIRED_DEPENDENCIES[@]}"; do
    if [[ ! -f "$dependency" ]]; then
        echo "macOS runtime dependencies are missing; preparing them now…"
        "$SCRIPT_DIR/prepare-macos-dependencies.sh"
        break
    fi
done

for dependency in "${REQUIRED_DEPENDENCIES[@]}"; do
    if [[ ! -f "$dependency" ]]; then
        echo "Error: required macOS dependency was not prepared: $dependency" >&2
        exit 1
    fi
done

for executable in \
    "$PROJECT_ROOT/assets/bin/ffmpeg" \
    "$PROJECT_ROOT/assets/bin/whispercpp/whisper-cli"; do
    if [[ ! -x "$executable" ]]; then
        echo "Error: macOS dependency is not executable: $executable" >&2
        exit 1
    fi
    /usr/bin/lipo "$executable" -verify_arch arm64 x86_64 >/dev/null
    /usr/bin/codesign --verify "$executable"
done

EXPECTED_MODEL_SHA256="a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002"
ACTUAL_MODEL_SHA256="$(/usr/bin/shasum -a 256 "$PROJECT_ROOT/assets/bin/whispercpp/ggml-base.bin" | awk '{print $1}')"
if [[ "$ACTUAL_MODEL_SHA256" != "$EXPECTED_MODEL_SHA256" ]]; then
    echo "Error: bundled Whisper model checksum does not match the expected release." >&2
    exit 1
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/lightningedit-pkg.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT

EXTENSION_ROOT="$WORK_DIR/root/Library/Application Support/Adobe/CEP/extensions/com.amin.lightningedit"
mkdir -p "$EXTENSION_ROOT" "$OUTPUT_DIR"

for directory in CSXS img js assets; do
    COPYFILE_DISABLE=1 /usr/bin/ditto --norsrc --noextattr "$PROJECT_ROOT/$directory" "$EXTENSION_ROOT/$directory"
done

for file in index.html script.jsx "lil shake.prfpset"; do
    COPYFILE_DISABLE=1 /usr/bin/ditto --norsrc --noextattr "$PROJECT_ROOT/$file" "$EXTENSION_ROOT/$file"
done

# A checkout used for both release platforms may also contain ignored Windows
# runtime files. Keep them out of the Mac download without changing the source
# tree or the existing Windows installer.
rm -rf "$EXTENSION_ROOT/assets/bin/parakeet"
find "$EXTENSION_ROOT/assets/bin" -type f \( -iname '*.exe' -o -iname '*.dll' -o -iname '*.pyd' \) -delete

# Finder metadata never belongs in the extension or release artifact.
find "$WORK_DIR/root" \( -name '.DS_Store' -o -name '._*' \) -delete
/usr/bin/xattr -cr "$WORK_DIR/root"

PACKAGE_PATH="$OUTPUT_DIR/Install_Lightning_Edit_v${VERSION}_macOS.pkg"
rm -f "$PACKAGE_PATH" "$PACKAGE_PATH.sha256"

/usr/bin/pkgbuild \
    --root "$WORK_DIR/root" \
    --scripts "$SCRIPT_DIR/scripts" \
    --identifier "com.amin.lightningedit.installer" \
    --version "$VERSION" \
    --install-location "/" \
    --ownership recommended \
    "$PACKAGE_PATH"

(
    cd "$OUTPUT_DIR"
    /usr/bin/shasum -a 256 "$(basename "$PACKAGE_PATH")" > "$(basename "$PACKAGE_PATH").sha256"
)

echo "Built: $PACKAGE_PATH"
echo "SHA-256: $PACKAGE_PATH.sha256"
