import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { at } from '../scripts/lib/project.mjs';
import { ui } from './ui-harness.mjs';
import { display, clear } from './pgs-fixtures.mjs';
const { parseSup, pgsWindow } = createRequire(import.meta.url)('../services/media/pgs.js');
const frames = await parseSup(Buffer.concat([display(1), clear(3)]));

function setup() {
  const h = ui();
  h.evaluate(readFileSync(at('apps/tv/bitmap-subtitles.js'), 'utf8'));
  h.w.Image = class {
    naturalWidth = 4;
    naturalHeight = 2;
    set src(value) {
      if (value) queueMicrotask(() => (h.w.badImage ? this.onerror?.() : this.onload?.()));
    }
  };
  h.w.pgsResult = pgsWindow(frames, 0);
  h.w.fetch = async () => ({ ok: true, json: async () => h.w.pgsResult });
  h.evaluate(`relayConfig={url:'https://relay.example.test',key:'synthetic'};
    state.play={info:{guid:'item'},v:{media_guid:'media'},subtitleGuid:'text',streams:{subtitle_streams:[
      {guid:'pgs',media_guid:'media',index:0,is_bitmap:true,format:'PGS'},
      {guid:'sup',is_external:true,is_bitmap:true,format:'SUP'},
      {guid:'dvd',media_guid:'media',is_bitmap:true,format:'dvd_subtitle'},
      {guid:'text',is_external:true,format:'SRT'}]}};
    $('#player').hidden=false;video.currentTime=2;
    subtitleCues=[{start:1,end:4,text:'原字幕'}];renderSubtitles();`);
  return h;
}

test('PGS 菜单可选择、PNG 就绪后才提交、按原片位置绘制且同一字幕不重复重建 DOM', async () => {
  const h = setup();
  try {
    h.evaluate('subtitlePanel()');
    assert.equal(h.w.document.querySelector('[data-sub="pgs"]').disabled, false);
    assert.equal(h.w.document.querySelector('[data-sub="dvd"]').disabled, true);
    assert.equal(await h.evaluate(`loadSubtitle('pgs')`), true);
    const layer = h.w.document.querySelector('#bitmapSubtitles'),
      image = layer.querySelector('image');
    assert.equal(h.evaluate('state.play.subtitleGuid'), 'pgs');
    assert.equal(layer.getAttribute('viewBox'), '0 0 1920 1080');
    assert.equal(image.getAttribute('x'), '100');
    assert.equal(image.getAttribute('y'), '900');
    assert.ok(image.getAttribute('href').startsWith('data:image/png;base64,'));
    assert.equal(h.w.document.querySelector('#subtitles').textContent, '');
    h.evaluate('video.currentTime=2.5;renderSubtitles()');
    assert.equal(layer.querySelector('image'), image);
  } finally {
    h.close();
  }
});

test('PGS 清屏、回退、字幕偏移和裁切铺满/拉伸遵循播放时间及画面适配', async () => {
  const h = setup();
  try {
    await h.evaluate(`loadSubtitle('pgs')`);
    const layer = h.w.document.querySelector('#bitmapSubtitles');
    h.evaluate('video.currentTime=3.5;renderSubtitles()');
    assert.equal(layer.style.display, 'none');
    h.evaluate('video.currentTime=1.5;renderSubtitles()');
    assert.equal(layer.style.display, '');
    h.evaluate('subtitleOffset=1;renderSubtitles()');
    assert.equal(layer.style.display, 'none');
    h.evaluate(`const viewingPrefs={fit:'cover'};video.currentTime=2.5;renderSubtitles()`);
    assert.equal(layer.getAttribute('preserveAspectRatio'), 'xMidYMid slice');
    h.evaluate(`viewingPrefs.fit='fill';renderSubtitles()`);
    assert.equal(layer.getAttribute('preserveAspectRatio'), 'none');
  } finally {
    h.close();
  }
});

test('图像损坏或读取失败保留原字幕，关闭/退出立即释放位图节点与选择', async () => {
  const h = setup();
  try {
    h.w.badImage = true;
    assert.equal(await h.evaluate(`loadSubtitle('pgs')`), false);
    assert.equal(h.evaluate('state.play.subtitleGuid'), 'text');
    assert.equal(h.w.document.querySelector('#subtitles').textContent, '原字幕');
    h.w.badImage = false;
    await h.evaluate(`loadSubtitle('pgs')`);
    h.w.fetch = async () => ({ ok: false, status: 404 });
    assert.equal(await h.evaluate(`loadSubtitle('text')`), false);
    assert.equal(h.evaluate('state.play.subtitleGuid'), 'pgs');
    assert.equal(h.w.document.querySelector('#bitmapSubtitles').style.display, '');
    await h.evaluate(`loadSubtitle('_no_display_')`);
    assert.equal(h.w.document.querySelector('#bitmapSubtitles').childElementCount, 0);
    assert.equal(h.evaluate('bitmapSubtitleFrames.length'), 0);
  } finally {
    h.close();
  }
});

test('外挂 SUP 走本地解码接口，远距跳转刷新按字幕偏移读取且失败有退避', async () => {
  const h = setup();
  try {
    const urls = [];
    h.w.fetch = async (url) => {
      urls.push(url);
      return { ok: true, json: async () => h.w.pgsResult };
    };
    await h.evaluate(`loadSubtitle('sup')`);
    assert.ok(urls[0].includes('/local/subtitle-bitmap?subtitle=sup'));
    h.w.pgsResult = pgsWindow(frames, 25);
    await h.evaluate('subtitleOffset=2;video.currentTime=27;refreshEmbeddedSubtitle()');
    assert.ok(urls[1].includes('&time=25'));
    h.w.fetch = async () => {
      urls.push('failure');
      throw Error('synthetic network failure');
    };
    await h.evaluate('video.currentTime=100;refreshEmbeddedSubtitle()');
    const count = urls.length;
    await h.evaluate('refreshEmbeddedSubtitle()');
    assert.equal(urls.length, count);
  } finally {
    h.close();
  }
});

test('迟到的 PGS 响应不能覆盖新选择，恶意尺寸/非 PNG 资源不能进入叠加层', async () => {
  const h = setup();
  try {
    let finish;
    h.w.fetch = async () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    const pending = h.evaluate(`loadSubtitle('pgs')`);
    await h.evaluate(`loadSubtitle('_no_display_')`);
    finish({ ok: true, json: async () => h.w.pgsResult });
    assert.equal(await pending, false);
    assert.equal(h.evaluate('state.play.subtitleGuid'), '_no_display_');
    h.w.badFrames = [
      {
        start: 1,
        end: 3,
        width: 1920,
        height: 1080,
        images: [{ x: 0, y: 0, width: 99999, height: 99999, png: 'https://invalid.example.test/' }],
      },
    ];
    await assert.rejects(h.evaluate('prepareBitmapSubtitles(window.badFrames)'), /无效/);
    assert.equal(h.w.document.querySelector('#bitmapSubtitles').childElementCount, 0);
  } finally {
    h.close();
  }
});

test('文本字幕关闭后重新开启同一句也会恢复，PGS 读取错误提供可操作中文提示', async () => {
  const h = setup();
  try {
    h.w.fetch = async () => ({
      ok: true,
      text: async () => '1\n00:00:01,000 --> 00:00:04,000\n原字幕',
    });
    await h.evaluate(`loadSubtitle('text')`);
    await h.evaluate(`loadSubtitle('_no_display_')`);
    await h.evaluate(`loadSubtitle('text')`);
    assert.equal(h.w.document.querySelector('#subtitles').textContent, '原字幕');
    assert.match(
      h.evaluate(`bitmapSubtitleError('PGS seek range reads exceed limit')`),
      /处理上限/,
    );
    assert.match(h.evaluate(`bitmapSubtitleError('PGS acquisition data missing')`), /外挂文本字幕/);
  } finally {
    h.close();
  }
});
