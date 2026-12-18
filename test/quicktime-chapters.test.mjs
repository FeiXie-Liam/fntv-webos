import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { box, fileRead } from './chapter-fixtures.mjs';
const { readChapters } = createRequire(import.meta.url)('../services/media/chapters.js');
function words(...values) {
  const b = Buffer.alloc(4 * values.length);
  values.forEach((v, i) => b.writeUInt32BE(v, i * 4));
  return b;
}
function movie({
  reference = 9,
  offset = 0,
  firstChunk = 1,
  run = 2,
  handler = 'text',
  size = 6,
  shift = true,
} = {}) {
  const ftyp = box('ftyp', Buffer.from('isom0000'));
  const cat = (...items) => Buffer.concat(items);
  const mdat = box(
    'mdat',
    Buffer.from([0, 4, 0xfe, 0xff, 0x4e, 0x2d, 0, 4, 0xff, 0xfe, 0x87, 0x65]),
  );
  const start = ftyp.length + 8 + offset;
  const source = box('trak', box('tref', box('chap', words(reference))));
  const sample = box('tx3g', words(0, 1));
  const table = box(
    'stbl',
    cat(
      box('stsd', cat(words(0, 1), sample)),
      box('stts', words(0, 1, run, 3000)),
      box('stsc', words(0, 1, firstChunk, 1, 1)),
      box('co64', words(0, 2, 0, start, 0, start + 6)),
      box('stsz', words(0, size, 2)),
    ),
  );
  const text = box(
    'trak',
    cat(
      box('tkhd', words(0, 0, 0, 9)),
      ...(shift
        ? [box('edts', box('elst', words(0, 2, 2000, 0xffffffff, 65536, 6000, 0, 65536)))]
        : []),
      box(
        'mdia',
        cat(
          box('mdhd', words(0, 0, 0, 1000)),
          box('hdlr', cat(words(0, 0), Buffer.from(handler))),
          box('minf', table),
        ),
      ),
    ),
  );
  return cat(ftyp, mdat, box('moov', cat(box('mvhd', words(0, 0, 0, 1000)), source, text)));
}
test('QuickTime 引用的 tx3g 支持大小端中文、固定样本长度、co64 和前导空编辑', async () => {
  const result = await readChapters(fileRead(movie()));
  assert.deepEqual(
    result.chapters.map((c) => [c.title, c.start, c.end]),
    [
      ['中', 2, 5],
      ['文', 5, 8],
    ],
  );
  const plain = await readChapters(fileRead(movie({ shift: false })));
  assert.equal(plain.chapters[0].start, 0);
});
test('普通字幕或非文本轨不能触发章节跳过', async () => {
  for (const options of [{ reference: 8 }, { handler: 'vide' }]) {
    const result = await readChapters(fileRead(movie(options)));
    assert.deepEqual(result.chapters, []);
  }
});
test('QuickTime 无效采样表或指向 mdat 外的章节一律拒绝', async () => {
  for (const options of [
    { offset: 1 },
    { firstChunk: 2 },
    { run: 1 },
    { run: 0xffffffff },
    { size: 1 },
    { size: 0x80000000 },
  ]) {
    await assert.rejects(readChapters(fileRead(movie(options))), /QuickTime/);
  }
});
