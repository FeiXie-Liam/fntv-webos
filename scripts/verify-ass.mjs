import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { at, hash } from './lib/project.mjs';
import { assFixture } from '../test/ass-fixture.mjs';
const require = createRequire(import.meta.url);
const { MatroskaReader } = require('../services/media/matroska.js');
const { MatroskaFonts } = require('../services/media/matroska-fonts.js');
await mkdir(at('work/ass-verification'), { recursive: true });
await writeFile(at('work/ass-verification/styled.ass'), assFixture);
const fontPath = at('third_party/libass-wasm/NotoSansCJKsc-Regular.otf');
const target = at('work/ass-verification/styled.mkv');
execFileSync(
  'ffmpeg',
  [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-copyts',
    '-f',
    'lavfi',
    '-i',
    'color=c=black:s=640x360:r=24:d=6',
    '-i',
    at('work/ass-verification/styled.ass'),
    '-map',
    '0:v',
    '-map',
    '1:s',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-c:s',
    'copy',
    '-attach',
    fontPath,
    '-metadata:s:t',
    'mimetype=application/vnd.ms-opentype',
    '-metadata:s:t',
    'filename=NotoSansCJKsc-Regular.otf',
    '-t',
    '6',
    target,
  ],
  { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
);
const bytes = await readFile(target);
const reader = new MatroskaReader(async (start, end) => bytes.subarray(start, end + 1));
const metadata = await reader.init(),
  index = metadata.tracks.findIndex((track) => track.codec === 'S_TEXT/ASS');
assert.ok(index >= 0);
const result = await reader.indexedSubtitles(index, 2);
assert.ok(result.assHeader.includes('Noto Sans CJK SC'));
assert.ok(result.cues.some((cue) => cue.assPacket.includes('\\pos(24,32)')));
assert.ok(result.cues.some((cue) => cue.assPacket.includes('\\move(100,280,540,280)')));
assert.ok(
  result.cues.every((cue) => Math.abs(cue.start - 1) < 0.01 && Math.abs(cue.end - 5) < 0.01),
);
const fonts = new MatroskaFonts(reader),
  list = await fonts.list();
assert.equal(list.length, 1);
assert.equal(hash(await fonts.read(0)), hash(await readFile(fontPath)));
console.log(
  JSON.stringify(
    {
      verified: 'FFmpeg ASS + OTF → Matroska，原始样式、定位/动画、时长及字体字节一致',
      events: result.cues.length,
      attachment: { name: list[0].name, bytes: list[0].size },
    },
    null,
    2,
  ),
);
