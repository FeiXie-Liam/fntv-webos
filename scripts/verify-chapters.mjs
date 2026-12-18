import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { at } from './lib/project.mjs';
const require = createRequire(import.meta.url);
const { readChapters } = require('../services/media/chapters.js');
await mkdir(at('work/chapter-verification'), { recursive: true });
const metadata = at('work/chapter-verification/chapters.ffmeta');
await writeFile(
  metadata,
  `;FFMETADATA1
[CHAPTER]
TIMEBASE=1/1000
START=0
END=1000
title=OP
[CHAPTER]
TIMEBASE=1/1000
START=1000
END=4000
title=中文正片
[CHAPTER]
TIMEBASE=1/1000
START=4000
END=6000
title=ED
`,
);
const summary = [];
for (const extension of ['mkv', 'mp4', 'qt.mp4', 'qt-fast.mp4']) {
  const filename = at('work/chapter-verification/chapters.' + extension);
  execFileSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=320x180:r=24:d=6',
      '-f',
      'ffmetadata',
      '-i',
      metadata,
      '-map',
      '0:v',
      '-map_metadata',
      '1',
      '-map_chapters',
      '1',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-t',
      '6',
      ...(extension.startsWith('qt')
        ? ['-movflags', extension === 'qt.mp4' ? 'disable_chpl' : 'disable_chpl+faststart']
        : []),
      filename,
    ],
    { windowsHide: true },
  );
  const bytes = await readFile(filename),
    ranges = [];
  if (extension.startsWith('qt')) {
    assert.equal(bytes.includes(Buffer.from('chpl')), false);
    assert.equal(bytes.includes(Buffer.from('chap')), true);
  }
  const result = await readChapters(async (start, end) => {
    ranges.push([start, end]);
    return { bytes: bytes.subarray(start, end + 1), total: bytes.length };
  });
  const reference = JSON.parse(
    execFileSync('ffprobe', ['-v', 'error', '-show_chapters', '-of', 'json', filename], {
      encoding: 'utf8',
      windowsHide: true,
    }),
  );
  assert.deepEqual(
    result.chapters.map((entry) => [entry.start, entry.title]),
    reference.chapters.map((entry) => [Number(entry.start_time), entry.tags.title]),
  );
  assert.equal(result.chapters.length, 3);
  summary.push({
    format: result.format,
    extension,
    chapters: result.chapters,
    bytesRead: ranges.reduce((sum, [start, end]) => sum + end - start + 1, 0),
    requests: ranges.length,
    fileBytes: bytes.length,
  });
}
await writeFile(at('work/chapter-verification/summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
