import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { inflateSync, crc32 } from 'node:zlib';
import {
  segment,
  composition,
  palette,
  pixels,
  object,
  display,
  clear,
  ebml,
  block,
} from './pgs-fixtures.mjs';
const require = createRequire(import.meta.url);
const {
  PgsDecoder,
  segments,
  decodeRle,
  renderPgs,
  pgsWindow,
  parseSup,
} = require('../services/media/pgs.js');
const { MatroskaReader } = require('../services/media/matroska.js');

function pngPixels(base64) {
  const bytes = Buffer.from(base64, 'base64'),
    compressed = [];
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  let width, height;
  for (let at = 8; at < bytes.length; ) {
    const length = bytes.readUInt32BE(at),
      type = bytes.toString('ascii', at + 4, at + 8);
    assert.equal(
      crc32(bytes.subarray(at + 4, at + 8 + length)),
      bytes.readUInt32BE(at + 8 + length),
    );
    if (type === 'IHDR') {
      width = bytes.readUInt32BE(at + 8);
      height = bytes.readUInt32BE(at + 12);
    }
    if (type === 'IDAT') compressed.push(bytes.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const scanlines = inflateSync(Buffer.concat(compressed)),
    rgba = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    assert.equal(scanlines[y * (width * 4 + 1)], 0);
    scanlines.copy(rgba, y * width * 4, y * (width * 4 + 1) + 1, (y + 1) * (width * 4 + 1));
  }
  return { width, height, rgba };
}

test('PGS/SUP 解码保留字幕位置、透明度与 PNG 校验，清屏与时间窗口正确', async () => {
  const frames = await parseSup(Buffer.concat([display(1), clear(3)]));
  assert.equal(frames.length, 2);
  const window = pgsWindow(frames, 2),
    image = window.bitmapFrames[0].images[0];
  assert.deepEqual([image.x, image.y, image.width, image.height], [100, 900, 4, 2]);
  assert.equal(window.bitmapFrames[0].start, 1);
  assert.equal(window.bitmapFrames[0].end, 3);
  assert.equal(window.bitmapFrames[1].images.length, 0);
  const decoded = pngPixels(image.png);
  assert.deepEqual(
    [...decoded.rgba.subarray(0, 12)],
    [255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 0],
  );
  assert.deepEqual([...decoded.rgba.subarray(16, 20)], [0, 0, 0, 128]);
  assert.ok(window.windowEnd > 3);
});

test('PGS 分片对象、更新调色板及裁切可解码；窗口按原画边界裁切', () => {
  const decoder = new PgsDecoder();
  decoder.feed(segment(0x16, composition({ crop: { x: 1, y: 0, width: 2, height: 2 } })));
  decoder.feed(segment(0x14, palette));
  decoder.feed(segment(0x15, object(pixels.subarray(0, 5), { flags: 128, size: pixels.length })));
  decoder.feed(segment(0x15, object(pixels.subarray(5), { flags: 64 })));
  const frame = decoder.feed(segment(0x80, Buffer.alloc(0)), 2)[0];
  let image = renderPgs(frame).images[0];
  assert.deepEqual([image.width, image.height], [2, 2]);
  assert.deepEqual([...pngPixels(image.png).rgba.subarray(0, 8)], [255, 255, 255, 255, 0, 0, 0, 0]);
  decoder.feed(segment(0x14, Buffer.from([0, 1, 1, 16, 128, 128, 255])));
  image = renderPgs(decoder.feed(segment(0x80, Buffer.alloc(0)), 3)[0]).images[0];
  assert.deepEqual([...pngPixels(image.png).rgba.subarray(0, 4)], [0, 0, 0, 255]);
  // A palette update must not mutate snapshots that are still active before its timestamp.
  assert.deepEqual(
    [...pngPixels(renderPgs(frame).images[0].png).rgba.subarray(0, 4)],
    [255, 255, 255, 255],
  );
});

test('PGS RLE 长游程、透明游程与超行/截断/像素上限检查', () => {
  const color = [Buffer.from([0, 0, 0, 0]), Buffer.from([255, 255, 255, 255])];
  assert.equal(
    decodeRle({ width: 300, height: 1, data: Buffer.from([0, 0xc1, 44, 1, 0, 0]) }, color).length,
    1200,
  );
  for (const data of [[0], [0, 0x40], [0, 0x81], [0, 0x85, 1], [1], [0, 0x80, 1]])
    assert.throws(() => decodeRle({ width: 4, height: 2, data: Buffer.from(data) }, color), /PGS/);
  assert.throws(() => decodeRle({ width: 8192, height: 8192, data: pixels }, color), /limit/);
  assert.throws(
    () => decodeRle({ width: 1, height: 1, data: Buffer.from([3, 0, 0]) }, color),
    /palette entry missing/,
  );
  assert.throws(() => segments(Buffer.from([0x16, 0, 10, 1])), /Truncated/);
  const decoder = new PgsDecoder();
  assert.throws(() => decoder.feed(segment(0x15, object(pixels, { flags: 64 }))), /matching start/);
});

test('SUP 读取拒绝损坏文件、支持取消且不重新编码或读取视频', async () => {
  await assert.rejects(parseSup(Buffer.from('not a SUP file')), /Invalid/);
  await assert.rejects(parseSup(display(1).subarray(0, 15)), /Truncated/);
  await assert.rejects(
    parseSup(display(1), () => true),
    /cancelled/,
  );
});

test('PGS 在仅视频索引的 MKV 中跳过大视频块，读取量有界，字幕窗口可复用与取消', async () => {
  const show = Buffer.concat([
    segment(0x16, composition()),
    segment(0x14, palette),
    segment(0x15, object()),
    segment(0x80, Buffer.alloc(0)),
  ]);
  const hide = Buffer.concat([
    segment(0x16, composition({ state: 0, clear: true })),
    segment(0x80, Buffer.alloc(0)),
  ]);
  const content = [ebml('e7', Buffer.from([0])), block(show, 1000)];
  for (let i = 0; i < 4; i++) content.push(block(Buffer.alloc(1500000), 0, 1));
  content.push(block(hide, 3000));
  const bytes = ebml('1f43b675', Buffer.concat(content));
  let readBytes = 0;
  const reader = new MatroskaReader(async (start, end) => {
    const data = bytes.subarray(start, end + 1);
    readBytes += data.length;
    return data;
  });
  reader.meta = {
    scale: 1000000,
    segmentEnd: bytes.length,
    points: [{ time: 0, offset: 0, track: 1 }],
    tracks: [
      { type: 1, number: 1 },
      { type: 17, number: 2, codec: 'S_HDMV/PGS', compression: null },
    ],
  };
  const result = await reader.indexedSubtitles(1, 2);
  assert.equal(result.bitmapFrames[0].images[0].x, 100);
  assert.equal(result.bitmapFrames[0].end, 3);
  assert.ok(readBytes < 512 * 1024, '不应读取几 MB 的视频负载');
  const before = readBytes;
  assert.equal(await reader.indexedSubtitles(1, 2.5), result);
  assert.equal(readBytes, before);
  await assert.rejects(
    reader.indexedSubtitles(1, 30, () => true),
    /cancelled/,
  );
});

test('PGS 专用 CueRelativePosition 定位并恢复 acquisition 显示集', async () => {
  const show = Buffer.concat([
    segment(0x16, composition()),
    segment(0x14, palette),
    segment(0x15, object()),
    segment(0x80, Buffer.alloc(0)),
  ]);
  const showBlock = block(show, 1000),
    hideBlock = block(
      Buffer.concat([
        segment(0x16, composition({ state: 0, clear: true })),
        segment(0x80, Buffer.alloc(0)),
      ]),
      3000,
    );
  const timecode = ebml('e7', Buffer.from([0])),
    bytes = ebml('1f43b675', Buffer.concat([timecode, showBlock, hideBlock]));
  const reader = new MatroskaReader(async (start, end) => bytes.subarray(start, end + 1));
  reader.meta = {
    scale: 1000000,
    segmentEnd: bytes.length,
    tracks: [{ type: 17, number: 2, codec: 'S_HDMV/PGS' }],
    points: [
      { time: 1, offset: 0, track: 2, relative: timecode.length },
      { time: 3, offset: 0, track: 2, relative: timecode.length + showBlock.length },
    ],
  };
  const result = await reader.indexedSubtitles(0, 2);
  assert.equal(result.bitmapFrames[0].end, 3);
  assert.equal(result.bitmapFrames[1].images.length, 0);
});

test('仅视频索引的恶意稀疏容器也受总 Range 读取预算限制', async () => {
  const header = (id, size) => {
    let count = 1;
    while (size >= 2 ** (count * 7) - 1) count++;
    let value = size + 2 ** (count * 7);
    const encoded = Buffer.alloc(count);
    for (let i = count - 1; i >= 0; i--) {
      encoded[i] = value % 256;
      value = Math.floor(value / 256);
    }
    return Buffer.concat([Buffer.from(id, 'hex'), encoded]);
  };
  const videoSize = 1024 * 1024,
    videoHeader = header('a3', videoSize),
    timecode = ebml('e7', Buffer.from([0]));
  const clusterHeader = header(
    '1f43b675',
    1000 * (videoSize + videoHeader.length) + timecode.length,
  );
  const prefix = Buffer.concat([clusterHeader, timecode]);
  const startOfVideo = prefix.length;
  const reader = new MatroskaReader(async (start, end) => {
    const out = Buffer.alloc(end - start + 1);
    if (start < prefix.length) prefix.copy(out, 0, start);
    const first = Math.max(
      0,
      Math.floor((start - startOfVideo) / (videoSize + videoHeader.length)),
    );
    for (let i = first; i <= first + 1; i++) {
      const offset = startOfVideo + i * (videoSize + videoHeader.length);
      if (offset >= start && offset < end + 1) videoHeader.copy(out, offset - start);
    }
    return out;
  });
  reader.meta = {
    scale: 1000000,
    segmentEnd: prefix.length + 1000 * (videoSize + videoHeader.length),
    tracks: [{ type: 17, number: 2, codec: 'S_HDMV/PGS' }],
    points: [{ time: 0, offset: 0, track: 1 }],
  };
  await assert.rejects(reader.indexedSubtitles(0, 2), /range reads exceed limit/);
});
