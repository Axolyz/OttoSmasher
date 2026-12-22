#!/usr/bin/env bash
# Run from repo root after fetch_third_party.py. Windows: MSYS2 UCRT64.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
src=$root/third_party/media-src
work=$root/third_party/media-build
prefix=$work/sdk
jobs=${JOBS:-6}
mkdir -p "$work"
cd "$work"
for archive in "$src"/{av-19.1.0.tar.gz,dav1d-1.5.4.tar.xz,ffmpeg-9.0.2.tar.xz,lame-3.100.tar.gz,linear.tar.gz,openh264-2.6.0.tar.gz,pkgconf-2.3.0.tar.xz,stretch.tar.gz}; do
    tar xf "$archive"
done
export PKG_CONFIG_PATH="$prefix/lib/pkgconfig"
if [[ $(uname) = Darwin ]]; then
    export MACOSX_DEPLOYMENT_TARGET=14.0
    export SDKROOT="$("$root/tools/uv" run --no-sync python -c 'import os,sys;sys.path.insert(0,sys.argv[1]);import build_domino;build_domino.pick_sdk();print(os.getenv("SDKROOT",""))' "$root/tools")"
    (cd pkgconf-2.3.0 && ./configure --prefix="$prefix" --disable-shared && make -j"$jobs" install)
    export PKG_CONFIG="$prefix/bin/pkgconf"
    run=("$root/tools/uv" run --no-sync --with meson --with ninja bash)
    openh264_os=darwin
    extra=(--install-name-dir=@rpath --extra-libs=-lc++)
else
    [[ ${MSYSTEM:-} = UCRT64 ]] || { echo "Expected macOS or MSYS2 UCRT64"; exit 1; }
    run=(bash)
    openh264_os=mingw_nt
    export PKG_CONFIG=pkg-config
    extra=(--target-os=mingw32 --disable-x86asm --extra-libs=-lstdc++ --extra-ldflags=-static-libgcc)
fi
"${run[@]}" -eu -s -- "$prefix" <<'MESON'
meson setup --wipe dav1d-build dav1d-1.5.4 --prefix="$1" --libdir=lib \
    --buildtype=release -Ddefault_library=static -Denable_tools=false -Denable_tests=false -Denable_asm=false
meson install -C dav1d-build
MESON
(cd openh264-2.6.0 && make -j"$jobs" OS="$openh264_os" PREFIX="$prefix" USE_ASM=No install-static)
(cd lame-3.100 && ./configure --prefix="$prefix" --disable-frontend --disable-shared --disable-gtktest --with-pic && make -j"$jobs" install)
cd ffmpeg-9.0.2
./configure --prefix="$prefix" --disable-gpl --disable-nonfree --disable-autodetect \
    --disable-static --enable-shared --disable-programs --disable-doc --disable-debug \
    --disable-network --enable-zlib --enable-libdav1d --enable-libopenh264 --enable-libmp3lame \
    --pkg-config="$PKG_CONFIG" --extra-cflags="-I$prefix/include" --extra-ldflags="-L$prefix/lib" "${extra[@]}"
grep -q 'LGPL version 2.1 or later' ffbuild/config.mak config.h
make -j"$jobs" install

if [[ $(uname) != Darwin ]]; then
    # MinGW installs MSVC-compatible import libraries alongside the DLLs.
    cp "$prefix"/bin/*.lib "$prefix/lib/"
    mkdir -p "$prefix/runtime-notices"
    : > "$prefix/runtime-notices/packages.txt"
    # Follow transitive imports, including dependencies added by the UCRT64 toolchain.
    queue=("$prefix"/bin/{av,sw}*.dll)
    for ((i=0; i<${#queue[@]}; i++)); do
        file=${queue[i]}
        imports=$(objdump -p "$file" | awk '/DLL Name:/ {print $3}' | tr -d '\r')
        echo "${file##*/} imports: $imports"
        for dll in $imports; do
            src_dll="$MINGW_PREFIX/bin/$dll"
            [[ -f "$src_dll" ]] || continue
            dest="$prefix/bin/$dll"
            [[ " ${queue[*]} " != *" $dest "* ]] || continue
            cp "$src_dll" "$dest"
            queue+=("$dest")
            package=$(pacman -Qoq "$src_dll")
            pacman -Q "$package" >> "$prefix/runtime-notices/packages.txt"
            pacman -Qql "$package" | while IFS= read -r notice; do
                if [[ "$notice" == */share/licenses/* && -f "$notice" ]]; then
                    mkdir -p "$prefix/runtime-notices/$package"
                    cp "$notice" "$prefix/runtime-notices/$package/"
                fi
            done
        done
    done
fi
