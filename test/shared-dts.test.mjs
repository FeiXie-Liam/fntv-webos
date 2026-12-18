import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as turn } from 'node:timers/promises';
import { at } from '../scripts/lib/project.mjs';

function setup(count = 60, codec = 'dts', tag = codec) {
  const jobs = [],
    packets = Array.from({ length: count }, (_, i) => ({
      timestamp: 100 + i * (codec === 'dts' ? 0.01 : 0.032),
      data: Uint8Array.of(i),
    }));
  let closed = false,
    returned = false;
  const track = {
    getCodec: async () => tag,
    getDecoderConfig: async () => ({ sampleRate: 48000 }),
  };
  const p = {
    v: { media_guid: 'film' },
    audioStats: {},
    audioGuid: 'a',
    streams: { audio_streams: [{ guid: 'a', media_guid: 'film', codec_name: codec }] },
    sharedDemux: {
      owner: { budget: { batchDepth: () => 3 } },
      input: { getAudioTracks: async () => [track] },
    },
  };
  const B = {
    EncodedPacketSink: class {
      constructor(value) {
        assert.equal(value, track);
      }
      async getPacket(time) {
        assert.equal(time, 100);
        return packets[0];
      }
      async getFirstPacket() {
        return packets[0];
      }
      async *packets(first) {
        assert.equal(first, packets[0]);
        try {
          yield* packets;
        } finally {
          returned = true;
        }
      }
    },
    AudioSample: class {
      constructor(data) {
        Object.assign(this, data);
      }
    },
  };
  class Decoder {
    async init(name) {
      assert.equal(name, codec);
    }
    decode(group, flush) {
      return new Promise((resolve, reject) =>
        jobs.push({
          group,
          flush,
          resolve: () => resolve(group.map(({ timestamp, data }) => ({ timestamp, data }))),
          reject,
        }),
      );
    }
    close() {
      closed = true;
      for (const job of jobs) job.reject(Error('cancelled'));
    }
  }
  const open = new Function(
    'Mediabunny',
    'LocalAudioDecoderClient',
    readFileSync(at('apps/tv/indexed-audio.js'), 'utf8') + '\nreturn openLocalAudioSamples',
  )(B, Decoder);
  return {
    open: () => open(p, 100.15),
    jobs,
    packets,
    get closed() {
      return closed;
    },
    get returned() {
      return returned;
    },
  };
}
test('共享容器识别编码别名，按音频包时间戳预取且可取消', async () => {
  for (const [codec, tag] of [
    ['truehd', 'truehd'],
    ['mlp', 'mlp'],
    ['eac3', 'ec-3'],
    ['ac3', 'ac-3'],
  ]) {
    const h = setup(60, codec, tag),
      source = await h.open();
    assert.equal(source.reader, 'shared-' + codec);
    const pending = source.iterator.next();
    await turn();
    assert.equal(h.jobs.length, 3);
    assert.equal(h.jobs[0].group.length, 5);
    h.jobs[0].resolve();
    assert.equal((await pending).value.timestamp, 100);
    source.input.dispose();
    await turn();
    assert.ok(h.closed && h.returned);
  }
});
test('共享 DTS 管线有界并行解码，按原始顺序提交，末批只刷新一次', async () => {
  const h = setup(),
    source = await h.open();
  const pending = source.iterator.next();
  await turn();
  assert.equal(h.jobs.length, 3);
  assert.equal(h.jobs[0].group.length, 13);
  assert.notEqual(h.jobs[0].group[0].data, h.packets[0].data.buffer);
  h.jobs[2].resolve();
  h.jobs[1].resolve();
  h.jobs[0].resolve();
  const results = [(await pending).value];
  await turn();
  const interval = setInterval(() => {
    for (const job of h.jobs) job.resolve();
  }, 5);
  try {
    for await (const frame of source.iterator) results.push(frame);
  } finally {
    clearInterval(interval);
  }
  assert.deepEqual(
    results.map((f) => f.timestamp),
    h.packets.map((f) => f.timestamp),
  );
  assert.equal(h.jobs.filter((j) => j.flush).length, 1);
  assert.equal(h.jobs.at(-1).flush, true);
  assert.ok(h.returned && h.closed);
});
test('共享 DTS 挂起期间换片立即取消所有批次，不送出迟到声音', async () => {
  const h = setup(),
    source = await h.open();
  const pending = source.iterator.next();
  await turn();
  source.input.dispose();
  assert.equal((await pending).done, true);
  await turn();
  assert.ok(h.returned && h.closed);
});
test('共享 DTS 后续批次失败有序传播并停止读取', async () => {
  const h = setup(),
    source = await h.open();
  const pending = source.iterator.next();
  await turn();
  h.jobs[1].reject(Error('synthetic error'));
  await turn();
  h.jobs[0].resolve();
  assert.equal((await pending).value.timestamp, 100);
  await assert.rejects(async () => {
    for await (const frame of source.iterator) assert.ok(frame.timestamp < 100.13);
  }, /synthetic error/);
  assert.ok(h.returned && h.closed);
});
