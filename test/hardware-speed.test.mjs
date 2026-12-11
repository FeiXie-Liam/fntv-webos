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
  h.evaluate(readFileSync(at('apps/tv/software.js'), 'utf8'));
  h.evaluate('let nativeAudioBridge=null;');
  h.evaluate(readFileSync(at('apps/tv/hardware-speed.js'), 'utf8'));
  return h;
}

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
