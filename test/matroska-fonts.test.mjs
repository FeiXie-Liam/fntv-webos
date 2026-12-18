import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { ebml } from './pgs-fixtures.mjs';
import { assFixture } from './ass-fixture.mjs';
const require = createRequire(import.meta.url);
const { MatroskaReader } = require('../services/media/matroska.js');
const { MatroskaFonts } = require('../services/media/matroska-fonts.js');

function fixture() {
  const font = Buffer.concat([Buffer.from('OTTO'), Buffer.alloc(60)]);
  const attached = (name, data) =>
    ebml('61a7', Buffer.concat([ebml('466e', Buffer.from(name)), ebml('465c', data)]));
  const attachments = ebml(
    '1941a469',
    Buffer.concat([
      attached('字幕字体.otf', font),
      attached('invalid.ttf', Buffer.from('not a font')),
      attached('cover.jpg', Buffer.alloc(600000)),
    ]),
  );
  const tracks = ebml(
    '1654ae6b',
    ebml(
      'ae',
      Buffer.concat([
        ebml('d7', Buffer.from([1])),
        ebml('83', Buffer.from([17])),
        ebml('86', Buffer.from('S_TEXT/ASS')),
        ebml('63a2', Buffer.from(assFixture.split('[Events]')[0])),
      ]),
    ),
  );
  const bytes = ebml('18538067', Buffer.concat([tracks, attachments]));
  let readBytes = 0;
  const reader = new MatroskaReader(async (start, end) => {
    const result = bytes.subarray(start, end + 1);
    readBytes += result.length;
    return result;
  });
  return {
    reader,
    bytes,
    font,
    get readBytes() {
      return readBytes;
    },
  };
}
test('ASS CodecPrivate 保留原始样式头，字体目录跳过非字体和大附件负载', async () => {
  const h = fixture(),
    metadata = await h.reader.init();
  assert.ok(metadata.tracks[0].subtitleHeader.includes('Noto Sans CJK SC'));
  const fonts = new MatroskaFonts(h.reader),
    list = await fonts.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].name, '字幕字体.otf');
  assert.deepEqual(await fonts.read(0), h.font);
  assert.ok(h.readBytes < 450000, '不应下载 600 KiB 封面附件');
  await assert.rejects(fonts.read(1), /not found/);
  await assert.rejects(
    fonts.read(0, () => true),
    /cancelled/,
  );
});
