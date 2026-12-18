import { readFile, writeFile } from 'node:fs/promises';
import { at, hash } from './lib/project.mjs';
const components = [
  {
    name: 'CryptoJS',
    version: '4.2.0',
    license: 'MIT',
    url: 'https://github.com/brix/crypto-js/tree/4.2.0',
  },
  {
    name: 'webOSTV.js',
    version: '1.2.13',
    license: 'Apache-2.0',
    url: 'https://github.com/webOS-TV-app-samples/webOSTVJSLibrary/tree/90bd0dee3adb41fb2e12d703cc306259a89636b3/webOSTV_js/lib/webOSTVjs-1.2.13',
  },
  {
    name: 'Mediabunny',
    version: '1.66.7',
    license: 'MPL-2.0',
    url: 'https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.7.tgz',
  },
  {
    name: 'SoundTouchJS',
    version: '0.3.0',
    license: 'LGPL-2.1',
    url: 'https://registry.npmjs.org/soundtouchjs/-/soundtouchjs-0.3.0.tgz',
  },
  {
    name: 'FFmpeg 音频 WASM',
    version: '7.1.4',
    license: 'LGPL-2.1-or-later',
    url: 'https://www.ffmpeg.org/releases/ffmpeg-7.1.4.tar.xz',
  },
  {
    name: 'libass WASM',
    version: '4.1.0',
    license:
      'LGPL-2.1-or-later AND FTL AND MIT AND MIT-Modern-Variant AND ISC AND NTP AND Zlib AND BSL-1.0',
    url: 'https://github.com/libass/JavascriptSubtitlesOctopus/releases/tag/4.1.0',
  },
  {
    name: 'Noto Sans CJK SC',
    version: '2.004',
    license: 'OFL-1.1',
    url: 'https://github.com/notofonts/noto-cjk/tree/523d033d6cb47f4a80c58a35753646f5c3608a78',
  },
];
const mappings = [
  ['third_party/crypto-js/crypto-js.js', 'crypto-js.js', 'CryptoJS'],
  ['third_party/crypto-js/LICENSE.txt', 'LICENSE-CryptoJS.txt', 'CryptoJS'],
  ['third_party/webostv/webOSTV.js', 'webOSTV.js', 'webOSTV.js'],
  ['third_party/webostv/LICENSE-2.0.txt', 'LICENSE-webOSTV.txt', 'webOSTV.js'],
  ...['mediabunny.js', 'mediabunny-source.tgz', 'MEDIABUNNY-LICENSE.txt'].map((name) => [
    `third_party/mediabunny/${name}`,
    `vendor/${name}`,
    'Mediabunny',
  ]),
  ...['soundtouch.js', 'soundtouch-source.tgz', 'SOUNDTOUCH-LICENSE.txt'].map((name) => [
    `third_party/soundtouch/${name}`,
    `vendor/${name}`,
    'SoundTouchJS',
  ]),
  ['third_party/ffmpeg/LICENSE.txt', 'vendor/audio-decoder/LICENSE.txt', 'FFmpeg 音频 WASM'],
  [
    'third_party/ffmpeg/ffmpeg-7.1.4.tar.xz',
    'vendor/audio-decoder/source/ffmpeg-7.1.4.tar.xz',
    'FFmpeg 音频 WASM',
  ],
  ...['audio-decoder.js', 'audio-decoder.wasm'].map((name) => [
    `packages/audio-decoder/prebuilt/${name}`,
    `vendor/audio-decoder/${name}`,
    'FFmpeg 音频 WASM',
  ]),
  ...['build.sh', 'decoder.c'].map((name) => [
    `packages/audio-decoder/src/${name}`,
    `vendor/audio-decoder/source/${name}`,
    'FFmpeg 音频 WASM',
  ]),
  ...['config.h', 'config_components.h'].map((name) => [
    `packages/audio-decoder/reference/${name}`,
    `vendor/audio-decoder/source/${name}`,
    'FFmpeg 音频 WASM',
  ]),
  ['packages/audio-decoder/README.md', 'vendor/audio-decoder/README.md', 'FFmpeg 音频 WASM'],
  ...[
    'subtitles-octopus.js',
    'subtitles-octopus-worker.js',
    'subtitles-octopus-worker.wasm',
    'COPYRIGHT',
    'LICENSE.txt',
    'libass-wasm-4.1.0.tgz',
    'sources.json',
    'README.md',
    'octopus-source.tgz',
    'libass-source.tgz',
    'brotli-source.tgz',
    'expat-source.tgz',
    'fontconfig-source.tgz',
    'freetype-source.tgz',
    'fribidi-source.tgz',
    'harfbuzz-source.tgz',
  ].map((name) => [`third_party/libass-wasm/${name}`, `vendor/libass/${name}`, 'libass WASM']),
  ...['NotoSansCJKsc-Regular.otf', 'NOTO-LICENSE.txt'].map((name) => [
    `third_party/libass-wasm/${name}`,
    `vendor/libass/${name}`,
    'Noto Sans CJK SC',
  ]),
];
const files = await Promise.all(
  mappings.map(async ([source, target, component]) => ({
    source,
    target: `build/tv/${target}`,
    component,
    sha256: hash(await readFile(at(source))),
  })),
);
await writeFile(
  at('config/vendor-manifest.json'),
  JSON.stringify({ components, files }, null, 2) + '\n',
);
console.log('已更新第三方清单；提交前必须人工核对来源、许可证及校验值');
