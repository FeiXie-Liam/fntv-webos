# Audio-only FFmpeg WASM

This module is built from FFmpeg 7.1.4 under LGPL-2.1-or-later with Emscripten 3.1.6. It provides local audio decoding and stereo 48 kHz PCM output. No video decoder, encoder, network protocol, demuxer or muxer is enabled.

Complete corresponding source and build configuration are in source/: the unmodified FFmpeg release archive, decoder.c binding, build.sh, config.h and config_components.h. The source archive was downloaded from https://www.ffmpeg.org/releases/ffmpeg-7.1.4.tar.xz.

To rebuild on Ubuntu with emscripten 3.1.6, clang-15 and make installed, enter source/, extract ffmpeg-7.1.4.tar.xz, and run bash build.sh. Replace this folder's audio-decoder.js and audio-decoder.wasm with the two files from source/dist/. Repackage the app with ares-package. The library is replaceable; no external service is used at runtime.

The application uses this module for DTS and TrueHD compatibility. Supported native audio remains on the television's original media path. Compatibility output is PCM stereo rather than DTS/TrueHD/Atmos passthrough.
