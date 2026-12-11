#!/usr/bin/env bash
set -euo pipefail
build_root=$(cd -- "$(dirname -- "$0")" && pwd)
source_root="$build_root/ffmpeg-7.1.4"
cd "$source_root"
emconfigure ./configure --cc=emcc --cxx=em++ --ar=emar --ranlib=emranlib \
  --nm=emnm --host-cc=clang-15 --target-os=none --arch=wasm32 --enable-cross-compile \
  --disable-everything --disable-programs --disable-doc --disable-debug \
  --disable-pthreads --disable-network --disable-autodetect --disable-asm \
  --disable-x86asm --disable-symver --enable-small --disable-avformat \
  --disable-avdevice --disable-avfilter --disable-swscale --disable-postproc \
  --enable-avcodec --enable-avutil --enable-swresample \
  --enable-decoder=dca,truehd,mlp,ac3,eac3,aac,mp3,flac,opus,vorbis \
  --extra-cflags='-O3 -fno-strict-aliasing' --extra-ldflags='-O3'
emmake make -j8
cd "$build_root"
mkdir -p dist
emcc decoder.c -I"$source_root" \
  "$source_root/libavcodec/libavcodec.a" "$source_root/libswresample/libswresample.a" \
  "$source_root/libavutil/libavutil.a" -O3 -lm \
  -s MODULARIZE=1 -s EXPORT_NAME=FntvAudioDecoder -s ALLOW_MEMORY_GROWTH=1 \
  -s INITIAL_MEMORY=33554432 -s MAXIMUM_MEMORY=268435456 \
  -s ENVIRONMENT=web,worker,node -s FILESYSTEM=0 \
  -s EXPORTED_FUNCTIONS='["_decoder_open","_decoder_send","_decoder_flush","_decoder_receive","_decoder_data","_decoder_pts","_decoder_close","_malloc","_free"]' \
  -s EXPORTED_RUNTIME_METHODS='["cwrap","stringToUTF8","lengthBytesUTF8"]' \
  -o dist/audio-decoder.js
