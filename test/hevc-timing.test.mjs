import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { at } from '../scripts/lib/project.mjs';

const retime = new Function(
  readFileSync(at('apps/tv/hevc-timing.js'), 'utf8') + ';return retimeHevcDecoderConfig;',
)();
const retimePacket = new Function(
  readFileSync(at('apps/tv/hevc-timing.js'), 'utf8') + ';return retimeHevcPacketData;',
)();
const { fixtures } = JSON.parse(readFileSync(at('test/fixtures/hevc-timing.json'), 'utf8'));
function nals(bytes) {
  const out = [];
  let offset = 23;
  for (let i = 0; i < bytes[22]; i++) {
    const type = bytes[offset++] & 63,
      count = bytes[offset++] * 256 + bytes[offset++];
    for (let j = 0; j < count; j++) {
      const length = bytes[offset++] * 256 + bytes[offset++];
      out.push({ type, hex: Buffer.from(bytes.slice(offset, offset + length)).toString('hex') });
      offset += length;
    }
  }
  assert.equal(offset, bytes.length);
  return out;
}
test('HEVC VPS / SPS 现有帧率声明与 FFmpeg 独立生成的十二组结果一致，HDR / SEI / PPS 保真', () => {
  for (const fixture of fixtures) {
    const bytes = new Uint8Array(Buffer.from(fixture.description, 'hex')),
      config = {
        codec: fixture.codec,
        description: bytes,
        colorSpace: { primaries: 'bt2020', transfer: 'pq' },
      },
      original = nals(bytes);
    assert.equal(retime(config, 1), config);
    for (const reference of fixture.references) {
      const result = retime(config, reference.rate),
        changed = nals(result.description);
      assert.equal(result.colorSpace, config.colorSpace);
      assert.equal(result.codec, config.codec);
      assert.deepEqual(result.description.slice(0, 23), bytes.slice(0, 23));
      assert.equal(changed.length, original.length);
      changed.forEach((nal, i) => {
        assert.equal(nal.type, original[i].type);
        if (nal.type === 33 || (nal.type === 32 && fixture.hasVpsTiming))
          assert.equal(
            nal.hex,
            reference.nals.find((n) => n.type === nal.type).hex,
            fixture.name + ' at ' + reference.rate,
          );
        else assert.equal(nal.hex, original[i].hex, '其他参数、SEI 与缺失 VPS timing 均保持原样');
      });
      assert.equal(Buffer.from(bytes).toString('hex'), fixture.description, '不修改共享原始配置');
    }
  }
});
test('HEVC 截断、无效头、数组长度及不支持倍速被拒绝，不提交部分改写', () => {
  const description = new Uint8Array(Buffer.from(fixtures[0].description, 'hex')),
    config = { codec: fixtures[0].codec, description };
  for (let length = 0; length < description.length; length += 17)
    assert.throws(() => retime({ ...config, description: description.slice(0, length) }, 1.5));
  for (const rate of [NaN, Infinity, 0, 3, 1.1]) assert.throws(() => retime(config, rate));
  const invalid = description.slice();
  invalid[0] = 2;
  assert.throws(() => retime({ ...config, description: invalid }, 1.5));
  assert.equal(Buffer.from(description).toString('hex'), fixtures[0].description);
  const avc = { codec: 'avc1.640028', description };
  assert.equal(retime(avc, 1.5), avc);
});

function packet(nalUnits) {
  return new Uint8Array(
    Buffer.concat(
      nalUnits.map((nal) => {
        const bytes = Buffer.from(nal.hex, 'hex'),
          prefix = Buffer.alloc(4);
        prefix.writeUInt32BE(bytes.length);
        return Buffer.concat([prefix, bytes]);
      }),
    ),
  );
}
function packetNals(data) {
  const out = [];
  let offset = 0;
  while (offset < data.length) {
    const length = new DataView(data.buffer, data.byteOffset + offset, 4).getUint32(0);
    offset += 4;
    const bytes = data.slice(offset, offset + length);
    out.push({ type: (bytes[0] >> 1) & 63, hex: Buffer.from(bytes).toString('hex') });
    offset += length;
  }
  assert.equal(offset, data.length);
  return out;
}
test('HEV1 / Matroska 包内重复 VPS / SPS 同步变速，图像、HDR SEI 与原始缓存包不变', () => {
  const fixture = fixtures[1],
    description = new Uint8Array(Buffer.from(fixture.description, 'hex')),
    config = { codec: fixture.codec.replace('hvc1', 'hev1'), description },
    sourceNals = [
      { type: 35, hex: '460150' },
      ...nals(description),
      { type: 19, hex: '2601112233440000030155' },
    ],
    data = packet(sourceNals),
    before = Buffer.from(data).toString('hex');
  assert.equal(retimePacket(data, config, 1), data);
  for (const reference of fixture.references) {
    const result = retimePacket(data, config, reference.rate),
      after = packetNals(result);
    assert.notEqual(result, data);
    after.forEach((nal, i) => {
      assert.equal(nal.type, sourceNals[i].type);
      assert.equal(
        nal.hex,
        [32, 33].includes(nal.type)
          ? reference.nals.find((n) => n.type === nal.type).hex
          : sourceNals[i].hex,
      );
    });
    assert.equal(Buffer.from(data).toString('hex'), before);
  }
});
test('无参数集的普通 HEVC 视频包复用原字节，损坏长度被拒绝', () => {
  const config = {
      codec: fixtures[0].codec,
      description: new Uint8Array(Buffer.from(fixtures[0].description, 'hex')),
    },
    data = packet([
      { type: 1, hex: '020111223344' },
      { type: 39, hex: '4e0101020304' },
    ]);
  assert.equal(retimePacket(data, config, 1.5), data);
  const bad = data.slice();
  bad[0] = 0x7f;
  assert.throws(() => retimePacket(bad, config, 1.5));
  assert.throws(() => retimePacket(data.slice(0, 3), config, 1.5));
});
