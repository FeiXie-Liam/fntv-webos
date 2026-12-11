import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ui } from './ui-harness.mjs';

function prepare(h, reply = true) {
  const video = h.w.document.querySelector('#video');
  Object.defineProperties(video, {
    mediaId: { value: 'synthetic-media' },
    paused: { value: false, configurable: true },
    readyState: { value: 4, configurable: true },
  });
  video.currentTime = 100;
  const calls = [];
  h.w.webOS.service.request = (uri, options) => {
    calls.push(options.parameters.playRate);
    if (reply) options.onComplete({ returnValue: true });
  };
  h.evaluate(
    `state.play={v:{width:3840,height:2160,codec_name:'hevc',color_range_type:'SDR'},decoder:'hardware'};$('#player').hidden=false;`,
  );
  return { video, calls };
}

test('反复 playing 事件只发送一次同一原生倍速，不形成缓冲与倍速调用循环', async () => {
  const h = ui();
  try {
    const { video, calls } = prepare(h);
    h.evaluate('window.ratePromise=requestNativeRate(1.5)');
    await h.clock.tickAsync(100);
    await h.w.ratePromise;
    for (let i = 0; i < 12; i++) video.dispatchEvent(new h.w.Event('playing'));
    await h.clock.tickAsync(300);
    assert.deepEqual(calls, [1.5]);
    assert.equal(h.evaluate('state.play.decoder'), 'hardware');
  } finally {
    h.close();
  }
});

test('原生倍速无响应时限时结束并恢复 1×', async () => {
  const h = ui();
  try {
    prepare(h, false);
    h.evaluate('window.ratePromise=requestNativeRate(1.5).catch(e=>{window.rateError=e.message})');
    await h.clock.tickAsync(1300);
    await h.w.ratePromise;
    assert.match(h.w.rateError, /超时/);
    assert.equal(h.evaluate('playbackRate'), 1);
  } finally {
    h.close();
  }
});

test('4K 硬解倍速在缓冲或测速不通过时仍保留用户选择，不自动切回 1×', async () => {
  const h = ui();
  try {
    const { video, calls } = prepare(h);
    h.evaluate('window.ratePromise=applyPlaybackRate(1.5)');
    await h.clock.tickAsync(100);
    await h.w.ratePromise;
    await h.clock.tickAsync(25000);
    assert.deepEqual(calls, [1.5]);
    assert.equal(h.evaluate('playbackRate'), 1.5);
    assert.match(h.w.document.querySelector('#playingInfo').textContent, /1\.5×/);
    assert.equal(h.evaluate('state.play.decoder'), 'hardware');
    video.currentTime += 1;
  } finally {
    h.close();
  }
});
