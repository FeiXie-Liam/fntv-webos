# Third-party components

- CryptoJS 4.2.0 — MIT license, https://github.com/brix/crypto-js
- LG webOSTV.js 1.2.13 — LG Electronics, Apache-2.0, https://webostv.developer.lge.com/develop/references/webostvjs-introduction

Application UI and local relay implementation are maintained with this project. The Android APK and its native libraries are not included in the IPK.

- Mediabunny 1.66.7 — MPL-2.0, https://github.com/Vanilagy/mediabunny. Unmodified browser bundle: vendor/mediabunny.js. Complete upstream source archive: vendor/mediabunny-source.tgz. License: vendor/MEDIABUNNY-LICENSE.txt.
- SoundTouchJS 0.3.0 — LGPL-2.1, https://github.com/cutterbl/SoundTouchJS. Readable implementation: vendor/soundtouch.js. The ES module export is wrapped in a global SoundTouchLibrary for importScripts; algorithms are unchanged. Upstream package, original sources in source map, and build scripts: vendor/soundtouch-source.tgz. License: vendor/SOUNDTOUCH-LICENSE.txt. Users may modify and replace this local library and repackage the app with ares-package.

- Audio-only FFmpeg 7.1.4 WASM build — LGPL-2.1-or-later, https://ffmpeg.org. Contains audio decoders and libswresample; no video decoders or encoders. License: vendor/audio-decoder/LICENSE.txt. Complete corresponding upstream source archive, C binding, build recipe and exact configuration headers: vendor/audio-decoder/source/. Emscripten 3.1.6 is required only for rebuilding; the app has no external decoding service. Output is stereo 48 kHz PCM. Users may replace and rebuild this local library.
