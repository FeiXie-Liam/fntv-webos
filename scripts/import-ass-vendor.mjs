import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { at } from './lib/project.mjs';

const directory = at('third_party/libass-wasm');
const proxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || 'http://127.0.0.1:7890';
await mkdir(directory, { recursive: true });
const sources = [
  [
    'octopus-source.tgz',
    'libass/JavascriptSubtitlesOctopus',
    '0b0f95a38879caf132a5516a16e8b2e2cb0382e0',
  ],
  ['libass-source.tgz', 'libass/libass', 'bef4b43ef1882b77f789f611d9cd24271ccdd65b'],
  ['brotli-source.tgz', 'google/brotli', 'e61745a6b7add50d380cfd7d3883dd6c62fc2c71'],
  ['expat-source.tgz', 'libexpat/libexpat', '654d2de0da85662fcc7644a7acd7c2dd2cfb21f0'],
  [
    'fontconfig-source.tgz',
    'sailfishos-mirror/fontconfig',
    'c45e09df1ef235d653d56aef05012f6a3cc57979',
  ],
  ['freetype-source.tgz', 'freetype/freetype', 'e8ebfe988b5f57bfb9a3ecb13c70d9791bce9ecf'],
  ['fribidi-source.tgz', 'fribidi/fribidi', '6428d8469e536bcbb6e12c7b79ba6659371c435a'],
  ['harfbuzz-source.tgz', 'harfbuzz/harfbuzz', '970321db7bddbe8c579b73751fc655a924ea3ce6'],
].map(([file, repository, commit]) => ({
  file,
  url: `https://codeload.github.com/${repository}/tar.gz/${commit}`,
  commit,
}));
const assets = [
  {
    file: 'libass-wasm-4.1.0.tgz',
    url: 'https://registry.npmjs.org/libass-wasm/-/libass-wasm-4.1.0.tgz',
    integrity:
      '+RbYT/uuI6VHExCmGyUuMg3A2gQOaCRTzSn8GGDSf3q4cEoUNiINd9u4RGfZXA1UKafW+Hv8bmcKIX4FKbSh0Q==',
  },
  {
    file: 'NotoSansCJKsc-Regular.otf',
    url: 'https://raw.githubusercontent.com/notofonts/noto-cjk/523d033d6cb47f4a80c58a35753646f5c3608a78/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Regular.otf',
    blob: 'dc15562470b4f842321894787a0d066879ccff8b',
  },
  {
    file: 'NOTO-LICENSE.txt',
    url: 'https://raw.githubusercontent.com/notofonts/noto-cjk/523d033d6cb47f4a80c58a35753646f5c3608a78/LICENSE',
  },
  ...sources,
];
let cursor = 0;
const manifest = [];
async function worker() {
  while (cursor < assets.length) {
    const item = assets[cursor++];
    let bytes;
    try {
      bytes = await readFile(`${directory}/${item.file}`);
    } catch {
      if (process.platform === 'win32') {
        const quote = (value) => "'" + value.replace(/'/g, "''") + "'";
        await promisify(execFile)(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `Invoke-WebRequest -UseBasicParsing -Proxy ${quote(proxy)} -Uri ${quote(item.url)} -OutFile ${quote(`${directory}/${item.file}`)} -TimeoutSec 90`,
          ],
          { windowsHide: true, timeout: 100000 },
        );
        bytes = await readFile(`${directory}/${item.file}`);
      } else {
        await promisify(execFile)(
          'curl',
          [
            '--proxy',
            proxy,
            '--noproxy',
            '',
            '--fail',
            '--location',
            '--max-time',
            '90',
            '--output',
            `${directory}/${item.file}`,
            item.url,
          ],
          { timeout: 100000 },
        );
        bytes = await readFile(`${directory}/${item.file}`);
      }
    }
    if (item.integrity)
      assert.equal(createHash('sha512').update(bytes).digest('base64'), item.integrity);
    if (item.blob)
      assert.equal(
        createHash('sha1')
          .update(Buffer.from(`blob ${bytes.length}\0`))
          .update(bytes)
          .digest('hex'),
        item.blob,
      );
    await writeFile(`${directory}/${item.file}`, bytes);
    if (item.commit) {
      const listing = execFileSync('tar', ['-tf', `${directory}/${item.file}`], {
        encoding: 'utf8',
        windowsHide: true,
      });
      assert.ok(listing.split('\n')[0].includes(item.commit));
    }
    manifest.push({
      ...item,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
    });
    console.log(`已核对 ${item.file} (${bytes.length})`);
  }
}
await Promise.all([worker(), worker(), worker()]);
const temporary = at('work/ass-vendor-extract');
await mkdir(temporary, { recursive: true });
execFileSync('tar', ['-xf', `${directory}/libass-wasm-4.1.0.tgz`, '-C', temporary], {
  windowsHide: true,
});
for (const file of [
  'subtitles-octopus.js',
  'subtitles-octopus-worker.js',
  'subtitles-octopus-worker.wasm',
  'COPYRIGHT',
])
  await copyFile(`${temporary}/package/dist/js/${file}`, `${directory}/${file}`);
await copyFile(`${temporary}/package/LICENSE`, `${directory}/LICENSE.txt`);
await writeFile(
  `${directory}/sources.json`,
  JSON.stringify(
    manifest.sort((a, b) => a.file.localeCompare(b.file)),
    null,
    2,
  ) + '\n',
);
