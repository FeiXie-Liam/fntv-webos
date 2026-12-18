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

test('尚无 mediaId 的原生直放允许切速，媒体就绪后补发带声音的倍速', async () => {
  const h = ui();
  try {
    h.evaluate('state.play={v:{},nativeRate:null}');
    const target = h.w.document.querySelector('#video'),
      calls = [];
    h.w.webOS.service.request = (_, options) => {
      calls.push(options.parameters.playRate);
      options.onComplete({ returnValue: true });
    };
    const changed = h.evaluate('requestNativeRate(1.5)');
    await h.clock.tickAsync(90);
    await changed;
    assert.equal(target.playbackRate, 1.5);
    assert.deepEqual(calls, []);
    Object.defineProperty(target, 'mediaId', { value: 'ready' });
    target.dispatchEvent(new h.w.Event('playing'));
    await h.clock.tickAsync(90);
    assert.deepEqual(calls, [1.5]);
  } finally {
    h.close();
  }
});

test('过期的倍速设置不能关闭后开的菜单或覆盖后续选择', async () => {
  const h = ui();
  try {
    prepare(h);
    h.evaluate(
      'window.pending=[];requestNativeRate=rate=>new Promise(resolve=>{playbackRate=rate;window.pending.push(resolve)});speedPanel()',
    );
    const first = h.w.document.querySelector('[data-speed="1.5"]').onclick();
    const second = h.w.document.querySelector('[data-speed="2"]').onclick();
    h.w.pending[0]();
    await first;
    assert.equal(h.w.localStorage.getItem('fntv.speed'), null);
    assert.equal(h.evaluate('dialog.hidden'), false);
    h.evaluate("panel('其他菜单','<button>菜单操作</button>')");
    h.w.pending[1]();
    await second;
    assert.equal(h.w.localStorage.getItem('fntv.speed'), '2');
    assert.equal(h.evaluate('dialog.hidden'), false);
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
