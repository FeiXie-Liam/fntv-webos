import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ui } from './ui-harness.mjs';

test('长按累加预览位置，视频未渲染前仍可继续快进，松手只跳转一次', async () => {
  const h = ui();
  try {
    const video = h.w.document.querySelector('#video');
    let position = 100,
      seeks = 0;
    Object.defineProperties(video, {
      duration: { value: 600 },
      currentTime: {
        get: () => position,
        set(value) {
          position = value;
          seeks++;
        },
      },
    });
    h.evaluate(`$('#player').hidden=false;hideControls()`);
    for (let i = 0; i < 10; i++) {
      h.w.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode: 39, repeat: i > 0 }));
      await h.clock.tickAsync(50);
    }
    assert.equal(h.evaluate('state.seekPreview.target'), 250);
    assert.equal(position, 100);
    assert.equal(seeks, 0);
    h.w.dispatchEvent(new h.w.Event('timeupdate'));
    assert.match(h.w.document.querySelector('#seekOverlay').textContent, /150/);
    h.w.dispatchEvent(new h.w.KeyboardEvent('keyup', { keyCode: 39 }));
    assert.equal(position, 250);
    assert.equal(seeks, 1);
    await h.clock.tickAsync(700);
    assert.equal(seeks, 1);
  } finally {
    h.close();
  }
});

test('长按反向与边界处理保持预览累计，不越过影片范围', () => {
  const h = ui();
  try {
    const video = h.w.document.querySelector('#video');
    Object.defineProperty(video, 'duration', { value: 600 });
    video.currentTime = 10;
    h.evaluate(`$('#player').hidden=false;hideControls();seekBy(-15);seekBy(-15)`);
    assert.equal(h.evaluate('state.seekPreview.target'), 0);
    h.evaluate('seekBy(15);seekBy(15)');
    assert.equal(h.evaluate('state.seekPreview.target'), 30);
    h.evaluate('cancelSeekPreview()');
    assert.equal(video.currentTime, 10);
  } finally {
    h.close();
  }
});
