import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { at } from './lib/project.mjs';
import { display, clear } from '../test/pgs-fixtures.mjs';
const require = createRequire(import.meta.url);
const { MatroskaReader } = require('../services/media/matroska.js');

// Optional interoperability check with an independently implemented PGS decoder/muxer.
const directory = at('work/pgs-verification');
await mkdir(directory, { recursive: true });
const sup = join(directory, 'synthetic.sup'),
  mkv = join(directory, 'synthetic.mkv'),
  rgb = join(directory, 'ffmpeg.rgb');
await writeFile(sup, Buffer.concat([display(1), clear(3)]));
const run = (args) =>
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  });
run([
  '-copyts',
  '-f',
  'lavfi',
  '-i',
  'color=c=black:s=1920x1080:r=1:d=5',
  '-i',
  sup,
  '-map',
  '0:v',
  '-map',
  '1:s',
  '-c:v',
  'libx264',
  '-preset',
  'ultrafast',
  '-crf',
  '40',
  '-c:s',
  'copy',
  '-t',
  '5',
  mkv,
]);
const bytes = await readFile(mkv);
let readBytes = 0;
const reader = new MatroskaReader(async (start, end) => {
  const data = bytes.subarray(start, end + 1);
  readBytes += data.length;
  return data;
});
const metadata = await reader.init(),
  index = metadata.tracks.findIndex((t) => t.codec === 'S_HDMV/PGS');
assert.ok(index >= 0, 'FFmpeg 生成的 MKV 必须包含 PGS 轨道');
const result = await reader.indexedSubtitles(index, 2),
  image = result.bitmapFrames.find((f) => f.start <= 2 && f.end > 2)?.images[0];
assert.ok(image, '真实 Matroska 元数据及 Cluster 路径必须读出字幕');
assert.deepEqual([image.x, image.y, image.width, image.height], [100, 900, 4, 2]);
await writeFile(join(directory, 'decoded.png'), Buffer.from(image.png, 'base64'));
run([
  '-copyts',
  '-i',
  mkv,
  '-filter_complex',
  '[0:v][0:s]overlay',
  '-ss',
  '2',
  '-frames:v',
  '1',
  '-pix_fmt',
  'rgb24',
  '-f',
  'rawvideo',
  rgb,
]);
const pixels = await readFile(rgb),
  pixel = (x, y) => [...pixels.subarray((y * 1920 + x) * 3, (y * 1920 + x + 1) * 3)];
assert.equal(pixels.length, 1920 * 1080 * 3);
assert.ok(
  pixel(100, 900).every((n) => n > 240),
  '独立 FFmpeg 解码器应在相同坐标显示白色字幕',
);
assert.ok(
  pixel(99, 899).every((n) => n < 10),
  '字幕区域外应保持黑色视频',
);
console.log(
  JSON.stringify(
    {
      verified: 'FFmpeg SUP → Matroska → 本地 PGS 解码，与 FFmpeg 独立解码坐标一致',
      track: index,
      bitmap: [image.width, image.height],
      readBytes,
      fileBytes: bytes.length,
    },
    null,
    2,
  ),
);
