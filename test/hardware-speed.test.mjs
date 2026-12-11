import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { ui } from './ui-harness.mjs';
import { at } from '../scripts/lib/project.mjs';

function setup() {
  const h = ui();
  h.w.VideoDecoder = function () {};
  h.w.AudioDecoder = function () {};
  h.evaluate(readFileSync(at('apps/tv/software.js'), 'utf8'));
  h.evaluate('let nativeAudioBridge=null;');
  h.evaluate(readFileSync(at('apps/tv/hardware-speed.js'), 'utf8'));
  return h;
}

test('4K SDR 可探测软件解码，HDR 保持硬解；4K 硬解倍速选择本地原码流路径', () => {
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
    assert.equal(h.evaluate('useHardwareRate(state.play)'), false);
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
  const B = new Function(
    readFileSync(at('third_party/mediabunny/mediabunny.js'), 'utf8') + '\nreturn Mediabunny;',
  )();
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
    engine.cachePacket(second);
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
