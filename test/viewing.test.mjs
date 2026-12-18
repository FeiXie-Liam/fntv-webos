import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { at } from '../scripts/lib/project.mjs';
import { ui } from './ui-harness.mjs';

function viewing() {
  const h = ui();
  h.w.TextDecoder = TextDecoder;
  h.evaluate(`state.base='https://nas.example.test';state.token='synthetic';`);
  h.evaluate(readFileSync(at('apps/tv/viewing.js'), 'utf8'));
  const element = h.w.document.querySelector('#video');
  Object.defineProperty(element, 'duration', { value: 600, configurable: true });
  Object.defineProperty(element, 'paused', { value: false, configurable: true });
  Object.defineProperty(element, 'seeking', { value: false, configurable: true });
  h.evaluate(`state.play={info:{guid:'episode',type:'Episode',parent_guid:'season',item:{title:'合成片源'}},
    v:{guid:'video',media_guid:'file',duration:600},file:{},audioGuid:'a-en',subtitleGuid:'s-en',
    streams:{video_streams:[],audio_streams:[{guid:'a-en',media_guid:'file',language:'eng'},{guid:'a-zh',media_guid:'file',language:'zho'}],
      subtitle_streams:[{guid:'s-en',media_guid:'file',language:'eng'},{guid:'s-zh',media_guid:'file',language:'zho'},
        {guid:'wrong-file',media_guid:'other-file',language:'zho'}]},loaded:true};
    prepareViewing(state.play);$('#player').hidden=false;`);
  return h;
}

function connectedBrowser() {
  const h = ui();
  h.evaluate(readFileSync(at('apps/tv/media-library.js'), 'utf8'));
  h.evaluate(readFileSync(at('apps/tv/browser.js'), 'utf8'));
  h.evaluate(`state.base='https://nas.example.test';state.token='synthetic';hydrateImages=()=>{}`);
  h.w.TextDecoder = TextDecoder;
  h.evaluate(readFileSync(at('apps/tv/viewing.js'), 'utf8'));
  return h;
}

test('失败登录保留当前服务器与令牌，成功后才切换，并清空输入密码', async () => {
  const h = connectedBrowser();
  try {
    h.evaluate(`login();$('#server').value='https://new.example.test';$('#username').value='new-viewer';$('#password').value='synthetic-password';
      fail=()=>{};api=async()=>{throw Error('登录失败')}`);
    const form = h.w.document.querySelector('#login');
    await form.onsubmit({ preventDefault() {} });
    assert.equal(h.evaluate('state.base'), 'https://nas.example.test');
    assert.equal(h.evaluate('state.token'), 'synthetic');
    assert.equal(form.querySelector('button').disabled, false);
    h.evaluate(`api=async()=>({token:'new-synthetic'});route=async()=>{}`);
    await form.onsubmit({ preventDefault() {} });
    assert.equal(h.evaluate('state.base'), 'https://new.example.test');
    assert.equal(h.evaluate('savedConnections()[0].username'), 'new-viewer');
    assert.equal(h.w.document.querySelector('#password').value, '');
    assert.equal(
      h.w.localStorage.getItem('fntv.connections').includes('synthetic-password'),
      false,
    );
  } finally {
    h.close();
  }
});

test('快速连续搜索只显示最后结果，离开搜索页后不修改新页面', async () => {
  const h = connectedBrowser();
  try {
    h.w.searchRequests = [];
    h.evaluate(`api=()=>new Promise(resolve=>window.searchRequests.push(resolve));search();$('#query').value='旧搜索';window.oldSearch=$('#searchForm').onsubmit({preventDefault(){}});
      $('#query').value='新搜索';window.newSearch=$('#searchForm').onsubmit({preventDefault(){}})`);
    h.w.searchRequests[1]([{ guid: 'new', title: '新搜索结果', type: 'Movie' }]);
    await h.w.newSearch;
    h.w.searchRequests[0]([{ guid: 'old', title: '旧搜索结果', type: 'Movie' }]);
    await h.w.oldSearch;
    assert.ok(h.w.document.querySelector('#results').textContent.includes('新搜索结果'));
    assert.equal(h.w.document.querySelector('#results').textContent.includes('旧搜索结果'), false);
    h.evaluate(
      `$('#query').value='第三次';window.thirdSearch=$('#searchForm').onsubmit({preventDefault(){}});setMain('<h1>新页面</h1>')`,
    );
    h.w.searchRequests[2]([]);
    await h.w.thirdSearch;
    assert.equal(h.w.document.querySelector('#main').textContent, '新页面');
  } finally {
    h.close();
  }
});

test('重叠字幕跨越短字幕结束与反向跳转时保留长字幕，并拒绝反向时间轴', () => {
  const h = viewing();
  try {
    h.evaluate(
      `subtitleCues=[{start:1,end:100,text:'长字幕'},{start:2,end:3,text:'短字幕'}];video.currentTime=4;renderSubtitles()`,
    );
    assert.equal(h.w.document.querySelector('#subtitles').textContent, '长字幕');
    h.evaluate('video.currentTime=2.5;renderSubtitles()');
    assert.equal(h.w.document.querySelector('#subtitles').textContent, '长字幕\n短字幕');
    h.w.invalidSubtitle = '1\n00:00:05,000 --> 00:00:01,000\n错误';
    assert.equal(h.evaluate('parseSubtitles(window.invalidSubtitle).length'), 0);
  } finally {
    h.close();
  }
});

test('字幕支持 UTF-8、UTF-16 BOM 与 GB18030 中文，不把损坏编码静默显示为乱码', () => {
  const h = viewing();
  try {
    h.w.utf8 = new TextEncoder().encode('中文字幕').buffer;
    h.w.utf16 = Uint8Array.from([255, 254, 45, 78, 135, 101]).buffer;
    h.w.legacy = Uint8Array.from([0xd6, 0xd0, 0xce, 0xc4]).buffer;
    assert.equal(h.evaluate('decodeSubtitle(window.utf8)'), '中文字幕');
    assert.equal(h.evaluate('decodeSubtitle(window.utf16)'), '中文');
    assert.equal(h.evaluate('decodeSubtitle(window.legacy)'), '中文');
  } finally {
    h.close();
  }
});

test('音轨语言、关闭字幕及单片选择按服务器和账号隔离，不选择其他版本内嵌字幕', () => {
  const h = viewing();
  try {
    assert.equal(h.evaluate('preferredSubtitle(state.play)'), 's-zh');
    h.evaluate(`setViewing('audioLanguage','zh');prepareViewing(state.play)`);
    assert.equal(h.evaluate('state.play.audioGuid'), 'a-zh');
    h.evaluate(`localStorage.setItem(subtitleStorageKey(state.play),'_no_display_')`);
    assert.equal(h.evaluate('preferredSubtitle(state.play)'), '_no_display_');
    h.evaluate(`localStorage.setItem('fntv.account','another')`);
    assert.equal(h.evaluate('preferredSubtitle(state.play)'), 's-zh');
    h.evaluate(`state.base='https://another.example.test'`);
    assert.equal(h.evaluate('readViewing("preferences",null)'), null);
  } finally {
    h.close();
  }
});

test('外挂字幕未完成下载时播放初始化仍可完成', async () => {
  const h = viewing();
  try {
    h.evaluate(`configureRelay=async()=>{relayConfig={url:'https://relay.example.test',key:'synthetic'}};
      loadSubtitle=async()=>new Promise(()=>{});state.play.subtitleGuid='s-zh'`);
    await h.evaluate('loadPlayback(0)');
    assert.equal(h.evaluate('state.play.transport'), 'direct');
  } finally {
    h.close();
  }
});

test('进度回传无响应时退出立即恢复浏览界面', async () => {
  const h = viewing();
  try {
    h.evaluate(`video.currentTime=90;api=async()=>new Promise(()=>{})`);
    await h.evaluate('stop()');
    assert.equal(h.w.document.querySelector('#player').hidden, true);
    assert.equal(h.w.document.querySelector('#shell').hidden, false);
    assert.equal(h.evaluate('state.play'), null);
  } finally {
    h.close();
  }
});

test('进度上报合并并发请求，排队记录保留原连接身份与最终进度', async () => {
  const h = viewing();
  try {
    h.w.records = [];
    h.evaluate(`video.currentTime=10;api=(path,data,method,options)=>new Promise((resolve)=>window.records.push({data,options,resolve}));
      window.firstSave=saveProgress();video.currentTime=20;saveProgress();video.currentTime=30;saveProgress();`);
    assert.equal(h.w.records.length, 1);
    h.evaluate(`state.base='https://changed.example.test';state.token='different'`);
    h.w.records[0].resolve({});
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(h.w.records.length, 2);
    assert.equal(h.w.records[1].data.ts, 30);
    assert.equal(h.w.records[1].options.base, 'https://nas.example.test');
    assert.equal(h.w.records[1].options.token, 'synthetic');
    h.w.records[1].resolve({});
    await h.w.firstSave;
  } finally {
    h.close();
  }
});

test('账号切换清除剧集缓存与搜索状态，登录快捷入口不保存密码', () => {
  const h = viewing();
  try {
    h.evaluate(
      `state.query='old';episodeCache.set('old',{list:[]});localStorage.setItem('fntv.account','viewer');connectionChanged('viewer')`,
    );
    assert.equal(h.evaluate('episodeCache.size'), 0);
    assert.equal(h.evaluate('state.query'), '');
    assert.equal(h.evaluate('savedConnections().length'), 1);
    assert.equal(h.evaluate(`'password' in savedConnections()[0]`), false);
    h.evaluate('forgetConnection()');
    assert.equal(h.evaluate('savedConnections().length'), 0);
  } finally {
    h.close();
  }
});

test('较早影片请求的失败不会覆盖随后已经打开的影片', async () => {
  const h = viewing();
  try {
    h.evaluate(`state.play=null;loadPlayback=async()=>{};
      api=async(path,data)=>{
        if(path==='play/info'){
          if(data.item_guid==='old')return new Promise((resolve,reject)=>window.rejectOld=reject);
          return {guid:'new',item:{title:'新片'},type:'Movie'};
        }
        return {video_streams:[{guid:'video',media_guid:'file'}],audio_streams:[],subtitle_streams:[],files:[]};
      };window.oldPlay=play('old');`);
    await h.evaluate(`play('new')`);
    h.w.rejectOld(Error('旧请求失败'));
    await h.w.oldPlay;
    assert.equal(h.evaluate('state.play.info.guid'), 'new');
    assert.equal(
      h.w.document.querySelector('#playerMessage').textContent.includes('旧请求失败'),
      false,
    );
  } finally {
    h.close();
  }
});

test('同一连接复用本地转发配置，切换服务器后重新配置', async () => {
  const h = viewing();
  try {
    let calls = 0;
    h.w.webOS.service.request = (uri, options) => {
      calls++;
      options.onSuccess({ url: 'https://relay.example.test', key: 'key-' + calls });
      return { cancel() {} };
    };
    await h.evaluate('Promise.all([configureRelay(),configureRelay()])');
    await h.evaluate('configureRelay()');
    assert.equal(calls, 1);
    await h.evaluate(`state.base='https://next.example.test';configureRelay()`);
    assert.equal(calls, 2);
  } finally {
    h.close();
  }
});

test('本地转发超时会取消订阅，随后可以重试', async () => {
  const h = viewing();
  try {
    let cancelled = 0;
    h.w.webOS.service.request = () => ({
      cancel() {
        cancelled++;
      },
    });
    const pending = h.evaluate('configureRelay()');
    const rejection = assert.rejects(pending, /超时/);
    await h.clock.tickAsync(8000);
    await rejection;
    assert.ok(cancelled >= 1);
    assert.equal(h.evaluate('relaySubscription'), null);
  } finally {
    h.close();
  }
});

test('自动跳片头只执行一次，手动返回片头后可以正常回看', async () => {
  const h = viewing();
  try {
    h.evaluate(
      `state.play.skip={intro:60,outro:30,enabled:true};video.currentTime=1;tickViewing()`,
    );
    assert.equal(h.evaluate('video.currentTime'), 60);
    h.evaluate('video.currentTime=10;tickViewing()');
    assert.equal(h.evaluate('video.currentTime'), 10);
    await Promise.resolve();
  } finally {
    h.close();
  }
});

test('片尾没有下一集时不标记看完，有下一集时仅触发一次', async () => {
  const h = viewing();
  try {
    h.evaluate(
      `state.play.skip={intro:0,outro:30,enabled:true};video.currentTime=575;adjacentEpisode=async()=>null;tickViewing()`,
    );
    await Promise.resolve();
    assert.equal(h.evaluate('state.play.completed'), undefined);
    h.evaluate(
      `state.play.outroHandled=false;adjacentEpisode=async()=>({guid:'next'});window.nextCalls=0;changeEpisode=async()=>window.nextCalls++;tickViewing();tickViewing()`,
    );
    await Promise.resolve();
    assert.equal(h.w.nextCalls, 1);
    assert.equal(h.evaluate('state.play.completed'), true);
  } finally {
    h.close();
  }
});

test('观影菜单可用遥控器修改下拉选项，并按设定步长快进', () => {
  const h = viewing();
  try {
    h.evaluate(`viewingPanel();document.querySelector('[data-viewing="seekStep"]').focus()`);
    const arrow = new h.w.KeyboardEvent('keydown', {
      keyCode: 40,
      bubbles: true,
      cancelable: true,
    });
    h.w.dispatchEvent(arrow);
    assert.equal(arrow.defaultPrevented, false);
    h.evaluate(`setViewing('seekStep',30);closePanel();hideControls();video.currentTime=100`);
    h.w.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode: 39, bubbles: true }));
    assert.equal(h.evaluate('state.seekPreview.target'), 130);
  } finally {
    h.close();
  }
});

test('字幕外观与画面适配立即生效，字幕时间偏移可保存与重置', () => {
  const h = viewing();
  try {
    h.evaluate(
      `setViewing('fit','cover');setViewing('subtitleColor','#ffe68a');setViewing('subtitleBottom',18);subtitlePanel()`,
    );
    assert.equal(h.w.document.querySelector('#video').style.objectFit, 'cover');
    assert.equal(h.w.document.querySelector('#subtitles').style.bottom, '18%');
    h.w.document.querySelector('#subLater').click();
    assert.equal(h.evaluate(`readViewing('offset.episode',null)`), 0.5);
    h.w.document.querySelector('#subtitleReset').click();
    assert.equal(h.evaluate('subtitleOffset'), 0);
  } finally {
    h.close();
  }
});

test('睡眠定时到点暂停，切换影片后旧定时不暂停新片', async () => {
  const h = viewing();
  try {
    let pauses = 0;
    h.w.document.querySelector('#video').pause = () => {
      pauses++;
    };
    h.evaluate(`saveProgress=async()=>{};sleepPanel()`);
    h.w.document.querySelector('[data-sleep="30"]').click();
    await h.clock.tickAsync(30 * 60000);
    assert.equal(pauses, 1);
    h.evaluate('sleepPanel()');
    h.w.document.querySelector('[data-sleep="30"]').click();
    h.evaluate(`state.play={...state.play}`);
    await h.clock.tickAsync(30 * 60000);
    assert.equal(pauses, 1);
  } finally {
    h.close();
  }
});

test('诊断区分 playing 与首帧回调，HDR 来源标签不声称实际输出，且无令牌与私人路径', () => {
  const h = viewing();
  try {
    let present;
    h.w.document.querySelector('#video').requestVideoFrameCallback = (callback) => {
      present = callback;
    };
    h.w.document.querySelector('#video').dispatchEvent(new h.w.Event('playing'));
    assert.notEqual(h.evaluate('state.play.metrics.playingEventMs'), null);
    assert.equal(h.evaluate('state.play.metrics.firstFrameMs'), null);
    present();
    assert.notEqual(h.evaluate('state.play.metrics.firstFrameMs'), null);
    assert.match(h.evaluate('playbackSnapshot().output'), /实际 HDR 输出请以电视信号信息为准/);
    h.evaluate('state.play.hardwareStats={appendBytes:120};state.play.audioStats={frames:10}');
    const before = h.evaluate('playbackSnapshot()');
    h.evaluate('state.play.hardwareStats.appendBytes+=64;state.play.audioStats.frames++');
    assert.equal(before.hardwareStats.appendBytes, 120);
    assert.equal(before.audioStats.frames, 10);
    assert.equal(h.evaluate(`JSON.stringify(playbackSnapshot()).includes(state.token)`), false);
  } finally {
    h.close();
  }
});

test('实测速度包含停顿，原生与 MSE 缓冲按各自时钟换算，跳转后丢弃旧窗口', async () => {
  const h = viewing();
  try {
    const native = h.w.document.querySelector('#video');
    Object.defineProperty(native, 'buffered', {
      value: { length: 1, start: () => 0, end: () => 22 },
    });
    h.evaluate('playbackRate=2;tickViewing()');
    await h.clock.tickAsync(10000);
    native.currentTime = 14;
    h.evaluate('tickViewing()');
    const sample = h.evaluate('playbackSnapshot().playback');
    assert.equal(sample.effectiveRate, 1.4);
    assert.equal(sample.bufferSeconds, 4);
    h.evaluate("state.play.transport='local-hardware-rate';diagnosticsPanel()");
    assert.equal(h.evaluate('playbackSnapshot().playback.bufferSeconds'), 8);
    const summary = h.w.document.querySelector('#playbackSummary');
    assert.match(summary.textContent, /实测 1.4×/);
    assert.match(summary.textContent, /电视未提供帧统计/);
    native.dispatchEvent(new h.w.Event('seeking'));
    h.w.document.querySelector('#refreshPlayback').click();
    assert.match(summary.textContent, /实测 暂无数据/);
    h.w.document.querySelector('#toggleDetails').click();
    assert.equal(h.w.document.querySelector('#playbackSnapshot').hidden, false);
  } finally {
    h.close();
  }
});

test('缓冲诊断仅记录时钟停滞，不把瞬时 MSE waiting、暂停与主动跳转计入等待', async () => {
  const h = viewing();
  try {
    const native = h.w.document.querySelector('#video');
    let ready = 4;
    Object.defineProperty(native, 'readyState', { get: () => ready, configurable: true });
    native.dispatchEvent(new h.w.Event('playing'));
    native.currentTime = 100;
    native.dispatchEvent(new h.w.Event('waiting'));
    native.currentTime = 100.2;
    await h.clock.tickAsync(301);
    assert.equal(h.evaluate('state.play.metrics.waits'), 0);
    ready = 2;
    native.dispatchEvent(new h.w.Event('waiting'));
    await h.clock.tickAsync(500);
    assert.equal(h.evaluate('state.play.metrics.waits'), 1);
    assert.equal(h.evaluate('playbackSnapshot().playback.waitingMs'), 500);
    native.dispatchEvent(new h.w.Event('pause'));
    await h.clock.tickAsync(10000);
    assert.equal(h.evaluate('playbackSnapshot().playback.waitingMs'), 500, '暂停时间不算网络卡顿');
    native.dispatchEvent(new h.w.Event('waiting'));
    native.dispatchEvent(new h.w.Event('seeking'));
    await h.clock.tickAsync(500);
    assert.equal(h.evaluate('state.play.metrics.waits'), 1);
    native.dispatchEvent(new h.w.Event('waiting'));
    native.dispatchEvent(new h.w.Event('playing'));
    await h.clock.tickAsync(500);
    assert.equal(h.evaluate('state.play.metrics.waits'), 1, '快速恢复的提示事件不计入真实等待');
  } finally {
    h.close();
  }
});
