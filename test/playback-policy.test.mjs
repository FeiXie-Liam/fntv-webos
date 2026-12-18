import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { at } from '../scripts/lib/project.mjs';
import { ui } from './ui-harness.mjs';
const { playbackPlan, PlaybackBudget, sourceFrameRate } = new Function(
  'isHdrVideo',
  readFileSync(at('apps/tv/playback-policy.js'), 'utf8') +
    '\n return {playbackPlan,PlaybackBudget,sourceFrameRate}',
)((v) => v.color_range_type === 'HDR10');
const caps = { nativeMp4: true, mse: true };
const p = {
  v: { codec_name: 'hevc', wrapper: 'MP4', bps: 8000000 },
  streams: { audio_streams: [{ codec_name: 'aac', channels: 2 }] },
};
test('自动引擎按实际能力与目标速度选择，保留手选和失败状态', () => {
  assert.equal(playbackPlan(p, 1, caps).engine, 'direct');
  assert.equal(playbackPlan(p, 2, caps).engine, 'mse');
  assert.equal(playbackPlan(p, 1, { ...caps, nativeMp4: false }).engine, 'mse');
  assert.equal(playbackPlan(p, 2, { ...caps, mse: false }).engine, 'direct');
  for (const flag of [{ directFailed: true }, { engineChoice: 'mse' }])
    assert.equal(playbackPlan({ ...p, ...flag }, 1, caps).engine, 'mse');
  for (const flag of [{ disableHardwareRate: true }, { mseFailed: true }])
    assert.equal(playbackPlan({ ...p, ...flag }, 2, caps).engine, 'direct');
  assert.equal(playbackPlan({ ...p, decoder: 'software' }, 1, caps).engine, 'software');
  assert.equal(
    playbackPlan({ ...p, decoder: 'software', v: { ...p.v, color_range_type: 'HDR10' } }, 1, caps)
      .engine,
    'mse',
  );
  assert.equal(
    playbackPlan(
      {
        ...p,
        streams: { audio_streams: [...p.streams.audio_streams, ...p.streams.audio_streams] },
      },
      1,
      caps,
    ).engine,
    'mse',
  );
});
test('低码率高帧率、分数帧率、缺失码率及受限内存独立决策', () => {
  assert.equal(sourceFrameRate({ r_frame_rate: '23.98 fps' }), 23.98);
  assert.equal(
    sourceFrameRate({ r_frame_rate: '0/0', avg_frame_rate: '60000/1001' }),
    60000 / 1001,
  );
  const mkv = { v: { ...p.v, wrapper: 'Matroska', r_frame_rate: '50/1' } };
  const normal = playbackPlan(mkv, 1, caps);
  assert.equal(normal.readers, 1);
  assert.ok(normal.originalOnly);
  const low = playbackPlan(mkv, 2, { ...caps, constrained: true });
  assert.ok(low.cacheMiB < normal.cacheMiB && low.packetsMiB < normal.packetsMiB);
  const estimated = playbackPlan(
    { v: { duration: 100, codec_name: 'hevc' }, file: { size: 300000000, file_name: 'a.MKV' } },
    1,
    caps,
  );
  assert.equal(estimated.bps, 24000000);
  assert.equal(estimated.readers, 1);
});
function budget() {
  const stats = { containerBytes: 0, repeatedBytes: 0, quotaRetries: 0 };
  const b = new PlaybackBudget(playbackPlan(p, 1, caps), stats);
  let now = 0;
  const observe = (changes = {}) =>
    b.observe({
      now: (now += 1500),
      rate: 1,
      playing: true,
      waits: 0,
      buffer: 2,
      audio: 1,
      ...changes,
    });
  observe();
  return { b, stats, observe };
}
test('按有效读取与重复占比压缩预读，连续三窗稳定才恢复', () => {
  const { b, stats, observe } = budget();
  stats.containerBytes += 3000000;
  stats.repeatedBytes += 1500000;
  observe();
  assert.equal(stats.supplyMbps, 8);
  assert.equal(stats.repeatRatio, 0.5);
  assert.equal(stats.pressure, 'reread');
  assert.equal(stats.prefetch, false);
  assert.equal(b.batchDepth(1), 3);
  observe();
  observe();
  assert.equal(stats.prefetch, false);
  observe();
  assert.equal(stats.prefetch, true);
  assert.equal(b.batchDepth(1), 2);
});
test('满缓冲限流和暂停不判定断流，低余量连续两窗才触发，切速清空旧读数', () => {
  const { b, stats, observe } = budget();
  observe();
  observe();
  assert.equal(stats.pressure, 'normal');
  observe({ playing: false });
  observe({ buffer: 0 });
  observe({ buffer: 0 });
  assert.equal(stats.prefetch, true);
  observe({ buffer: 0 });
  assert.equal(stats.pressure, 'supply');
  b.reset();
  assert.equal(stats.supplyMbps, null);
  assert.equal(stats.prefetch, true);
  observe({ rate: 2 });
  observe({ rate: 2, audio: 0.1 });
  assert.equal(stats.pressure, 'audio');
  assert.ok(b.audioAhead(2, 0) >= 3);
  observe({ rate: 2, waits: 1 });
  assert.equal(stats.pressure, 'waiting');
  stats.quotaRetries++;
  observe({ rate: 2, waits: 1 });
  assert.equal(stats.pressure, 'quota');
});
test('持续重复读取时停用远处预读，下一时间线重新评估', () => {
  const { b, stats, observe } = budget();
  for (let i = 0; i < 2; i++) {
    stats.containerBytes += 3000000;
    stats.repeatedBytes += 1500000;
    observe();
  }
  for (let i = 0; i < 4; i++) observe();
  assert.equal(stats.prefetch, false);
  b.reset();
  assert.equal(stats.prefetch, true);
});
test('时钟正常但大量掉帧或音频停止时不能确认倍速', async () => {
  for (const [drops, audio, status] of [
    [0, 1, 'confirmed'],
    [10, 1, 'unverified'],
    [0, 0, 'unverified'],
  ]) {
    const h = ui();
    try {
      h.evaluate(`state.play={v:{},localAudio:true,audioStats:{scheduledSeconds:0}};
        requestNativeRate=async r=>{playbackRate=r};
        Object.defineProperty(video,'paused',{value:false});
        video.getVideoPlaybackQuality=()=>({totalVideoFrames:performance.now()*0.04,droppedVideoFrames:performance.now()*${drops}/1000});
        setInterval(()=>{video.currentTime+=1;state.play.audioStats.scheduledSeconds+=${audio}/2},500)`);
      await h.evaluate('applyPlaybackRate(2)');
      await h.clock.tickAsync(6000);
      assert.equal(h.evaluate('state.play.rateStatus'), status);
    } finally {
      h.close();
    }
  }
});
test('自动原生失败只尝试一次 MSE，手选与双失败不会互相重启', () => {
  const h = ui();
  try {
    h.evaluate(
      "window.retries=[];loadPlayback=async pos=>window.retries.push(pos);state.play={engineDecision:{reason:'native-mp4'}}",
    );
    assert.equal(h.evaluate('retryNativeSource(state.play,70)'), true);
    assert.equal(h.evaluate('retryNativeSource(state.play,70)'), false);
    assert.equal(h.evaluate("retryNativeSource({engineDecision:{reason:'manual'}},80)"), false);
    assert.equal(
      h.evaluate("retryNativeSource({engineDecision:{reason:'native-mp4'},mseFailed:true},80)"),
      false,
    );
    assert.deepEqual([...h.w.retries], [70]);
  } finally {
    h.close();
  }
});
