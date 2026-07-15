#!/bin/bash

# Build/download the redistributable, universal macOS command-line tools used
# by Lightning Edit. Large binaries stay out of git and are copied into
# assets/bin before the installer package is assembled.

set -euo pipefail
export COPYFILE_DISABLE=1

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
BIN_DIR="$PROJECT_ROOT/assets/bin"
WHISPER_DIR="$BIN_DIR/whispercpp"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/lightningedit-mac-deps.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT

FFMPEG_VERSION="8.1.2"
FFMPEG_SHA256="464beb5e7bf0c311e68b45ae2f04e9cc2af88851abb4082231742a74d97b524c"
WHISPER_VERSION="1.9.1"
WHISPER_SHA256="147267177eef7b22ec3d2476dd514d1b12e160e176230b740e3d1bd600118447"
MODEL_SHA256="a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002"
DEPLOYMENT_TARGET="11.0"
JOBS="$(/usr/sbin/sysctl -n hw.logicalcpu 2>/dev/null || echo 4)"

for command in curl shasum tar cmake make lipo codesign clang; do
    if ! command -v "$command" >/dev/null 2>&1; then
        echo "Error: $command is required to prepare the macOS dependencies." >&2
        exit 1
    fi
done
CMAKE_BIN="$(command -v cmake)"

download_and_verify() {
    local url="$1"
    local destination="$2"
    local expected="$3"
    /usr/bin/curl -fL --retry 3 --connect-timeout 20 -o "$destination" "$url"
    if [[ "$(/usr/bin/shasum -a 256 "$destination" | awk '{print $1}')" != "$expected" ]]; then
        echo "Error: checksum mismatch for $url" >&2
        exit 1
    fi
}

echo "Downloading FFmpeg $FFMPEG_VERSION source…"
FFMPEG_ARCHIVE="$WORK_DIR/ffmpeg.tar.xz"
download_and_verify \
    "https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz" \
    "$FFMPEG_ARCHIVE" \
    "$FFMPEG_SHA256"
/usr/bin/tar -xJf "$FFMPEG_ARCHIVE" -C "$WORK_DIR"
FFMPEG_SOURCE="$WORK_DIR/ffmpeg-${FFMPEG_VERSION}"

for arch in arm64 x86_64; do
    echo "Building FFmpeg for $arch…"
    build_dir="$WORK_DIR/ffmpeg-build-$arch"
    mkdir -p "$build_dir"
    pushd "$build_dir" >/dev/null
    cross_args=()
    if [[ "$arch" == "x86_64" ]]; then
        cross_args+=(--enable-cross-compile --disable-x86asm)
    fi
    "$FFMPEG_SOURCE/configure" \
        --arch="$arch" \
        --target-os=darwin \
        "${cross_args[@]}" \
        --cc=clang \
        --extra-cflags="-arch $arch -mmacosx-version-min=$DEPLOYMENT_TARGET" \
        --extra-ldflags="-arch $arch -mmacosx-version-min=$DEPLOYMENT_TARGET" \
        --disable-shared \
        --enable-static \
        --disable-autodetect \
        --disable-gpl \
        --disable-nonfree \
        --disable-version3 \
        --disable-network \
        --disable-doc \
        --disable-debug \
        --disable-ffplay \
        --disable-ffprobe >"$WORK_DIR/ffmpeg-config-$arch.log"
    /usr/bin/make -j"$JOBS" ffmpeg >"$WORK_DIR/ffmpeg-build-$arch.log" 2>&1
    popd >/dev/null
done

mkdir -p "$BIN_DIR" "$WHISPER_DIR"
/usr/bin/lipo -create \
    "$WORK_DIR/ffmpeg-build-arm64/ffmpeg" \
    "$WORK_DIR/ffmpeg-build-x86_64/ffmpeg" \
    -output "$BIN_DIR/ffmpeg"
/bin/chmod 755 "$BIN_DIR/ffmpeg"
/usr/bin/codesign --force --sign - "$BIN_DIR/ffmpeg"
/bin/cp "$FFMPEG_SOURCE/COPYING.LGPLv2.1" "$BIN_DIR/FFMPEG-LICENSE.txt"

echo "Downloading whisper.cpp $WHISPER_VERSION source…"
WHISPER_ARCHIVE="$WORK_DIR/whisper.tar.gz"
download_and_verify \
    "https://github.com/ggml-org/whisper.cpp/archive/refs/tags/v${WHISPER_VERSION}.tar.gz" \
    "$WHISPER_ARCHIVE" \
    "$WHISPER_SHA256"
/usr/bin/tar -xzf "$WHISPER_ARCHIVE" -C "$WORK_DIR"
WHISPER_SOURCE="$WORK_DIR/whisper.cpp-${WHISPER_VERSION}"

echo "Building universal whisper.cpp…"
"$CMAKE_BIN" -S "$WHISPER_SOURCE" -B "$WORK_DIR/whisper-build" \
    -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_OSX_ARCHITECTURES="arm64;x86_64" \
    -DCMAKE_OSX_DEPLOYMENT_TARGET="$DEPLOYMENT_TARGET" \
    -DBUILD_SHARED_LIBS=OFF \
    -DWHISPER_BUILD_TESTS=OFF \
    -DWHISPER_BUILD_EXAMPLES=ON \
    -DWHISPER_BUILD_SERVER=OFF >"$WORK_DIR/whisper-config.log"
"$CMAKE_BIN" --build "$WORK_DIR/whisper-build" --config Release --target whisper-cli -j"$JOBS" >"$WORK_DIR/whisper-build.log" 2>&1
/bin/cp "$WORK_DIR/whisper-build/bin/whisper-cli" "$WHISPER_DIR/whisper-cli"
/bin/chmod 755 "$WHISPER_DIR/whisper-cli"
/usr/bin/codesign --force --sign - "$WHISPER_DIR/whisper-cli"
/bin/cp "$WHISPER_SOURCE/LICENSE" "$WHISPER_DIR/WHISPERCPP-LICENSE.txt"

echo "Downloading the Whisper base English model…"
download_and_verify \
    "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin" \
    "$WHISPER_DIR/ggml-base.bin" \
    "$MODEL_SHA256"
/bin/cp "$SCRIPT_DIR/dependencies/OPENAI-WHISPER-LICENSE.txt" "$WHISPER_DIR/OPENAI-WHISPER-LICENSE.txt"
/bin/cp "$SCRIPT_DIR/dependencies/THIRD-PARTY-NOTICES.txt" "$BIN_DIR/THIRD-PARTY-NOTICES.txt"

/usr/bin/xattr -cr "$BIN_DIR" 2>/dev/null || true

"$BIN_DIR/ffmpeg" -version | sed -n '1p'
"$WHISPER_DIR/whisper-cli" --version | sed -n '1p'
echo "Prepared universal macOS dependencies in $BIN_DIR"
