import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { MatroskaAudioReader, encodeAudioChunk } = require('../services/media/matroska-audio.js');

test('Matroska 音频恢复固定、Xiph 和 EBML 分帧，拒绝畸形数据', () => {
  const reader = new MatroskaAudioReader({});
  const track = {
    number: 2,
    codec: 'A_DTS',
    sampleRate: 48000,
    defaultDuration: 0.01,
    codecDelay: 0,
  };
  for (const [lace, header, payload, sizes] of [
    [0, [], Buffer.alloc(20, 7), [20]],
    [2, [2], Buffer.alloc(12, 8), [4, 4, 4]],
    [1, [2, 255, 5, 2], Buffer.alloc(562, 9), [260, 2, 300]],
    [3, [3, 0x8a, 0xc1, 0xbc], Buffer.alloc(45, 10), [10, 12, 9, 14]],
  ]) {
    const bytes = Buffer.concat([Buffer.from([0x82, 0, 10, lace << 1, ...header]), payload]);
    const packets = reader.packets(bytes, null, track, 1000, 1000000, 0);
    assert.deepEqual(
      packets.map((p) => p.data.length),
      sizes,
    );
    assert.deepEqual(Buffer.concat(packets.map((p) => p.data)), payload);
    packets.forEach((p, i) => assert.ok(Math.abs(p.timestamp - (1.01 + i * 0.01)) < 1e-12));
  }
  assert.throws(() =>
    reader.packets(Buffer.from([0x82, 0, 0, 4, 2, 1, 2]), null, track, 0, 1000000, 0),
  );
});

function ebml(id, data) {
  let length = 1;
  while (data.length >= 2 ** (length * 7) - 1) length++;
  let size = data.length + 2 ** (length * 7);
  const header = Buffer.alloc(length);
  for (let i = length - 1; i >= 0; i--) {
    header[i] = size % 256;
    size = Math.floor(size / 256);
  }
  return Buffer.concat([Buffer.from(id, 'hex'), header, data]);
}

test('合成大视频块被跳过，音频按游标连续读取且可取消', async () => {
  const blocks = [ebml('e7', Buffer.from([0]))];
  for (let i = 0; i < 12; i++) {
    const video = Buffer.alloc(500000);
    video[0] = 0x81;
    blocks.push(ebml('a3', video));
    const audio = Buffer.from([0x82, 0, 0, 0, i + 1, 7, 8, 9]);
    audio.writeInt16BE(i * 100, 1);
    blocks.push(ebml('a3', audio));
  }
  const bytes = ebml('1f43b675', Buffer.concat(blocks));
  let reads = 0;
  const meta = {
    scale: 1000000,
    segmentEnd: bytes.length,
    points: [{ time: 0, offset: 0 }],
    tracks: [
      { type: 1 },
      {
        type: 2,
        number: 2,
        codec: 'A_DTS',
        sampleRate: 48000,
        defaultDuration: 0.1,
        codecDelay: 0,
        compression: null,
      },
    ],
  };
  const reader = new MatroskaAudioReader({
    init: async () => meta,
    range: async (start, length) => {
      reads++;
      return bytes.subarray(start, start + length);
    },
  });
  const first = await reader.chunk(1, 0, 0.5, null);
  assert.deepEqual(
    first.packets.map((p) => p.data[0]),
    [1, 2, 3, 4, 5],
  );
  const second = await reader.chunk(1, 0.5, 0.5, first.cursor);
  assert.deepEqual(
    second.packets.map((p) => p.data[0]),
    [6, 7, 8, 9, 10],
  );
  assert.ok(reads < 20, `不应逐字节请求或读取大视频块：${reads}`);
  await assert.rejects(reader.chunk(1, 0, 1, { offset: -1 }), /cursor/);
  const before = reads;
  await assert.rejects(
    reader.read(0, 10, () => true),
    /cancelled/,
  );
  assert.equal(reads, before);
  const envelope = encodeAudioChunk(first),
    length = envelope.readUInt32LE(0);
  const header = JSON.parse(envelope.subarray(4, length + 4));
  assert.equal(header.packets.length, 5);
  assert.deepEqual(envelope.subarray(length + 4), Buffer.concat(first.packets.map((p) => p.data)));
});
