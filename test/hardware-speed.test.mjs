import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { ui } from './ui-harness.mjs';
import { at } from '../scripts/lib/project.mjs';

const B = new Function(
  readFileSync(at('third_party/mediabunny/mediabunny.js'), 'utf8') + '\nreturn Mediabunny;',
)();

function setup() {
  const h = ui();
  h.w.VideoDecoder = function () {};
  h.w.AudioDecoder = function () {};
  h.w.AudioContext = h.w.Worker = function () {};
  h.w.MediaSource = Object.assign(function () {}, { isTypeSupported: () => true });
  h.evaluate(readFileSync(at('apps/tv/playback-policy.js'), 'utf8'));
  h.evaluate(readFileSync(at('apps/tv/software.js'), 'utf8'));
  h.evaluate('let nativeAudioBridge=null;');
  h.evaluate(readFileSync(at('apps/tv/hevc-timing.js'), 'utf8'));
  h.evaluate(readFileSync(at('apps/tv/hardware-speed.js'), 'utf8'));
  return h;
}

test('高码率交错容器仅在声音准备充分时放宽倍速写入', () => {
  const h = setup();
  try {
    h.evaluate(
      "playbackRate=2;state.play={v:{duration:600,bps:67108864,wrapper:'mkv'}};window.engineForTest=new HardwareRatePlayback(state.play,100);Object.defineProperty(nativeVideo,'readyState',{value:4})",
    );
    const e = h.w.engineForTest;
    e.bridge = { running: true, queue: [] };
    assert.equal(e.writeAheadSeconds(), 0.5);
    e.bridge.queue.push({ timestamp: 102, duration: 0.1 });
    assert.ok(Math.abs(e.writeAheadSeconds() - 0.8) < 0.001);
    e.bridge.queue.push({ timestamp: 104, duration: 0.1 });
    assert.equal(e.writeAheadSeconds(), 1);
    e.bridge.running = false;
    assert.equal(e.writeAheadSeconds(), 0.5);
  } finally {
    h.close();
  }
});

test('各分辨率及 HDR 的硬解统一使用原码流路径，HDR 保持硬解', () => {
  const h = setup();
  try {
    h.evaluate(
      `state.play={v:{width:3840,height:2160,codec_name:'hevc',color_range_type:'SDR',duration:600},decoder:'hardware'};playbackRate=1.5;`,
    );
    assert.equal(h.evaluate('softwareSupport(state.play)'), '');
    assert.equal(h.evaluate('useHardwareRate(state.play)'), true);
    assert.equal(h.evaluate('useHardwareRate(state.play,1)'), true);
    h.evaluate(`state.play.v.color_range_type='HDR10'`);
    assert.match(h.evaluate('softwareSupport(state.play)'), /HDR/);
    assert.equal(h.evaluate('useHardwareRate(state.play)'), true);
    h.evaluate(
      `state.play.v.width=1920;state.play.v.height=1080;state.play.v.color_range_type='SDR'`,
    );
    assert.equal(h.evaluate('useHardwareRate(state.play)'), true);
  } finally {
    h.close();
  }
});

test('HDR 解码菜单可切换 LG 原生与 MSE，保留进度、暂停、倍速和字幕', async () => {
  const h = setup();
  try {
    h.evaluate(
      `state.play={v:{duration:600,codec_name:'hevc',color_range_type:'HDR10'},subtitleGuid:'external'};playbackRate=1.5;nativeVideo.currentTime=123;saveProgress=()=>new Promise(()=>{});window.starts=[];loadPlayback=async pos=>window.starts.push(pos);modePanel()`,
    );
    const button = (mode) => h.w.document.querySelector('[data-decoder="' + mode + '"]');
    assert.equal(button('software').disabled, true);
    assert.equal(button('hardware').getAttribute('aria-checked'), 'true');
    await button('direct').onclick();
    assert.equal(h.evaluate('useHardwareRate(state.play)'), false);
    h.evaluate('modePanel()');
    assert.equal(button('direct').getAttribute('aria-checked'), 'true');
    await button('hardware').onclick();
    assert.equal(h.evaluate('useHardwareRate(state.play)'), true);
    assert.deepEqual([...h.w.starts], [123, 123]);
    assert.equal(h.evaluate('playbackRate'), 1.5);
    assert.equal(h.evaluate('state.play.subtitleGuid'), 'external');
    assert.equal(h.evaluate('video.paused'), true);
  } finally {
    h.close();
  }
});

test('高码率片源原生直放仅用原速，选择 2× 从同一位置转到 MSE 并保持暂停', async () => {
  const h = setup();
  try {
    h.evaluate(
      `state.play={v:{duration:600,codec_name:'hevc',color_range_type:'HDR10',bps:64200000},subtitleGuid:'external'};playbackRate=1.5;nativeVideo.currentTime=123;saveProgress=async()=>{};window.starts=[];loadPlayback=async pos=>window.starts.push([pos,playbackRate,useHardwareRate(state.play)]);modePanel()`,
    );
    const option = h.w.document.querySelector('[data-decoder="direct"]');
    assert.match(option.textContent, /仅 1×/);
    await option.onclick();
    await h.evaluate('requestNativeRate(2)');
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.starts)), [
      [123, 1, false],
      [123, 2, true],
    ]);
    assert.equal(h.evaluate('video.paused'), true);
    assert.equal(h.evaluate('state.play.subtitleGuid'), 'external');
  } finally {
    h.close();
  }
});

test('MSE 时间轴正确映射原片进度，初始 metadata 同位置跳转不递归重建', () => {
  const h = setup();
  try {
    h.evaluate(
      `playbackRate=1.5;state.play={v:{duration:600}};window.engineForTest=new HardwareRatePlayback(state.play,300);window.reloadCount=0;engineForTest.reload=()=>window.reloadCount++;engineForTest.currentTime=300;`,
    );
    assert.equal(h.w.reloadCount, 0);
    h.evaluate('engineForTest.origin=290;engineForTest.started=true;nativeVideo.currentTime=8');
    assert.equal(h.w.engineForTest.currentTime, 302);
  } finally {
    h.close();
  }
});

test('硬解倍速只调整压缩包的时间戳，保留字节和 B 帧解码顺序', async () => {
  const h = setup();
  try {
    h.evaluate(
      `playbackRate=1.5;state.play={v:{duration:600}};window.engineForTest=new HardwareRatePlayback(state.play,100);engineForTest.origin=100;`,
    );
    const engine = h.w.engineForTest,
      data = new Uint8Array([1, 2, 3]);
    const packets = [100, 100.08, 100.04].map((timestamp) => ({
      timestamp,
      duration: 0.04,
      data,
      clone(options) {
        return { ...this, ...options };
      },
    }));
    const received = [];
    engine.output = { async finalize() {} };
    engine.mediaSource = { readyState: 'open', endOfStream() {} };
    await engine.pump(
      {
        packets: async function* () {
          yield* packets;
        },
      },
      packets[0],
      {
        async add(packet) {
          received.push(packet);
        },
      },
      {},
    );
    assert.equal(received.length, 3);
    received.forEach((packet, i) => {
      assert.equal(packet.data, data);
      assert.ok(Math.abs(packet.timestamp - (packets[i].timestamp - 100) / 1.5) < 1e-12);
      assert.equal(packet.duration, 0.04 / 1.5);
    });
  } finally {
    h.close();
  }
});

test('真实 MP4 的压缩包缓存后仍可从同一轨道继续读取', async () => {
  const h = setup();
  const input = new B.Input({
    source: new B.BufferSource(readFileSync(at('test/fixtures/synthetic-avc.mp4'))),
    formats: B.ALL_FORMATS,
  });
  try {
    const track = await input.getPrimaryVideoTrack(),
      sink = new B.EncodedPacketSink(track);
    const first = await sink.getFirstPacket(),
      second = await sink.getNextPacket(first);
    await assert.rejects(sink.getNextPacket(first.clone()), /not created from this track/);
    h.evaluate(
      `state.play={v:{duration:1}};window.engineForTest=new HardwareRatePlayback(state.play,0);`,
    );
    const engine = h.w.engineForTest;
    engine.cachePacket(first);
    engine.cachePacket(second, first);
    const packets = [];
    for await (const packet of engine.packetsFrom(sink, engine.cachedKey(0))) packets.push(packet);
    assert.equal(packets.length, 8);
    assert.equal(packets[0], first);
    assert.equal(packets[1], second);
    assert.ok(
      packets.some((p, i) => i > 0 && p.timestamp < packets[i - 1].timestamp),
      'B 帧保持解码顺序',
    );
  } finally {
    input.dispose();
    h.close();
  }
});

test('缓冲内跳转复用同一播放器且立即设置目标时间', async () => {
  const h = setup();
  try {
    h.evaluate(
      `playbackRate=1.5;state.play={v:{duration:600}};window.engineForTest=new HardwareRatePlayback(state.play,100);engineForTest.origin=100;engineForTest.timelineOffset=10;engineForTest.started=true;engineForTest.sourceBuffer={buffered:{length:1,start:()=>10,end:()=>25}};`,
    );
    const engine = h.w.engineForTest;
    await engine.seekTo(110);
    assert.ok(Math.abs(h.w.document.querySelector('#video').currentTime - (10 + 10 / 1.5)) < 1e-9);
    assert.equal(engine.transition, undefined);
  } finally {
    h.close();
  }
});

test('十秒关键帧间隔可持续输出分段，播放与跳转后不被六秒送包窗口锁死', async () => {
  for (const start of [0, 10]) {
    const h = setup();
    const input = new B.Input({
      source: new B.BufferSource(readFileSync(at('test/fixtures/synthetic-long-gop.mp4'))),
      formats: B.ALL_FORMATS,
    });
    let deadline;
    try {
      const track = await input.getPrimaryVideoTrack(),
        config = await track.getDecoderConfig(),
        sink = new B.EncodedPacketSink(track),
        first = await sink.getKeyPacket(start),
        fragments = [];
      h.w.testStart = start;
      h.evaluate(
        `playbackRate=1;state.play={v:{duration:34}};window.engineForTest=new HardwareRatePlayback(state.play,window.testStart);engineForTest.origin=window.testStart;engineForTest.started=true;nativeVideo.currentTime=9.8`,
      );
      const engine = h.w.engineForTest,
        source = new B.EncodedVideoPacketSource(track.codec),
        target = new B.BufferTarget(),
        output = new B.Output({
          format: new B.Mp4OutputFormat({
            fastStart: 'fragmented',
            minimumFragmentDuration: 0.4,
            onMoof(data, position, timestamp) {
              fragments.push(timestamp);
            },
          }),
          target,
        });
      output.addVideoTrack(source);
      engine.output = output;
      engine.mediaSource = { readyState: 'open', endOfStream() {} };
      await output.start();
      await Promise.race([
        engine.pump(sink, first, source, config),
        new Promise((resolve, reject) => {
          deadline = setTimeout(
            () => reject(Error('长 GOP 在下一关键帧前被限流，无法输出下一分段')),
            500,
          );
        }),
      ]);
      assert.ok(fragments.length >= (start === 0 ? 4 : 3));
      const remuxed = new B.Input({
        source: new B.BufferSource(target.buffer),
        formats: B.ALL_FORMATS,
      });
      try {
        const resultTrack = await remuxed.getPrimaryVideoTrack(),
          resultSink = new B.EncodedPacketSink(resultTrack),
          original = sink.packets(first),
          result = resultSink.packets();
        let count = 0;
        for await (const packet of result) {
          const originalPacket = (await original.next()).value;
          assert.deepEqual(packet.data, originalPacket.data, '原始视频压缩字节保持不变');
          assert.ok(
            Math.abs(packet.timestamp - (originalPacket.timestamp - first.timestamp)) < 0.001,
          );
          count++;
        }
        assert.equal(count, (34 - start) * 8);
      } finally {
        remuxed.dispose();
      }
    } finally {
      clearTimeout(deadline);
      h.w.engineForTest.disposed = true;
      input.dispose();
      h.close();
    }
  }
});

test('HEVC 开放 GOP 跳转不向 MSE 提交负时间戳帧，MKV 使用稳定帧时长', async () => {
  const h = setup();
  try {
    h.evaluate(
      `playbackRate=1.25;state.play={v:{duration:600,wrapper:'MKV',r_frame_rate:'23.98 fps'}};window.engineForTest=new HardwareRatePlayback(state.play,100);engineForTest.origin=100;`,
    );
    const engine = h.w.engineForTest,
      data = new Uint8Array([1, 2, 3]);
    const packets = [100, 99.917, 99.958, 100.125, 100.042, 100.083].map((timestamp, i) => ({
      timestamp,
      duration: 0.125,
      type: i === 0 ? 'key' : 'delta',
      sequenceNumber: 1000 + i * 1234,
      data,
      clone(options) {
        return { ...this, ...options };
      },
    }));
    const config = {
        colorSpace: { primaries: 'bt2020', transfer: 'pq', matrix: 'bt2020-ncl', fullRange: false },
      },
      received = [];
    engine.output = { async finalize() {} };
    engine.mediaSource = { readyState: 'open', endOfStream() {} };
    await engine.pump(
      {
        packets: async function* () {
          yield* packets;
        },
      },
      packets[0],
      {
        async add(packet, meta) {
          received.push({ packet, meta });
        },
      },
      config,
    );
    assert.equal(received.length, 4);
    for (const { packet, meta } of received) {
      assert.ok(packet.timestamp >= 0);
      assert.equal(packet.data, data);
      assert.ok(Math.abs(packet.duration - 1001 / 24000 / 1.25) < 1e-12);
      assert.equal(meta.decoderConfig, config);
    }
  } finally {
    h.close();
  }
});

test('Matroska 字节偏移序号按真实相邻关系缓存，远处未缓存目标不从旧关键帧扫描', async () => {
  const h = setup();
  try {
    h.evaluate(
      `state.play={v:{duration:600}};window.engineForTest=new HardwareRatePlayback(state.play,0)`,
    );
    const engine = h.w.engineForTest;
    const packets = [0, 0.04, 0.08].map((timestamp, i) => ({
      timestamp,
      duration: 0.04,
      sequenceNumber: [1000, 35000, 59000][i],
      type: i === 0 ? 'key' : 'delta',
      data: new Uint8Array([i]),
      clone(options) {
        return { ...this, ...options };
      },
    }));
    packets.forEach((packet, i) => engine.cachePacket(packet, packets[i - 1]));
    assert.equal(engine.cachedKey(0.08), packets[0]);
    assert.equal(engine.cachedKey(15), null);
    let last = null;
    const out = [];
    for await (const packet of engine.packetsFrom(
      {
        getNextPacket: async (packet) => {
          last = packet;
          return null;
        },
      },
      packets[0],
    ))
      out.push(packet);
    assert.deepEqual(out, packets);
    assert.equal(last, packets[2]);
  } finally {
    h.close();
  }
});

test('高码率跳转等待数据时允许补足启动缓冲，避免限流与 seek 互相等待', async () => {
  const h = setup();
  let deadline;
  try {
    const video = h.w.document.querySelector('#video');
    Object.defineProperties(video, {
      seeking: { value: true, configurable: true },
      readyState: { value: 2, configurable: true },
    });
    video.currentTime = 0.5;
    h.evaluate(
      `playbackRate=1.25;state.play={v:{duration:600,bps:64000000}};window.engineForTest=new HardwareRatePlayback(state.play,100);engineForTest.origin=100;engineForTest.started=true;`,
    );
    const engine = h.w.engineForTest,
      sb = new h.w.EventTarget();
    let appends = 0;
    sb.buffered = { length: 1, start: () => 0, end: () => 2 };
    sb.appendBuffer = () => {
      appends++;
      queueMicrotask(() => sb.dispatchEvent(new h.w.Event('updateend')));
    };
    engine.sourceBuffer = sb;
    await Promise.race([
      engine.append(new Uint8Array([1, 2, 3])),
      new Promise((resolve, reject) => {
        deadline = setTimeout(() => reject(Error('跳转补充缓冲被播放限流阻塞')), 250);
      }),
    ]);
    assert.equal(appends, 1);
  } finally {
    clearTimeout(deadline);
    h.close();
  }
});

test('长 GOP 送包放开后仍按实际缓冲背压，播放推进或取消时正确结束等待', async () => {
  const h = setup();
  try {
    const video = h.w.document.querySelector('#video');
    Object.defineProperty(video, 'readyState', { value: 4 });
    video.currentTime = 0.5;
    h.evaluate(
      `state.play={v:{duration:600,bps:8000000}};window.engineForTest=new HardwareRatePlayback(state.play,0);engineForTest.origin=0;engineForTest.started=true`,
    );
    const engine = h.w.engineForTest,
      sb = new h.w.EventTarget();
    let appends = 0;
    sb.buffered = { length: 1, start: () => 0, end: () => 12 };
    sb.appendBuffer = () => {
      appends++;
      queueMicrotask(() => sb.dispatchEvent(new h.w.Event('updateend')));
    };
    engine.sourceBuffer = sb;
    const writing = engine.append(new Uint8Array([1, 2, 3]));
    await h.clock.tickAsync(100);
    assert.equal(appends, 0, '已有足够缓冲时不继续追加');
    video.currentTime = 10;
    await h.clock.tickAsync(20);
    await writing;
    assert.equal(appends, 1);
    video.currentTime = 0.5;
    const cancelled = assert.rejects(engine.append(new Uint8Array([4])), /分段已取消/);
    engine.generation++;
    await h.clock.tickAsync(20);
    await cancelled;
    assert.equal(appends, 1, '旧时间线取消后不再追加');
  } finally {
    h.close();
  }
});

test('高码率背压等待中转为缺数据时，动态补包而不等待已停滞的播放时钟', async () => {
  const h = setup();
  try {
    const native = h.w.document.querySelector('#video');
    let ready = 4;
    Object.defineProperty(native, 'readyState', { get: () => ready });
    native.currentTime = 0.5;
    h.evaluate(
      `playbackRate=1.5;state.play={v:{duration:600,bps:64000000}};window.engineForTest=new HardwareRatePlayback(state.play,0);engineForTest.origin=0;engineForTest.started=true`,
    );
    const engine = h.w.engineForTest,
      sb = new h.w.EventTarget();
    let appended = 0;
    sb.buffered = { length: 1, start: () => 0, end: () => 1.4 };
    sb.appendBuffer = () => {
      appended++;
      queueMicrotask(() => sb.dispatchEvent(new h.w.Event('updateend')));
    };
    engine.sourceBuffer = sb;
    const writing = engine.append(new Uint8Array([1, 2, 3]));
    await h.clock.tickAsync(100);
    assert.equal(appended, 0, '正常播放时保持有界背压');
    ready = 2;
    await h.clock.tickAsync(20);
    await writing;
    assert.equal(appended, 1, '电视缺数据后允许补包，解除相互等待');
    assert.equal(native.currentTime, 0.5, '恢复补包无需时钟先前进');
  } finally {
    h.close();
  }
});

test('迭代中的旧缓存淘汰后从原包继续容器读取，不重新持有已淘汰的整批数据', async () => {
  const h = setup();
  try {
    h.evaluate(
      `state.play={v:{duration:600,bps:64000000}};window.engineForTest=new HardwareRatePlayback(state.play,0)`,
    );
    const engine = h.w.engineForTest;
    const packets = Array.from({ length: 4 }, (_, i) => ({
      sequenceNumber: i,
      timestamp: i,
      duration: 1,
      type: i % 2 ? 'delta' : 'key',
      data: new Uint8Array([i]),
    }));
    packets.slice(0, 3).forEach((p, i) => engine.cachePacket(p, packets[i - 1]));
    let continued;
    const iterator = engine.packetsFrom(
      {
        async getNextPacket(p) {
          continued = p;
          return packets[p.sequenceNumber + 1];
        },
        async *packets(p) {
          yield* packets.slice(p.sequenceNumber);
        },
      },
      packets[0],
    );
    assert.equal((await iterator.next()).value, packets[0]);
    engine.packetCache.clear();
    engine.packetNext.clear();
    engine.packetBytes = 0;
    const rest = [];
    for await (const p of iterator) rest.push(p);
    assert.equal(continued, packets[0]);
    assert.deepEqual(rest, packets.slice(1));
    assert.equal(engine.packetCache.size, 0);
  } finally {
    h.close();
  }
});

test('超长 GOP 超预算时丢弃缓存并等下个关键帧重建，当前包仍照常送出', () => {
  const h = setup();
  try {
    h.evaluate(
      `state.play={v:{duration:600,bps:64000000}};window.engineForTest=new HardwareRatePlayback(state.play,0)`,
    );
    const engine = h.w.engineForTest;
    engine.packetCacheLimit = 8;
    const packets = Array.from({ length: 8 }, (_, i) => ({
      sequenceNumber: i,
      timestamp: i,
      duration: 1,
      type: i === 0 || i === 7 ? 'key' : 'delta',
      data: new Uint8Array(3),
    }));
    packets.slice(0, 7).forEach((p, i) => {
      engine.cachePacket(p, packets[i - 1]);
      assert.ok(engine.packetBytes <= 8);
    });
    assert.equal(engine.packetCache.size, 0);
    assert.equal(engine.cachedKey(5), null);
    engine.cachePacket(packets[7], packets[6]);
    assert.equal(engine.cachedKey(7), packets[7]);
    assert.equal(engine.packetNext.size, 0);
  } finally {
    h.close();
  }
});

test('电视缓冲配额不足时缩小预读预算并重试同一分段，保留正在播放的管线', async () => {
  const h = setup();
  try {
    h.evaluate(
      `state.play={v:{duration:600,bps:64000000}};window.engineForTest=new HardwareRatePlayback(state.play,100)`,
    );
    const engine = h.w.engineForTest,
      sb = new h.w.EventTarget();
    let appends = 0;
    sb.buffered = { length: 0 };
    sb.appendBuffer = () => {
      if (++appends === 1) throw new h.w.DOMException('quota', 'QuotaExceededError');
      queueMicrotask(() => sb.dispatchEvent(new h.w.Event('updateend')));
    };
    engine.sourceBuffer = sb;
    const writing = engine.append(new Uint8Array([1, 2, 3]));
    await h.clock.tickAsync(100);
    await writing;
    assert.equal(appends, 2);
    assert.equal(engine.stats.quotaRetries, 1);
    assert.equal(engine.appendBudgetBytes, 4 * 1024 * 1024);
    assert.equal(engine.disposed, false);
  } finally {
    h.close();
  }
});

test('高码率反复触及配额后按成功字节逐步恢复写入，不会永久退到 64 KiB', async () => {
  const h = setup();
  try {
    h.evaluate(
      'state.play={v:{duration:600,bps:64000000}};window.engineForTest=new HardwareRatePlayback(state.play,100)',
    );
    const engine = h.w.engineForTest,
      sb = new h.w.EventTarget();
    sb.buffered = { length: 0 };
    let quota = 4;
    sb.appendBuffer = () => {
      if (quota-- > 0) throw new h.w.DOMException('quota', 'QuotaExceededError');
      queueMicrotask(() => sb.dispatchEvent(new h.w.Event('updateend')));
    };
    engine.sourceBuffer = sb;
    const first = engine.append(new Uint8Array(65536));
    await h.clock.tickAsync(410);
    await first;
    assert.equal(engine.stats.chunkKiB, 64);
    await h.clock.tickAsync(60000);
    assert.equal(engine.stats.chunkKiB, 64);
    for (const size of [128, 256, 512, 1024, 1024]) {
      await engine.append(new Uint8Array(4 * 1024 * 1024));
      assert.equal(engine.stats.chunkKiB, size);
    }
    assert.equal(engine.stats.budgetMiB, 8);
    assert.equal(engine.stats.quotaRetries, 4);
  } finally {
    h.close();
  }
});

test('压缩包已淘汰仍能按当前时间线回收旧 GOP，配额紧张也保留正在解码的关键帧', async () => {
  const h = setup();
  try {
    h.evaluate(
      'state.play={v:{duration:600,bps:64000000}};window.engineForTest=new HardwareRatePlayback(state.play,100);nativeVideo.currentTime=15.25',
    );
    const engine = h.w.engineForTest,
      sb = new h.w.EventTarget(),
      removed = [];
    Object.assign(engine, {
      origin: 100,
      timelineOffset: 10,
      rate: 2,
      timelineKeys: [100, 104, 110, 112],
      sourceBuffer: sb,
    });
    sb.buffered = { length: 1, start: () => 10, end: () => 17 };
    sb.remove = (start, end) => {
      removed.push([start, end]);
      queueMicrotask(() => sb.dispatchEvent(new h.w.Event('updateend')));
    };
    assert.equal(engine.packetCache.size, 0);
    await engine.evictPlayed(1);
    await engine.evictPlayed(1, true);
    await engine.evictPlayed(0, true);
    assert.deepEqual(removed, [
      [0, 11.995],
      [0, 14.995],
    ]);
  } finally {
    h.close();
  }
});

test('连按倍速中止旧 play 不触发错误恢复，当前播放真正失败仍须上报', async () => {
  const h = setup();
  try {
    h.evaluate(
      'state.play={v:{duration:600}};window.engineForTest=new HardwareRatePlayback(state.play,100)',
    );
    const engine = h.w.engineForTest,
      native = h.w.document.querySelector('#video'),
      errors = [];
    engine.onError = (e) => errors.push(e.name);
    native.play = async () => {
      throw new h.w.DOMException('cancelled', 'AbortError');
    };
    engine.startVideo();
    engine.transition = {};
    await Promise.resolve();
    engine.transition = null;
    native.play = async () => {
      throw new h.w.DOMException('decoder', 'NotSupportedError');
    };
    engine.startVideo();
    engine.generation++;
    await Promise.resolve();
    assert.deepEqual(errors, []);
    engine.startVideo();
    await Promise.resolve();
    assert.deepEqual(errors, ['NotSupportedError']);
  } finally {
    h.close();
  }
});

test('电视 MSE 不返回更新事件时限时失败，退出立即取消监听和未完成追加', async () => {
  for (const dispose of [false, true]) {
    const h = setup();
    try {
      h.evaluate(
        `state.play={v:{duration:600,bps:64000000}};window.engineForTest=new HardwareRatePlayback(state.play,100)`,
      );
      const engine = h.w.engineForTest,
        sb = new h.w.EventTarget();
      sb.buffered = { length: 0 };
      sb.appendBuffer = () => {};
      engine.sourceBuffer = sb;
      const pending = assert.rejects(
        engine.append(new Uint8Array([1])),
        dispose ? /分段已取消/ : /缓冲响应超时/,
      );
      await Promise.resolve();
      assert.equal(engine.pendingUpdates.size, 1);
      if (dispose) engine.dispose();
      else await h.clock.tickAsync(5001);
      await pending;
      assert.equal(engine.pendingUpdates.size, 0);
      sb.dispatchEvent(new h.w.Event('updateend'));
      await h.clock.tickAsync(5001);
      assert.equal(engine.pendingUpdates.size, 0, '迟到事件不能恢复过期写入');
    } finally {
      h.close();
    }
  }
});

test('大分段按有界块写入，配额不足缩小块后原字节连续且无重复或跳过', async () => {
  const h = setup();
  try {
    h.evaluate(
      `state.play={v:{duration:600,bps:64000000}};window.engineForTest=new HardwareRatePlayback(state.play,100)`,
    );
    const engine = h.w.engineForTest,
      sb = new h.w.EventTarget(),
      received = [];
    let rejected = false;
    sb.buffered = { length: 0 };
    sb.appendBuffer = (part) => {
      if (!rejected) {
        rejected = true;
        assert.equal(part.byteLength, 1024 * 1024);
        throw new h.w.DOMException('quota', 'QuotaExceededError');
      }
      assert.ok(part.byteLength <= 512 * 1024);
      received.push(new Uint8Array(part));
      queueMicrotask(() => sb.dispatchEvent(new h.w.Event('updateend')));
    };
    engine.sourceBuffer = sb;
    const data = Uint8Array.from(
      { length: 3 * 1024 * 1024 + 13 },
      (_, i) => (i * 13 + Math.floor(i / 65536)) & 255,
    );
    const writing = engine.append(data);
    await h.clock.tickAsync(100);
    await writing;
    assert.deepEqual(Buffer.concat(received), Buffer.from(data));
    assert.equal(engine.stats.quotaRetries, 1);
    assert.equal(engine.stats.appendBytes, data.length);
    assert.equal(engine.stats.appendCalls, received.length);
  } finally {
    h.close();
  }
});

test('切换时间线后忽略旧送包任务的迟到失败，当前任务的失败仍上报', async () => {
  const h = setup();
  try {
    h.evaluate(
      `state.play={v:{duration:600}};window.engineForTest=new HardwareRatePlayback(state.play,100)`,
    );
    const engine = h.w.engineForTest,
      errors = [];
    let rejectOld;
    engine.onError = (error) => errors.push(error.message);
    engine.pump = () =>
      new Promise((resolve, reject) => {
        rejectOld = reject;
      });
    engine.runPump();
    engine.generation++;
    rejectOld(Error('cancelled old container read'));
    await Promise.resolve();
    assert.deepEqual(errors, []);
    engine.runPump();
    rejectOld(Error('current network failure'));
    await Promise.resolve();
    assert.deepEqual(errors, ['current network failure']);
  } finally {
    h.close();
  }
});

test('跳转失败恢复到用户请求的位置与暂停状态，不跳回旧播放位置', async () => {
  const h = setup();
  try {
    let restored,
      pauses = 0;
    h.w.document.querySelector('#video').pause = () => {
      pauses++;
    };
    h.w.restoreForTest = (position) => {
      restored = position;
      return Promise.resolve();
    };
    h.evaluate(
      `loadPlayback=window.restoreForTest;state.play={v:{duration:600}};window.engineForTest=new HardwareRatePlayback(state.play,100);engineForTest.transition={kind:'seek',position:300,rate:1.5,paused:true,audio:{queue:[]}};engineForTest.onError(Error('播放调整超时'))`,
    );
    await Promise.resolve();
    assert.equal(restored, 300);
    assert.equal(pauses, 1);
    assert.equal(h.evaluate('playbackRate'), 1);
  } finally {
    h.close();
  }
});

test('淘汰旧 MSE 缓冲期间切换时间线，旧任务不能再追加视频字节', async () => {
  const h = setup();
  try {
    h.evaluate(
      `state.play={v:{duration:600,bps:64000000}};window.engineForTest=new HardwareRatePlayback(state.play,100);engineForTest.origin=90`,
    );
    const engine = h.w.engineForTest,
      sb = new h.w.EventTarget();
    let removing = false,
      appends = 0;
    sb.buffered = { length: 1, start: () => 0, end: () => 20 };
    sb.remove = () => {
      removing = true;
    };
    sb.appendBuffer = () => {
      appends++;
    };
    engine.sourceBuffer = sb;
    engine.timelineOffset = 10;
    const writing = assert.rejects(engine.append(new Uint8Array([1, 2])), /分段已取消/);
    assert.equal(removing, true);
    engine.generation++;
    sb.dispatchEvent(new h.w.Event('updateend'));
    await writing;
    assert.equal(appends, 0);
  } finally {
    h.close();
  }
});

test('1.5× 切 2× 等待关键帧时立即停止已经受背压限制的旧写入，避免填满电视缓冲区', async () => {
  const h = setup();
  try {
    h.evaluate(`class NativeAudioBridge { constructor(){this.queue=[]} dispose(){} }
      playbackRate=1.5; state.play={v:{duration:9000,bps:64200000,wrapper:'mkv'}};
      window.engineForTest=new HardwareRatePlayback(state.play,5925)`);
    const e = h.w.engineForTest,
      native = h.w.document.querySelector('#video');
    native.currentTime = 54.75;
    e.started = true;
    e.origin = 5843.337;
    e.bridge = { dispose() {} };
    e.sink = { getKeyPacket: () => new Promise(() => {}) };
    let writes = 0,
      returned = 0;
    e.iterator = {
      return: async () => {
        returned++;
      },
    };
    const sb = new h.w.EventTarget();
    sb.buffered = { length: 1, start: () => 54.27, end: () => 60.78 };
    sb.appendBuffer = () => {
      writes++;
      throw new h.w.DOMException('full', 'QuotaExceededError');
    };
    e.sourceBuffer = sb;
    const old = e.append(new Uint8Array(65536)).catch((error) => error);
    await h.clock.tickAsync(50);
    assert.equal(writes, 0);
    const changing = e.changeRate(2);
    await h.clock.tickAsync(2400);
    assert.equal(writes, 0);
    assert.equal(returned, 1);
    assert.match((await old).message, /分段已取消/);
    assert.equal(e.stats.quotaRetries, 0);
    assert.equal(e.transition.rate, 2);
    e.dispose();
    await changing;
  } finally {
    h.close();
  }
});

test('高码率倍速准备期间冻结原时钟并释放旧音频，保留用户播放与暂停意图', async () => {
  for (const paused of [false, true]) {
    const h = setup();
    try {
      let disposed = 0;
      const native = h.w.document.querySelector('#video');
      let stopped = paused;
      Object.defineProperty(native, 'paused', { get: () => stopped });
      native.pause = () => {
        stopped = true;
      };
      native.currentTime = 10;
      h.evaluate(
        `class NativeAudioBridge { constructor(){this.queue=[]} dispose(){} };state.play={v:{duration:600,bps:64000000}};window.engineForTest=new HardwareRatePlayback(state.play,100)`,
      );
      const engine = h.w.engineForTest;
      engine.started = true;
      engine.origin = 100;
      engine.bridge = {
        dispose() {
          disposed++;
        },
      };
      engine.sink = { getKeyPacket: () => new Promise(() => {}) };
      const switching = engine.changeRate(1.5);
      assert.equal(native.paused, true);
      assert.equal(disposed, 1);
      assert.equal(engine.transition.position, 110);
      assert.equal(engine.transition.paused, paused);
      assert.equal(engine.paused, paused);
      assert.equal(engine.seeking, true);
      engine.pause();
      assert.equal(engine.transition.paused, true);
      await engine.play();
      assert.equal(engine.transition.paused, false);
      assert.equal(native.paused, true, '用户恢复意图不能在新时间线就绪前启动原视频');
      await h.clock.tickAsync(500);
      assert.equal(engine.currentTime, 110, '读取新时间线时目标不会继续漂移');
      native.currentTime = 0;
      assert.equal(engine.currentTime, 110, '电视清除旧缓冲后的时钟变化不能修改目标');
      engine.dispose();
      await switching;
    } finally {
      h.close();
    }
  }
});

test('快速倍速连按只应用最终目标，并从最新进度继续而不倒退', async () => {
  const h = setup();
  try {
    h.evaluate(
      `state.play={v:{duration:600}};window.engineForTest=new HardwareRatePlayback(state.play,100)`,
    );
    const engine = h.w.engineForTest;
    let complete;
    engine.sink = {};
    engine.transition = {
      paused: false,
      promise: new Promise((resolve) => {
        complete = resolve;
      }),
    };
    const first = engine.transitionTo(100, 1.25, 'rate'),
      last = engine.transitionTo(101, 2, 'rate');
    engine.position = 110;
    const received = [];
    let finishQueued;
    engine.transitionTo = (...args) => {
      received.push(args);
      return new Promise((resolve) => {
        finishQueued = resolve;
      });
    };
    let lastResolved = false;
    last.then(() => {
      lastResolved = true;
    });
    engine.transition = null;
    complete();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(lastResolved, false, '排队调用均需等待最终目标真正提交');
    finishQueued();
    await Promise.all([first, last]);
    assert.deepEqual(received, [[110, 2, 'rate', false]]);
  } finally {
    h.close();
  }
});

test('倍速与跳转交错只恢复最终时间线的音画，保留跳转目标、播放意图及最后倍速', async () => {
  const h = setup();
  try {
    h.evaluate(
      'state.play={v:{duration:3600}};window.engineForTest=new HardwareRatePlayback(state.play,100)',
    );
    const e = h.w.engineForTest,
      starts = [],
      calls = [];
    let resolve;
    e.sink = {};
    e.bridge = { dispose() {} };
    e.buffered = () => true;
    e.startVideo = () => starts.push('play');
    const audio = {
      queue: [{ timestamp: 100, duration: 1 }],
      seek() {
        starts.push('seek');
      },
      resume() {
        starts.push('resume');
      },
    };
    const promise = new Promise((done) => {
      resolve = done;
    });
    e.transition = {
      kind: 'rate',
      first: { timestamp: 100 },
      position: 100,
      offset: 10,
      rate: 1.5,
      paused: false,
      at: 0,
      audio,
      promise,
      resolve,
    };
    const seek = e.seekTo(2400),
      rate = e.changeRate(2);
    e.transitionTo = (...args) => calls.push(args);
    e.tryCommit();
    await Promise.all([seek, rate]);
    assert.deepEqual(starts, []);
    assert.deepEqual(calls, [[2400, 2, 'seek', false]]);
  } finally {
    h.close();
  }
});

test('高码率调整持续读到视频时允许超过四秒，停滞五秒或累计十二秒后恢复', async () => {
  for (const stalled of [false, true]) {
    const h = setup();
    try {
      h.evaluate(
        `state.play={v:{duration:600}};window.engineForTest=new HardwareRatePlayback(state.play,100);engineForTest.transition={at:0,progressAt:0}`,
      );
      const engine = h.w.engineForTest,
        errors = [];
      engine.onError = (error) => errors.push(error.message);
      await h.clock.tickAsync(4500);
      if (!stalled) engine.transition.progressAt = h.w.performance.now();
      engine.checkTransitionTimeout();
      assert.deepEqual(errors, [], '四秒后不能中断仍在准备的片段');
      await h.clock.tickAsync(600);
      engine.checkTransitionTimeout();
      assert.equal(errors.length, stalled ? 1 : 0, '无视频进展五秒必须退出');
      if (!stalled) {
        await h.clock.tickAsync(6900);
        engine.transition.progressAt = h.w.performance.now();
        engine.checkTransitionTimeout();
        assert.deepEqual(errors, ['播放调整超时'], '持续进展也不能无限延长等待');
      }
    } finally {
      h.close();
    }
  }
});

test('连续倍速先清空旧电视缓冲并等待完成，再写新时间线，压缩缓存仍保留', async () => {
  const h = setup();
  try {
    const calls = [],
      sb = new h.w.EventTarget();
    let buffered = true;
    sb.buffered = {
      get length() {
        return buffered ? 1 : 0;
      },
      end: () => 15,
    };
    sb.abort = () => calls.push('abort');
    sb.remove = (start, end) => calls.push(['remove', start, end]);
    h.w.WritableStream = WritableStream;
    h.w.Mediabunny = {
      EncodedVideoPacketSource: class {},
      Mp4OutputFormat: class {},
      AppendOnlyStreamTarget: class {},
      Output: class {
        addVideoTrack() {}
        async start() {
          calls.push('start');
        }
        async cancel() {}
      },
    };
    h.evaluate(
      `class NativeAudioBridge {constructor(){this.queue=[]}dispose(){}};state.play={v:{duration:600,bps:64000000}};window.engineForTest=new HardwareRatePlayback(state.play,100)`,
    );
    const engine = h.w.engineForTest;
    engine.sourceBuffer = sb;
    engine.track = { codec: 'hevc' };
    engine.mediaSource = { duration: 600 };
    engine.bridge = { dispose() {} };
    engine.output = {
      async cancel() {
        calls.push('cancel');
      },
    };
    engine.sink = {
      async getKeyPacket() {
        return { timestamp: 99 };
      },
    };
    engine.runPump = () => calls.push('pump');
    engine.packetCache.set(1, { data: new Uint8Array([1]) });
    const switching = engine.changeRate(1.5);
    await h.clock.tickAsync(0);
    assert.deepEqual(calls, ['cancel', 'abort', ['remove', 0, 15]]);
    assert.equal(engine.pendingUpdates.size, 1);
    assert.equal(engine.transition.offset, 15.5);
    buffered = false;
    sb.dispatchEvent(new h.w.Event('updateend'));
    await h.clock.tickAsync(0);
    assert.deepEqual(calls.slice(-2), ['start', 'pump']);
    assert.equal(sb.timestampOffset, 15.5);
    assert.equal(engine.pendingUpdates.size, 0);
    assert.equal(engine.packetCache.size, 1, '容器压缩缓存不因清空电视缓冲而丢失');
    engine.dispose();
    await switching;
  } finally {
    h.close();
  }
});

test('读取区间合并只累计重复字节，不保存媒体内容，跳转清空、退出后忽略迟到读取', () => {
  const h = setup();
  try {
    const e = h.evaluate(
      "state.play={v:{duration:600,bps:64000000,wrapper:'mkv'}};new HardwareRatePlayback(state.play,0)",
    );
    for (const [start, end] of [
      [0, 40],
      [40, 50],
      [100, 150],
      [25, 120],
      [80, 90],
      [0, 0],
      [-4, 2],
      [NaN, 4],
    ])
      e.recordRead(start, end);
    assert.equal(e.stats.containerBytes, 205);
    assert.equal(e.stats.repeatedBytes, 55);
    assert.equal(e.readRanges.length, 1);
    for (let i = 0; i < 100; i++) e.recordRead(200 + 2 * i, 201 + 2 * i);
    assert.equal(e.readRanges.length, 64);
    e.dispose();
    e.recordRead(200, 201);
    assert.equal(e.stats.containerBytes, 305);
  } finally {
    h.close();
  }
});

test('普通、未知和高码率起播均复用容器，按 2× 吞吐为 MKV 分配单路读取，取消音频不释放视频', async () => {
  for (const [bps, wrapper, file, readers, cache] of [
    [undefined, 'mkv', '', 2, 8],
    [9100000, 'mkv', '', 2, 8],
    [24831673, 'MKV', '', 1, 48],
    [64000000, 'mp4', '', 2, 32],
    [64000000, 'Matroska', '', 1, 48],
    [64000000, '', 'sample.MKV', 1, 48],
  ]) {
    const h = setup();
    let opens = 0,
      disposals = 0,
      audioOpens = 0;
    const track = { getDecoderConfig: async () => ({ codec: 'avc1.640028' }) };
    const input = {
      getPrimaryVideoTrack: async () => track,
      getAudioTracks: async () => {
        audioOpens++;
        return [{}];
      },
      dispose: () => disposals++,
    };
    try {
      h.w.Mediabunny = {
        Input: class {
          constructor() {
            opens++;
            return input;
          }
        },
        UrlSource: class {
          constructor(_, options) {
            assert.equal(options.parallelism, readers);
            assert.equal(options.maxCacheSize, cache * 1048576);
          }
        },
        EncodedPacketSink: class {
          async getKeyPacket() {
            return { timestamp: 0 };
          }
        },
        AudioSampleSink: class {
          samples() {
            return (async function* () {})();
          }
        },
      };
      h.w.MediaSource = Object.assign(function () {}, { isTypeSupported: () => true });
      h.evaluate(readFileSync(at('apps/tv/indexed-audio.js'), 'utf8'));
      h.evaluate(`relayConfig={url:'http://synthetic.test',key:'synthetic'};`);
      h.evaluate(`class NativeAudioBridge {
        constructor(p) {
          window.audioOpening=openLocalAudioSamples(p,0);
          throw Error('test boundary: audio started before MSE');
        }
      }`);
      h.w.bpsForTest = bps;
      h.w.wrapperForTest = wrapper;
      h.w.fileForTest = file;
      h.evaluate(
        `state.play={v:{media_guid:'synthetic',duration:12,bps:window.bpsForTest,wrapper:window.wrapperForTest},file:{file_name:window.fileForTest},audioGuid:'a',streams:{audio_streams:[{guid:'a',media_guid:'synthetic'}]}};window.engineForTest=new HardwareRatePlayback(state.play,0)`,
      );
      assert.equal(h.w.engineForTest.appendBudgetBytes, 8 * 1048576);
      await assert.rejects(h.w.engineForTest.open(), /test boundary/);
      const audio = await h.w.audioOpening;
      assert.equal(audio.reader, 'shared-container');
      assert.equal(opens, 1, '音频不新建第二个片源连接');
      assert.equal(audioOpens, 1);
      audio.input.dispose();
      assert.equal(disposals, 0, '切换音轨不能释放视频');
      h.w.engineForTest.dispose();
      assert.equal(disposals, 1);
      assert.equal(h.evaluate('state.play.sharedDemux'), null);
    } finally {
      h.close();
    }
  }
});

test('共享音视频读取只关闭音频迭代器，不释放仍在播放的视频 Input', async () => {
  const h = setup();
  try {
    let metadataReads = 0,
      videoDisposals = 0,
      selected;
    const tracks = [{ guid: 'audio-one' }, { guid: 'audio-two' }];
    h.w.Mediabunny = {
      AudioSampleSink: class {
        constructor(track) {
          selected = track;
        }
        samples() {
          return (async function* () {
            yield { timestamp: 1 };
          })();
        }
      },
    };
    h.evaluate(readFileSync(at('apps/tv/indexed-audio.js'), 'utf8'));
    h.w.sharedForTest = {
      input: {
        async getAudioTracks() {
          metadataReads++;
          return tracks;
        },
        dispose() {
          videoDisposals++;
        },
      },
    };
    h.evaluate(
      `state.play={v:{media_guid:'media'},audioGuid:'a2',streams:{audio_streams:[{guid:'a1',media_guid:'media'},{guid:'a2',media_guid:'media'}]},sharedDemux:window.sharedForTest}`,
    );
    const source = await h.evaluate('openLocalAudioSamples(state.play,1)');
    assert.equal(source.reader, 'shared-container');
    assert.equal(selected, tracks[1]);
    source.input.dispose();
    assert.equal(videoDisposals, 0);
    const second = await h.evaluate('openLocalAudioSamples(state.play,2)');
    second.input.dispose();
    assert.equal(metadataReads, 1);
    assert.equal(videoDisposals, 0);
  } finally {
    h.close();
  }
});
