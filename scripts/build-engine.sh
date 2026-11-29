#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
build="$(mktemp -d)"
trap 'rm -rf "$build"' EXIT

jobs="${JOBS:-4}"
archives="$root/engine/sources"
llvm_nm="${LLVM_NM:-$(dirname "$(command -v emcc)")/../bin/llvm-nm}"

cd "$archives"
shasum -a 256 -c <<'SUMS'
7138d28c96d9d3e3af4ee3d8cad72741f8ffb40da90c1112235dea3ecd3178a3  ffmpeg-8.1.3.tar.xz
ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e  lame-3.100.tar.gz
SUMS
tar -xf ffmpeg-8.1.3.tar.xz -C "$build"
tar -xf lame-3.100.tar.gz -C "$build"

cd "$build/lame-3.100"
CFLAGS="-Oz" emconfigure ./configure --host=x86_64-unknown-linux-gnu \
  --disable-shared --enable-static --disable-frontend --disable-decoder --disable-nasm
emmake make -C libmp3lame -j "$jobs"

cd "$build/ffmpeg-8.1.3"
decoders=aac,aac_latm,ac3,alac,dca,eac3,flac,mp3,mp3float,opus,vorbis
decoders+=,pcm_alaw,pcm_mulaw,pcm_f32be,pcm_f32le,pcm_f64be,pcm_f64le
decoders+=,pcm_s8,pcm_u8,pcm_s16be,pcm_s16le,pcm_s24be,pcm_s24le,pcm_s32be,pcm_s32le
./configure --enable-cross-compile --target-os=none --arch=wasm32 \
  --cc=emcc --cxx=em++ --ld=emcc --ar=emar --ranlib=emranlib --nm="$llvm_nm" \
  --disable-autodetect --disable-network --disable-programs --disable-doc \
  --disable-debug --disable-asm --disable-pthreads --disable-w32threads --disable-os2threads \
  --disable-avdevice --disable-avfilter --disable-swscale --disable-everything \
  --enable-small --enable-demuxer=mov --enable-decoder="$decoders" \
  --enable-parser=aac,ac3,dca,flac,mpegaudio,opus,vorbis \
  --extra-cflags=-Oz
emmake make -j "$jobs"

emcc -Oz --no-entry "$root/engine/convert.c" \
  -I "$PWD" -I "$build/lame-3.100/include" \
  libavformat/libavformat.a libavcodec/libavcodec.a \
  libswresample/libswresample.a libavutil/libavutil.a \
  "$build/lame-3.100/libmp3lame/.libs/libmp3lame.a" \
  -sMODULARIZE -sEXPORT_NAME=createAudioEngine -sENVIRONMENT=worker \
  -sWASM_ASYNC_COMPILATION=0 -sALLOW_MEMORY_GROWTH -sMAXIMUM_MEMORY=268435456 \
  -sASYNCIFY -sASYNCIFY_STACK_SIZE=65536 -sEXPORTED_RUNTIME_METHODS=ccall \
  -sINCOMING_MODULE_JS_API=wasmBinary -sEXPORTED_FUNCTIONS=_convert \
  -o "$build/audio-engine.js"

install -m 644 "$build/audio-engine.js" "$build/audio-engine.wasm" "$root/engine/"
