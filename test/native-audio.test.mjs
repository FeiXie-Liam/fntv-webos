import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createContext, Script } from 'node:vm';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { at } from '../scripts/lib/project.mjs';

function harness({ delayed = false, sampleRate = 48000 } = {}) {
  const inputs = [],
    pending = [];
  let opens = 0;
  let wallTime = 0;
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
      return { getChannelData: (ch) => data[ch], duration: frames / rate, sampleRate: rate };
    }
    createBufferSource() {
      return { playbackRate: {}, connect() {}, disconnect() {}, start() {}, stop() {} };
    }
  }
  const context = createContext({
    AudioContext: Context,
    performance: { now: () => wallTime },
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
              numberOfFrames: Math.round(sampleRate * 0.2),
              sampleRate,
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
  evaluate(readFileSync(at('apps/tv/playback-policy.js'), 'utf8'));
  evaluate(readFileSync(at('apps/tv/native-audio-engine.js'), 'utf8'));
  const bridge = evaluate('new NativeAudioBridge(state.play, 100)');
  return {
    bridge,
    p,
    nativeVideo,
    inputs,
    pending,
    evaluate,
    advanceWall(ms) {
      wallTime += ms;
    },
    get opens() {
      return opens;
    },
  };
}

test('高码率倍速音频预解码跟随当前视频读取进度且限制在五秒', async () => {
  const h = harness();
  try {
    await nextTurn();
    const head = { generation: 2, timestamp: 103 };
    h.p.sharedDemux = {
      owner: {
        generation: 2,
        budget: h.evaluate('new PlaybackBudget({sequential:true},{})'),
        pumpState: head,
      },
    };
    assert.equal(h.bridge.decodeAhead(), 2);
    h.bridge.rate = 2;
    assert.equal(h.bridge.decodeAhead(), 3.75);
    head.timestamp = 300;
    assert.equal(h.bridge.decodeAhead(), 5);
    head.generation = 1;
    assert.equal(h.bridge.decodeAhead(), 2);
  } finally {
    h.bridge.dispose();
  }
});

test('持续失声限频恢复，排程中和暂停时不会重启解码', async () => {
  const h = harness();
  try {
    await nextTurn();
    const b = h.bridge;
    h.p.sharedDemux = { owner: { sequentialRead: true } };
    h.nativeVideo.readyState = 4;
    h.nativeVideo.duration = 500;
    b.stats.firstOutputMs = 100;
    b.queue = [];
    b.rate = 2;
    let restored = 0;
    b.prepare = (time) => {
      assert.equal(time, 100);
      restored++;
    };
    b.clockReady = true;
    const check = () => {
      b.recoverStarvedAudio(100);
      h.advanceWall(700);
      b.recoverStarvedAudio(100);
    };
    check();
    assert.equal(restored, 0);
    h.nativeVideo.paused = false;
    b.sources.add({});
    check();
    assert.equal(restored, 0);
    b.sources.clear();
    check();
    assert.equal(restored, 1);
    b.clockReady = true;
    check();
    assert.equal(restored, 1);
    assert.equal(b.stats.recoveries, 1);
  } finally {
    h.bridge.dispose();
  }
});

test('前跳再回跳时 PCM 缓存只包含目标附近连续数据，不拼接旧位置的声音', async () => {
  const h = harness();
  try {
    await nextTurn();
    const frames = h.p.rawAudioCache.frames;
    frames.push({ ...frames.at(-1), timestamp: 110 });
    h.bridge.prepare(100);
    await nextTurn();
    assert.equal(h.opens, 2);
    assert.ok(h.bridge.queue.every((frame) => frame.timestamp < 101));
    h.bridge.prepare(12);
    await nextTurn();
    assert.equal(h.opens, 3);
    assert.ok(h.p.rawAudioCache.frames.length > 0);
    assert.ok(h.p.rawAudioCache.frames.every((frame) => frame.timestamp < 13));
  } finally {
    h.bridge.dispose();
  }
});

test('另一个倍速请求改变全局值后，已有音频任务重读仍保持自己的时间比例', async () => {
  const h = harness();
  try {
    await nextTurn();
    h.evaluate('playbackRate=2');
    h.bridge.prepare(200);
    await nextTurn();
    assert.equal(h.bridge.rate, 1);
    assert.equal(h.bridge.queue[0].timestamp, 199.95);
    assert.equal(h.bridge.stats.errors, 0);
  } finally {
    h.bridge.dispose();
  }
});

test('跳转期间迟到的变速器初始化不能把旧位置音频送入新 Worker', async () => {
  const h = harness();
  try {
    await nextTurn();
    h.evaluate(`var tempos=[];class AudioTempo {
      constructor(){this.calls=0;tempos.push(this)}
      init(){return new Promise(resolve=>{this.ready=resolve})}
      process(pcm){this.calls++;return Promise.resolve(pcm)}
      dispose(){this.disposed=true}
    };playbackRate=1.5;`);
    h.bridge.restart();
    await nextTurn();
    const old = h.evaluate('tempos[0]');
    h.nativeVideo.currentTime = 200;
    h.evaluate('playbackRate=2');
    h.bridge.restart();
    await nextTurn();
    const current = h.evaluate('tempos[1]');
    assert.equal(old.disposed, true);
    old.ready();
    await nextTurn();
    assert.equal(old.calls, 0);
    assert.equal(current.calls, 0, '旧初始化返回不能调用新 Worker');
    current.ready();
    await nextTurn();
    assert.ok(current.calls > 0);
    assert.equal(h.bridge.queue[0].timestamp, 199.95);
    assert.equal(h.bridge.stats.errors, 0);
  } finally {
    h.bridge.dispose();
  }
});

test('音频同步微调只改变排程时间，不改变视频与解码缓存；提前时裁去过期样本', async () => {
  const h = harness();
  try {
    await nextTurn();
    Object.assign(h.nativeVideo, { paused: false, readyState: 4 });
    h.bridge.resume();
    h.nativeVideo.currentTime = 100.01;
    h.bridge.tick();
    const opens = h.opens;
    h.bridge.setDelay(0.2);
    h.nativeVideo.currentTime = 100.02;
    h.bridge.tick();
    assert.equal(h.p.audioDelay, 0.2);
    assert.ok(
      [...h.bridge.sources].some(
        (source) => source.fntvTiming.start > h.bridge.ctx.currentTime + 0.1,
      ),
    );
    assert.equal(h.nativeVideo.currentTime, 100.02);
    assert.equal(h.opens, opens);
    h.bridge.setDelay(-0.1);
    h.nativeVideo.currentTime = 100.03;
    h.bridge.tick();
    assert.ok(
      [...h.bridge.sources].every((source) => source.fntvTiming.start >= h.bridge.ctx.currentTime),
    );
    h.bridge.setDelay(10);
    assert.equal(h.p.audioDelay, -0.1);
  } finally {
    h.bridge.dispose();
  }
});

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
    assert.equal(h.bridge.sources.size, 0, '原生时钟尚未前进时不提前输出音频');
    h.nativeVideo.currentTime += 0.01;
    h.bridge.tick();
    assert.ok(h.bridge.sources.size > 0);
    assert.equal(h.opens, 1);
    h.bridge.suspend();
    assert.equal(h.bridge.sources.size, 0);
    assert.equal(h.inputs[0].disposed, false);
    h.bridge.resume();
    h.nativeVideo.currentTime += 0.01;
    h.bridge.tick();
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
    h.nativeVideo.currentTime += 0.01;
    h.bridge.tick();
    assert.ok(h.bridge.sources.size > 0);
    h.bridge.dispose();
    assert.equal(h.inputs[1].disposed, true);
    assert.equal(h.bridge.sources.size, 0);
  } finally {
    h.bridge.dispose();
  }
});

test('时钟校正不重复输出已播放的首段音频，主动回退仍可重播目标位置', async () => {
  const h = harness();
  try {
    await nextTurn();
    Object.assign(h.nativeVideo, { paused: false, readyState: 4 });
    h.bridge.resume();
    h.nativeVideo.currentTime += 0.01;
    h.bridge.tick();
    h.bridge.ctx.currentTime += 0.15;
    const oldSources = [...h.bridge.sources];
    h.bridge.stopOutput();
    const cursor = h.bridge.audioCursor;
    assert.ok(cursor > 100.1);
    oldSources.forEach((source) => source.onended());
    assert.equal(h.bridge.audioCursor, cursor, '已取消的未来音频不能被标记为已经播放');
    h.bridge.anchor = h.bridge.ctx.currentTime - h.nativeVideo.currentTime;
    h.bridge.drain();
    assert.ok(h.bridge.sources.size > 0);
    for (const source of h.bridge.sources) assert.ok(source.fntvTiming.mediaStart >= cursor - 1e-6);
    h.nativeVideo.currentTime = 100;
    h.bridge.seek(100);
    h.bridge.resume();
    h.nativeVideo.currentTime = 100.01;
    h.bridge.tick();
    assert.ok(
      [...h.bridge.sources].some((source) => source.fntvTiming.mediaStart < cursor),
      '用户主动回退允许播放更早的时间',
    );
  } finally {
    h.bridge.dispose();
  }
});

test('44.1 kHz 音轨保持真实采样率，由 Web Audio 重采样，避免音高和时长变化', async () => {
  const h = harness({ sampleRate: 44100 });
  try {
    await nextTurn();
    Object.assign(h.nativeVideo, { paused: false, readyState: 4 });
    h.bridge.resume();
    h.nativeVideo.currentTime += 0.01;
    h.bridge.tick();
    assert.ok(h.bridge.sources.size > 0);
    for (const source of h.bridge.sources) {
      assert.equal(source.buffer.sampleRate, 44100);
      assert.ok(Math.abs(source.buffer.duration - 0.2) < 1e-6);
    }
  } finally {
    h.bridge.dispose();
  }
});

test('数据追加的 waiting 提示不打断仍在前进的媒体时钟，实际停顿后可自动恢复声音', async () => {
  const h = harness();
  try {
    await nextTurn();
    Object.assign(h.nativeVideo, { paused: false, readyState: 4 });
    h.bridge.resume();
    h.nativeVideo.currentTime += 0.01;
    h.bridge.tick();
    const epoch = h.bridge.outputEpoch;
    h.bridge.noteWaiting();
    h.nativeVideo.currentTime += 0.05;
    h.bridge.ctx.currentTime += 0.05;
    h.bridge.tick();
    assert.equal(h.bridge.running, true);
    assert.equal(h.bridge.outputEpoch, epoch);
    assert.ok(h.bridge.sources.size > 0);
    h.nativeVideo.readyState = 2;
    h.bridge.noteWaiting();
    h.advanceWall(350);
    h.bridge.tick();
    assert.equal(h.bridge.running, false);
    assert.equal(h.bridge.sources.size, 0);
    h.nativeVideo.readyState = 4;
    h.nativeVideo.currentTime += 0.05;
    h.bridge.tick();
    h.nativeVideo.currentTime += 0.01;
    h.bridge.tick();
    assert.equal(h.bridge.running, true);
    assert.ok(h.bridge.sources.size > 0);
    assert.equal(h.opens, 1);
  } finally {
    h.bridge.dispose();
  }
});
