import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createContext, Script } from 'node:vm';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { at } from '../scripts/lib/project.mjs';

function harness({ delayed = false } = {}) {
  const inputs = [],
    pending = [];
  let opens = 0;
  const p = {},
    nativeVideo = { currentTime: 100, paused: true, seeking: false, readyState: 0, muted: true };
  class Context {
    constructor() {
      this.currentTime = 1;
      this.state = 'running';
      this.destination = {};
    }
    resume() {
      return Promise.resolve();
    }
    close() {
      this.state = 'closed';
      return Promise.resolve();
    }
    createBuffer(channels, frames, rate) {
      const data = Array.from({ length: channels }, () => new Float32Array(frames));
      return { getChannelData: (ch) => data[ch], duration: frames / rate };
    }
    createBufferSource() {
      return { playbackRate: {}, connect() {}, disconnect() {}, start() {}, stop() {} };
    }
  }
  const context = createContext({
    AudioContext: Context,
    performance,
    setInterval,
    clearInterval,
    setTimeout,
    Float32Array,
    playbackRate: 1,
    nativeVideo,
    state: { play: p },
    log() {},
    notify() {},
    openLocalAudioSamples: async (play, start, register) => {
      opens++;
      const input = {
        disposed: false,
        dispose() {
          this.disposed = true;
        },
      };
      inputs.push(input);
      register(input);
      if (delayed) await new Promise((resolve) => pending.push(resolve));
      return {
        input,
        reader: 'synthetic',
        iterator: (async function* () {
          for (let i = 0; i < 3; i++) {
            yield {
              timestamp: start + i * 0.2 - 0.05,
              numberOfFrames: 9600,
              copyTo(pcm) {
                pcm.fill(0.1);
              },
              close() {},
            };
          }
        })(),
      };
    },
  });
  const evaluate = (source) => new Script(source).runInContext(context);
  evaluate(readFileSync(at('apps/tv/native-audio-engine.js'), 'utf8'));
  const bridge = evaluate('new NativeAudioBridge(state.play, 100)');
  return {
    bridge,
    p,
    nativeVideo,
    inputs,
    pending,
    get opens() {
      return opens;
    },
  };
}

test('视频未就绪时已准备 PCM；播放、暂停、缓冲和初始 seeking 不重新打开音频', async () => {
  const h = harness();
  try {
    await nextTurn();
    assert.equal(h.opens, 1);
    assert.equal(h.bridge.queue.length, 3);
    assert.equal(h.bridge.sources.size, 0, '预读时不得提前发声');
    assert.notEqual(h.p.audioStats.preparedMs, null);
    h.bridge.seek(100);
    assert.equal(h.opens, 1, '原生首次 seeking 不取消同位置预读');
    Object.assign(h.nativeVideo, { paused: false, readyState: 4 });
    h.bridge.resume();
    assert.ok(h.bridge.sources.size > 0);
    assert.equal(h.opens, 1);
    h.bridge.suspend();
    assert.equal(h.bridge.sources.size, 0);
    assert.equal(h.inputs[0].disposed, false);
    h.bridge.resume();
    assert.ok(h.bridge.sources.size > 0);
    assert.equal(h.opens, 1);
  } finally {
    h.bridge.dispose();
  }
});

test('跳转立即预读目标位置，过期请求返回后不能输出旧位置音频', async () => {
  const h = harness({ delayed: true });
  try {
    h.nativeVideo.currentTime = 200;
    h.bridge.seek(200);
    assert.equal(h.opens, 2);
    assert.equal(h.inputs[0].disposed, true);
    h.pending[0]();
    await nextTurn();
    assert.equal(h.bridge.queue.length, 0);
    h.pending[1]();
    await nextTurn();
    assert.equal(h.bridge.queue[0].timestamp, 199.95);
    Object.assign(h.nativeVideo, { paused: false, readyState: 4 });
    h.bridge.resume();
    assert.ok(h.bridge.sources.size > 0);
    h.bridge.dispose();
    assert.equal(h.inputs[1].disposed, true);
    assert.equal(h.bridge.sources.size, 0);
  } finally {
    h.bridge.dispose();
  }
});
