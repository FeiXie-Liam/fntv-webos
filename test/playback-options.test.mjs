import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { at } from '../scripts/lib/project.mjs';
import { ui } from './ui-harness.mjs';

function client() {
  const h = ui();
  h.evaluate('focusFirst=()=>{};state.base="https://nas.example.test"');
  for (const name of ['media-library', 'browser', 'viewing', 'chapters'])
    h.evaluate(readFileSync(at('apps/tv/' + name + '.js'), 'utf8'));
  h.evaluate('state.token="test"');
  h.w.streams = {
    files: [
      { guid: 'a', file_name: 'SDR.mkv' },
      { guid: 'b', file_name: 'HDR <img>.mkv', size: 1073741824 },
    ],
    video_streams: [
      { guid: 'v1', media_guid: 'a', duration: 400 },
      {
        guid: 'v2',
        media_guid: 'b',
        codec_name: 'hevc',
        color_range_type: 'HDR10',
        bps: 64000000,
        duration: 400,
      },
    ],
    audio_streams: [
      { guid: 'a1', media_guid: 'a', language: 'ja' },
      { guid: 'a2', media_guid: 'b', language: 'en' },
      { guid: 'a3', media_guid: 'b', language: 'zh', codec_name: 'dts', channels: 6 },
    ],
    subtitle_streams: [
      { guid: 'hidden', media_guid: 'a', title: 'A内嵌' },
      { guid: 'sub', media_guid: 'a', title: '普通话', is_external: true },
      { guid: 'sub-b', media_guid: 'b', title: 'B内嵌' },
    ],
  };
  h.evaluate(`window.calls=[]; window.load=[]; serviceCall=async method=>{window.calls.push(method);return {url:'http://relay.example.test',key:'fake'}};
    api=async(path,body)=>{
      window.calls.push(path);
      if(path==='item/movie')return {guid:'movie',title:'电影',type:'Movie'};
      if(path==='play/info'){window.infoRequest=body;return {item:{title:'电影',duration:400},ts:42,guid:'movie',video_guid:'v1'};}
      if(path.startsWith('stream/list/'))return window.getStreams?window.getStreams():window.streams;
      throw Error(path);
    };
    loadPlayback=async resume=>window.load.push([state.play.videoGuid,state.play.audioGuid,preferredSubtitle(state.play),resume]);
    saveProgress=async()=>{};
    storeViewing('audio.b','a2');`);
  h.el = (selector) => h.w.document.querySelector(selector);
  h.open = () => h.evaluate("detail({guid:'movie',type:'Movie'})");
  h.count = () => h.w.calls.filter((p) => p === 'stream/list/movie').length;
  return h;
}

test('详情页指定 HDR 版本、DTS 和其他版本外挂，复用轨道请求并按实际选择续播', async () => {
  const h = client();
  try {
    await h.open();
    const source = h.el('[data-source="v2"]');
    assert.match(source.textContent, /HDR10.*HEVC.*64.0 Mbps/);
    assert.equal(source.querySelector('img'), null);
    await source.onclick();
    assert.equal(h.w.document.activeElement.id, 'startSelected');
    h.el('#pick-sound').click();
    assert.doesNotMatch(h.el('.panelBody').textContent, /ja/);
    h.el('[data-pick="2"]').click();
    h.el('#pick-captions').click();
    assert.doesNotMatch(h.el('.panelBody').textContent, /A内嵌/);
    assert.match(h.el('[data-pick="2"]').textContent, /其他版本外挂/);
    h.el('[data-pick="2"]').click();
    await h.el('#startSelected').onclick();
    assert.deepEqual([...h.w.load[0]], ['v2', 'a3', 'sub', 42]);
    assert.equal(h.w.infoRequest.media_guid, 'b');
    assert.equal(h.w.infoRequest.audio_guid, 'a3');
    assert.equal(h.count(), 1);
    assert.equal(h.evaluate('state.playReturnFocus'), source);
  } finally {
    h.close();
  }
});

test('切换片源清理旧音轨和字幕，返回键恢复选项焦点，从头播放覆盖历史', async () => {
  const h = client();
  try {
    await h.open();
    await h.el('[data-source="v2"]').onclick();
    h.el('#pick-sound').click();
    h.el('[data-pick="2"]').click();
    h.el('#pick-captions').click();
    h.el('[data-pick="1"]').click();
    h.el('#pick-version').click();
    h.w.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode: 461, cancelable: true }));
    assert.equal(h.w.document.activeElement.id, 'pick-version');
    h.el('#pick-version').click();
    h.el('[data-pick="0"]').click();
    assert.match(h.el('#pick-sound').textContent, /按观影偏好/);
    assert.match(h.el('#pick-captions').textContent, /按观影偏好/);
    await h.el('#restartSelected').onclick();
    assert.deepEqual([...h.w.load[0]], ['v1', 'a1', '_no_display_', 0]);
    assert.equal(h.evaluate('state.play.introHandled'), true);
  } finally {
    h.close();
  }
});

test('点播放时共享尚未返回的详情页请求，转发配置提前并行，进度始终重新请求', async () => {
  const h = client();
  try {
    let finish;
    h.w.getStreams = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    const opened = h.open();
    await h.clock.tickAsync(0);
    const playing = h.el('#play').onclick();
    assert.equal(h.count(), 1);
    assert.ok(h.w.calls.includes('configure'));
    assert.ok(h.w.calls.includes('play/info'));
    finish(h.w.streams);
    await Promise.all([opened, playing]);
    assert.equal(h.count(), 1);
    assert.equal(h.w.load[0][3], 42);
    delete h.w.getStreams;
    await h.evaluate("requestStreams('movie')");
    assert.equal(h.count(), 2);
  } finally {
    h.close();
  }
});

test('请求失败、超过 30 秒、离开详情和切换账号都不会复用旧列表', async () => {
  const h = client();
  try {
    h.w.getStreams = () => Promise.reject(Error('offline'));
    await h.open();
    assert.match(h.el('#children').textContent, /重试/);
    delete h.w.getStreams;
    await h.evaluate("requestStreams('movie',true)");
    await h.clock.tickAsync(30001);
    await h.evaluate("requestStreams('movie',true)");
    await h.evaluate("state.token='second';requestStreams('movie',true)");
    await h.evaluate("$('#children').remove();requestStreams('movie')");
    assert.equal(h.count(), 5);
  } finally {
    h.close();
  }
});

test('播放时重新核对已过期的版本，不用默认版本悄悄替代消失的片源', async () => {
  const h = client();
  try {
    await h.open();
    await h.el('[data-source="v2"]').onclick();
    await h.clock.tickAsync(16000);
    h.el('#pick-sound').click();
    h.el('[data-pick="2"]').click();
    await h.clock.tickAsync(14500);
    h.w.getStreams = () => ({ ...h.w.streams, video_streams: [h.w.streams.video_streams[0]] });
    h.evaluate('fail=e=>window.failed=e.message');
    await h.el('#startSelected').onclick();
    assert.match(h.w.failed, /片源已变化/);
    assert.equal(h.w.load.length, 0);
    assert.equal(h.count(), 2);
    assert.equal(h.el('#player').hidden, true);
  } finally {
    h.close();
  }
});

test('关闭播放选项后，迟到的轨道列表不能重开菜单或移动焦点', async () => {
  const h = client();
  try {
    await h.open();
    h.evaluate('detailStreams=null');
    let finish;
    h.w.getStreams = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    const button = h.el('#playOptions');
    button.focus();
    const open = button.onclick({ currentTarget: button });
    h.el('#closePanel').click();
    finish(h.w.streams);
    await open;
    assert.equal(h.el('#playerDialog').hidden, true);
    assert.equal(h.w.document.activeElement, button);
    assert.equal(h.el('#startSelected'), null);
  } finally {
    h.close();
  }
});

test('当前外挂成功载入后，即使本地偏好写入失败也能跨解码重载保留，撤销授权时失效', async () => {
  const h = client();
  try {
    await h.open();
    await h.el('[data-source="v2"]').onclick();
    await h.el('#startSelected').onclick();
    h.evaluate(`localStorage.setItem(subtitleStorageKey(state.play),'_no_display_');
      Storage.prototype.setItem=()=>{throw Error('quota')};
      relayConfig={url:'http://local.example.test',key:'fixture'};`);
    h.w.TextDecoder = TextDecoder;
    h.w.fetch = async () => new Response('1\n00:00:01,000 --> 00:00:04,000\n测试');
    assert.equal(await h.evaluate("loadSubtitle('sub')"), true);
    assert.equal(h.evaluate('preferredSubtitle(state.play)'), 'sub');
    h.evaluate(
      "state.play.streams.subtitle_streams=state.play.streams.subtitle_streams.filter(s=>s.guid!=='sub')",
    );
    assert.equal(h.evaluate('preferredSubtitle(state.play)'), '_no_display_');
  } finally {
    h.close();
  }
});
