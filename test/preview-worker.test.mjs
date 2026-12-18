import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { at } from '../scripts/lib/project.mjs';
function worker(options = {}) {
  const responses = [],
    stats = {
      inputs: 0,
      sources: 0,
      decoded: 0,
      framesClosed: 0,
      decodersClosed: 0,
      disposals: 0,
      transforms: [],
    };
  const self = { postMessage: (message) => responses.push(message) };
  const track = {
    getDecoderConfig: async () => ({
      codec: 'avc1.640028',
      codedWidth: options.width || 640,
      codedHeight: 360,
    }),
    getSquarePixelWidth: async () => 640,
    getSquarePixelHeight: async () => 360,
    getRotation: async () => options.rotation || 0,
    getFlip: async () => !!options.flip,
  };
  class Decoder {
    static async isConfigSupported(config) {
      stats.config = config;
      return { supported: !options.unsupported };
    }
    constructor(callbacks) {
      this.callbacks = callbacks;
      this.state = 'unconfigured';
    }
    configure() {
      this.state = 'configured';
    }
    decode() {
      stats.decoded++;
      for (let i = 0; i < 2; i++)
        this.callbacks.output({
          timestamp: 6e6,
          close() {
            stats.framesClosed++;
          },
        });
    }
    async flush() {
      if (options.flushError) throw Error('decode failed');
    }
    close() {
      stats.decodersClosed++;
      this.state = 'closed';
    }
  }
  const sandbox = {
    self,
    URL,
    importScripts() {},
    VideoDecoder: options.noDecoder ? undefined : Decoder,
    OffscreenCanvas: class {
      getContext() {
        return {
          fillRect() {},
          translate() {},
          scale: (...values) => stats.transforms.push(['scale', ...values]),
          rotate: (value) => stats.transforms.push(['rotate', value]),
          drawImage() {},
          getImageData: () => ({ data: new Uint8ClampedArray(320 * 180 * 4) }),
        };
      }
    },
    PreviewRangeSource: class {
      constructor() {
        stats.sources++;
      }
      dispose() {
        stats.disposals++;
      }
    },
    Mediabunny: {
      Input: class {
        constructor() {
          stats.inputs++;
        }
        async getPrimaryVideoTrack() {
          return track;
        }
        dispose() {
          stats.disposals++;
        }
      },
      CustomSource: class {},
      EncodedPacketSink: class {
        async getKeyPacket(time, config) {
          assert.equal(config.verifyKeyPackets, true);
          return {
            type: options.delta ? 'delta' : 'key',
            timestamp: 6,
            data: new Uint8Array(options.large ? 4 * 1024 * 1024 + 1 : 1),
            toEncodedVideoChunk: () => ({}),
          };
        }
      },
    },
  };
  runInNewContext(readFileSync(at('apps/tv/preview-worker.js'), 'utf8'), sandbox);
  return {
    self,
    stats,
    responses,
    run: (url = 'http://127.0.0.1:1/v/api/v1/media/range/movie?key=synthetic') =>
      self.onmessage({ data: { id: 1, time: 7, url } }),
  };
}
test('不支持的 Worker 解码能力或外部地址在读取媒体前回退', async () => {
  const absent = worker({ noDecoder: true });
  await absent.run();
  assert.match(absent.responses[0].error, /不提供/);
  assert.equal(absent.stats.sources, 0);
  for (const address of [
    'https://external.example.test/video',
    'http://127.0.0.1:1/private?key=x',
  ]) {
    const h = worker();
    await h.run(address);
    assert.match(h.responses[0].error, /地址/);
    assert.equal(h.stats.sources, 0);
  }
  const unsupported = worker({ unsupported: true });
  await unsupported.run();
  assert.match(unsupported.responses[0].error, /不支持/);
  assert.equal(unsupported.stats.decoded, 0);
  assert.ok(unsupported.stats.disposals > 0);
});
test('单关键帧预览使用解码帧时间、软件优先提示并释放全部帧和解码器', async () => {
  const h = worker({ rotation: 90, flip: true });
  await h.run();
  assert.equal(h.stats.decoded, 1);
  assert.equal(h.stats.framesClosed, 2);
  assert.equal(h.stats.decodersClosed, 1);
  assert.equal(h.stats.config.hardwareAcceleration, 'prefer-software');
  assert.equal(h.responses[0].time, 6);
  assert.equal(h.responses[0].rgba.byteLength, 320 * 180 * 4);
  assert.ok(h.stats.transforms.some(([name, value]) => name === 'rotate' && value === Math.PI / 2));
});
test('解码失败释放已输出的帧，超大或非关键帧不能进入解码器', async () => {
  const failed = worker({ flushError: true });
  await failed.run();
  assert.match(failed.responses[0].error, /decode failed/);
  assert.equal(failed.stats.framesClosed, 2);
  assert.equal(failed.stats.decodersClosed, 1);
  for (const options of [{ large: true }, { delta: true }, { width: 32768 }]) {
    const h = worker(options);
    await h.run();
    assert.ok(h.responses[0].error);
    assert.equal(h.stats.decoded, 0);
  }
});
