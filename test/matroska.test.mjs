import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { MatroskaReader, vint, elements } = require('../services/media/matroska.js');

test('EBML 可变整数与截断边界', () => {
  assert.deepEqual(vint(Buffer.from([0x40, 0x80]), 0, false), { value: 128, length: 2 });
  assert.equal(vint(Buffer.from([0x40]), 0, false), null);
  assert.equal(vint(Buffer.from([0]), 0, false), null);
  const e = elements(Buffer.from([0xa3, 0x83, 1, 2, 3]));
  assert.equal(e[0].data, 2);
  assert.equal(e[0].end, 5);
});

test('字幕读取限制无索引与超大读取，避免不受限扫描', async () => {
  const reader = new MatroskaReader(async () => Buffer.alloc(0));
  await assert.rejects(reader.range(-1, 2), /Invalid/);
  await assert.rejects(reader.range(0, 17 * 1024 * 1024), /Invalid/);
  reader.meta = { tracks: [{ type: 17, number: 1, codec: 'S_TEXT/UTF8' }], points: [] };
  await assert.rejects(reader.indexedSubtitles(0, 1), /no seek index/);
  await assert.rejects(reader.indexedSubtitles(1, 1), /Unsupported/);
});
