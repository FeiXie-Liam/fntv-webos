import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { at } from '../scripts/lib/project.mjs';
import { ui } from './ui-harness.mjs';

const srt = '1\n00:00:01,000 --> 00:00:04,000\n合成在线字幕\n';
const track = {
  guid: 'new-subtitle',
  media_guid: 'file',
  title: '合成字幕.srt',
  is_external: 1,
  is_bitmap: 0,
  format: 'srt',
  language: 'zho',
};
const result = {
  lan: 'zh-CN',
  subtitles: [
    {
      filename: '合成片源.2160p.zh.srt',
      format: 'srt',
      source: '合成来源',
      download: 42,
      trim_id: 'synthetic-trim',
    },
  ],
};
const json = (data) =>
  new Response(JSON.stringify({ code: 0, data }), {
    headers: { 'Content-Type': 'application/json' },
  });
function library() {
  const h = ui();
  h.evaluate(`focusFirst=()=>{};`);
  for (const path of ['media-library.js', 'browser.js'])
    h.evaluate(readFileSync(at('apps/tv/' + path), 'utf8'));
  h.evaluate(
    `state.base='https://nas.example.test';state.token='synthetic-nas';localStorage.setItem('fntv.account','synthetic-viewer');hydrateImages=()=>{};`,
  );
  h.w.TextDecoder = TextDecoder;
  h.evaluate(readFileSync(at('apps/tv/viewing.js'), 'utf8'));
  h.evaluate(readFileSync(at('apps/tv/subtitle-library.js'), 'utf8'));
  h.evaluate(`state.play={info:{guid:'item',type:'Episode',item:{title:'合成片源'}},v:{media_guid:'file'},subtitleGuid:'old',videoGuid:'v1',audioGuid:'a1',
    streams:{subtitle_streams:[{guid:'old',media_guid:'file',is_external:true,format:'srt'}],video_streams:[{guid:'v1'}],audio_streams:[{guid:'a1'}]},loaded:true};
    relayConfig={url:'http://relay.example.test',key:'synthetic'};relaySubscription={cancel(){}};$('#shell').hidden=true;$('#player').hidden=false;
    subtitleCues=[{start:1,end:4,text:'原字幕'}];video.currentTime=2;renderSubtitles();`);
  return h;
}
const event = { preventDefault() {} };
const flush = () => new Promise((resolve) => setImmediate(resolve));

test('在线字幕按当前文件与所选语言搜索，确认后才下载到 NAS，成功后切换且不重启视频', async () => {
  const h = library(),
    requests = [];
  let playCalls = 0;
  h.w.fetch = async (raw, options = {}) => {
    const url = new URL(raw);
    requests.push({
      path: url.pathname,
      body: options.body && JSON.parse(options.body),
      headers: options.headers,
    });
    if (url.pathname.endsWith('/subtitle/search')) return json(result);
    if (url.pathname.endsWith('/subtitle/download')) return json(track);
    if (url.pathname.endsWith('/subtitle/dl/new-subtitle')) return new Response(srt);
    throw Error('Unexpected test path: ' + url.pathname);
  };
  h.w.document.querySelector('#video').play = async () => {
    playCalls++;
  };
  try {
    h.evaluate('onlineSubtitlePanel()');
    assert.equal(requests.length, 0);
    const language = h.w.document.querySelector('#onlineSubtitleLanguage');
    language.value = 'en';
    await h.w.document.querySelector('#onlineSubtitleSearch').onsubmit(event);
    assert.deepEqual(requests[0].body, { lan: 'en', media_guid: 'file' });
    assert.equal(requests[0].headers.Authorization, 'synthetic-nas');
    assert.ok(requests[0].headers.authx);
    h.w.document.querySelector('[data-online-subtitle]').click();
    assert.equal(requests.length, 1, '查看结果不应提前下载');
    await h.w.document.querySelector('#downloadOnlineSubtitle').onclick();
    assert.deepEqual(requests[1].body, {
      media_guid: 'file',
      trim_id: 'synthetic-trim',
      sync_download: 1,
    });
    assert.equal(h.evaluate('state.play.subtitleGuid'), 'new-subtitle');
    assert.equal(h.w.document.querySelector('#subtitles').textContent, '合成在线字幕');
    assert.equal(h.evaluate('dialog.hidden'), true);
    assert.equal(h.evaluate('state.play.audioGuid'), 'a1');
    assert.equal(h.evaluate('state.play.videoGuid'), 'v1');
    assert.equal(playCalls, 0);
    assert.equal(h.evaluate(`readViewing('onlineSubtitleLanguage','')`), 'en');
  } finally {
    h.close();
  }
});

test('在线字幕加载失败或返回其他媒体版本时保留原字幕，可刷新及重试', async () => {
  const h = library();
  let wrongFile = false;
  h.w.fetch = async (raw) => {
    const path = new URL(raw).pathname;
    return path.endsWith('/subtitle/download')
      ? json(wrongFile ? { ...track, media_guid: 'other-file' } : track)
      : new Response('invalid subtitle');
  };
  try {
    h.evaluate(`downloadSubtitlePanel({filename:'合成字幕',trim_id:'synthetic'},state.play)`);
    const button = h.w.document.querySelector('#downloadOnlineSubtitle');
    await button.onclick();
    assert.equal(h.evaluate('state.play.subtitleGuid'), 'old');
    assert.equal(h.w.document.querySelector('#subtitles').textContent, '原字幕');
    assert.match(h.w.document.querySelector('#subtitleLibraryStatus').textContent, /已保留原字幕/);
    assert.equal(button.disabled, false);
    assert.ok(h.w.document.querySelector('#downloadRefreshSubtitles'));
    wrongFile = true;
    await button.onclick();
    assert.equal(h.evaluate('state.play.subtitleGuid'), 'old');
    assert.match(h.w.document.querySelector('#subtitleLibraryStatus').textContent, /其他媒体版本/);
  } finally {
    h.close();
  }
});

test('关闭在线字幕面板、换版本和切换账号会取消查询，旧结果不覆盖新页面', async () => {
  const h = library(),
    pending = [];
  h.w.fetch = (url, options) =>
    new Promise((resolve) => pending.push({ resolve, signal: options.signal }));
  try {
    h.evaluate('onlineSubtitlePanel()');
    const form = h.w.document.querySelector('#onlineSubtitleSearch');
    const old = form.onsubmit(event),
      newer = form.onsubmit(event);
    assert.equal(pending[0].signal.aborted, true);
    pending[1].resolve(json(result));
    await newer;
    pending[0].resolve(json({ subtitles: [{ ...result.subtitles[0], filename: '迟到旧结果' }] }));
    await old;
    assert.equal(
      h.w.document.querySelector('#onlineSubtitleResults').textContent.includes('迟到旧结果'),
      false,
    );
    const closing = form.onsubmit(event);
    h.evaluate('closePanel()');
    assert.equal(pending[2].signal.aborted, true);
    pending[2].resolve(json(result));
    await closing;
    assert.equal(h.evaluate('dialog.hidden'), true);
    h.evaluate('onlineSubtitlePanel()');
    const switching = h.w.document.querySelector('#onlineSubtitleSearch').onsubmit(event);
    h.evaluate(`state.play.v={media_guid:'other-version'};cleanupVideo()`);
    assert.equal(pending[3].signal.aborted, true);
    pending[3].resolve(json(result));
    await switching;
    assert.equal(h.w.document.querySelectorAll('[data-online-subtitle]').length, 0);
    h.evaluate('onlineSubtitlePanel()');
    const account = h.w.document.querySelector('#onlineSubtitleSearch').onsubmit(event);
    h.evaluate(`connectionChanged('next-account')`);
    assert.equal(pending[4].signal.aborted, true);
    pending[4].resolve(json(result));
    await account;
    assert.equal(h.w.document.querySelectorAll('[data-online-subtitle]').length, 0);
  } finally {
    h.close();
  }
});

test('取消下载后迟到响应不切换字幕，服务器保存状态可通过刷新恢复', async () => {
  const h = library();
  let complete, signal;
  h.w.fetch = (url, options) =>
    new Promise((resolve) => {
      complete = resolve;
      signal = options.signal;
    });
  try {
    h.evaluate(`downloadSubtitlePanel({filename:'合成字幕',trim_id:'synthetic'},state.play)`);
    const loading = h.w.document.querySelector('#downloadOnlineSubtitle').onclick();
    h.evaluate('subtitlePanel()');
    assert.equal(signal.aborted, true);
    complete(json(track));
    await loading;
    assert.equal(h.evaluate('state.play.subtitleGuid'), 'old');
    assert.equal(h.evaluate('state.play.streams.subtitle_streams.length'), 1);
    assert.ok(h.w.document.querySelector('#refreshSubtitles'));
  } finally {
    h.close();
  }
});

test('NAS 授权目录、子目录与字幕筛选可用，确认后才以 PUT 关联当前文件', async () => {
  const h = library(),
    requests = [];
  h.w.fetch = async (raw, options = {}) => {
    const path = new URL(raw).pathname,
      body = options.body && JSON.parse(options.body);
    requests.push({ path, body, method: options.method });
    if (path.endsWith('/getAppAuthorizedDir'))
      return json({ authDirList: [{ path: '/synthetic', comment: '合成字幕库' }] });
    if (path.endsWith('/server/path'))
      return json(
        body.path === '/synthetic'
          ? [
              { filename: 'Subtitles', is_dir: true },
              { filename: 'movie.mkv', is_dir: false },
              { filename: '..', is_dir: true },
              { filename: '/escape', is_dir: true },
            ]
          : [
              { filename: 'cn.srt', is_dir: false },
              { filename: 'notes.txt', is_dir: false },
            ],
      );
    if (path.endsWith('/subtitle/mark')) return json(track);
    if (path.endsWith('/subtitle/dl/new-subtitle')) return new Response(srt);
    throw Error('Unexpected path');
  };
  try {
    await h.evaluate('nasSubtitlePanel()');
    assert.equal(h.w.document.querySelectorAll('[data-nas-subtitle]').length, 1);
    h.w.document.querySelector('[data-nas-subtitle]').click();
    await flush();
    assert.equal(h.w.document.querySelectorAll('[data-nas-subtitle]').length, 1);
    h.w.document.querySelector('[data-nas-subtitle]').click();
    await flush();
    assert.equal(h.w.document.querySelectorAll('[data-nas-subtitle]').length, 1);
    h.w.document.querySelector('[data-nas-subtitle]').click();
    assert.equal(requests.length, 3);
    await h.w.document.querySelector('#markNasSubtitle').onclick();
    assert.equal(requests[3].method, 'PUT');
    assert.deepEqual(requests[3].body, {
      media_guid: 'file',
      filepaths: ['/synthetic/Subtitles/cn.srt'],
    });
    assert.equal(h.evaluate('state.play.subtitleGuid'), 'new-subtitle');
  } finally {
    h.close();
  }
});

test('NAS 字幕浏览分页有界、上一级回到授权根，不拼接非法文件名', async () => {
  const h = library();
  h.w.fetch = async (raw) =>
    new URL(raw).pathname.endsWith('/getAppAuthorizedDir')
      ? json({ authDirList: [{ path: '/synthetic' }] })
      : json(Array.from({ length: 95 }, (_, i) => ({ filename: `字幕${i}.ass`, isDir: false })));
  try {
    await h.evaluate(`nasSubtitlePanel('/synthetic',[null])`);
    assert.equal(h.w.document.querySelectorAll('[data-nas-subtitle]').length, 30);
    h.w.document.querySelector('#nasSubtitleNext').click();
    await flush();
    assert.match(h.w.document.querySelector('#nasSubtitleBrowser').textContent, /2 \/ 4/);
    h.w.document.querySelector('#nasSubtitleParent').click();
    await flush();
    assert.equal(h.w.document.querySelector('#nasSubtitleParent'), null);
    assert.equal(h.evaluate(`subtitleFilePath('/synthetic/','cn.srt')`), '/synthetic/cn.srt');
    assert.throws(() => h.evaluate(`subtitleFilePath('/synthetic','../escape.srt')`), /路径/);
  } finally {
    h.close();
  }
});

test('刷新只更新字幕，语言和菜单按账号隔离，其他集下载仅在确认后提交一次', async () => {
  const h = library(),
    requests = [];
  h.w.fetch = async (raw, options = {}) => {
    requests.push({ path: new URL(raw).pathname, body: options.body && JSON.parse(options.body) });
    return new URL(raw).pathname.includes('/stream/list/')
      ? json({
          subtitle_streams: [track],
          video_streams: [{ guid: 'do-not-use' }],
          audio_streams: [],
        })
      : json(true);
  };
  try {
    await h.evaluate('refreshSubtitleLibraryPanel()');
    assert.equal(h.evaluate('state.play.streams.video_streams[0].guid'), 'v1');
    assert.equal(h.evaluate('state.play.audioGuid'), 'a1');
    assert.equal(h.evaluate('state.play.subtitleGuid'), 'old');
    h.evaluate(
      `state.play.subtitleGuid='new-subtitle';state.play.streams.subtitle_streams[0].trim_id='synthetic-trim';similarSubtitlePanel()`,
    );
    assert.equal(requests.length, 1);
    const button = h.w.document.querySelector('#similarSubtitleDownload');
    await button.onclick();
    await button.onclick();
    assert.equal(requests.length, 2);
    assert.deepEqual(requests[1].body, { media_guid: 'file', subtitle_guid: 'new-subtitle' });
    assert.match(h.w.document.querySelector('#subtitleLibraryStatus').textContent, /NAS 已接收/);
    h.evaluate(
      `storeViewing('onlineSubtitleLanguage','en');localStorage.setItem('fntv.account','other-account');onlineSubtitlePanel()`,
    );
    assert.equal(h.w.document.querySelector('#onlineSubtitleLanguage').value, 'zh-CN');
  } finally {
    h.close();
  }
});

test('在线结果转义、不支持接口与重复关联给出可恢复提示，下拉菜单保留遥控默认操作', async () => {
  const h = library();
  let mode = 'escape';
  h.w.fetch = async () =>
    mode === 'escape'
      ? json({
          subtitles: [
            {
              filename: '<img src=x onerror=alert(1)>',
              trim_id: 'one',
              Source: '<script>bad</script>',
              format: 'srt',
            },
          ],
        })
      : mode === 'missing'
        ? new Response('not found', { status: 404 })
        : new Response(JSON.stringify({ code: -50, msg: 'already marked' }));
  try {
    h.evaluate('onlineSubtitlePanel()');
    const select = h.w.document.querySelector('#onlineSubtitleLanguage');
    select.focus();
    const arrow = new h.w.KeyboardEvent('keydown', {
      keyCode: 40,
      bubbles: true,
      cancelable: true,
    });
    select.dispatchEvent(arrow);
    assert.equal(arrow.defaultPrevented, false);
    await h.w.document.querySelector('#onlineSubtitleSearch').onsubmit(event);
    assert.equal(h.w.document.querySelector('#onlineSubtitleResults img'), null);
    assert.match(h.w.document.querySelector('#onlineSubtitleResults').textContent, /<img/);
    mode = 'missing';
    await h.w.document.querySelector('#onlineSubtitleSearch').onsubmit(event);
    assert.match(h.w.document.querySelector('#onlineSubtitleResults').textContent, /尚未提供/);
    h.evaluate(`markNasSubtitlePanel({filename:'cn.srt',path:'/synthetic/cn.srt'},state.play)`);
    mode = 'already';
    await h.w.document.querySelector('#markNasSubtitle').onclick();
    assert.match(h.w.document.querySelector('#subtitleLibraryStatus').textContent, /已经关联/);
    assert.ok(h.w.document.querySelector('#markRefreshSubtitles'));
  } finally {
    h.close();
  }
});

test('NAS API 外部取消与自身超时可区分，预先取消不会继续发送新请求', async () => {
  const h = library();
  let seen;
  h.w.fetch = (url, options) => {
    seen = options.signal;
    return new Promise((resolve, reject) => {
      if (options.signal.aborted) reject(new h.w.DOMException('aborted', 'AbortError'));
      else
        options.signal.addEventListener('abort', () =>
          reject(new h.w.DOMException('aborted', 'AbortError')),
        );
    });
  };
  try {
    const controller = new h.w.AbortController();
    h.w.cancelSignal = controller.signal;
    const pending = h.evaluate(
      `api('subtitle/search',{lan:'en',media_guid:'file'},undefined,{signal:window.cancelSignal})`,
    );
    const cancelled = assert.rejects(pending, (error) => error.name === 'AbortError');
    controller.abort();
    await cancelled;
    assert.equal(seen.aborted, true);
    const timeout = h.evaluate(
      `api('subtitle/search',{lan:'en',media_guid:'file'},undefined,{timeout:30})`,
    );
    const timed = assert.rejects(timeout, /服务器响应超时/);
    await h.clock.tickAsync(31);
    await timed;
  } finally {
    h.close();
  }
});

test('同片不同版本的 NAS 外挂可手选和记忆，自动语言选择不擅自跨版本，内嵌仍隔离', async () => {
  const h = library();
  const requests = [];
  h.w.fetch = async (url) => {
    requests.push(new URL(url).pathname);
    return new Response(srt);
  };
  try {
    h.evaluate(`state.play.streams.subtitle_streams.push({guid:'other-version-external',media_guid:'other-file',is_external:1,extra_file:1,language:'zh',format:'srt'},
      {guid:'other-version-embedded',media_guid:'other-file',is_external:0,language:'zh',format:'srt'},
      {guid:'shared-subtitle',is_external:true,language:'eng',format:'srt'});subtitlePanel()`);
    const option = h.w.document.querySelector('[data-sub="other-version-external"]');
    assert.ok(option);
    assert.match(option.textContent, /其他版本外挂/);
    assert.equal(h.w.document.querySelector('[data-sub="other-version-embedded"]'), null);
    assert.ok(h.w.document.querySelector('[data-sub="shared-subtitle"]'));
    assert.notEqual(h.evaluate('chooseSubtitle(state.play)'), 'other-version-external');
    await option.onclick();
    assert.equal(h.evaluate('state.play.subtitleGuid'), 'other-version-external');
    assert.equal(h.w.document.querySelector('#subtitles').textContent, '合成在线字幕');
    assert.deepEqual(requests, ['/v/api/v1/subtitle/dl/other-version-external']);
    assert.equal(h.evaluate('chooseSubtitle(state.play)'), 'other-version-external');
    assert.equal(await h.evaluate(`loadSubtitle('other-version-embedded')`), false);
    assert.equal(requests.length, 1);
    assert.equal(h.evaluate('state.play.subtitleGuid'), 'other-version-external');
    h.evaluate(
      `localStorage.setItem('fntv.account','another-viewer');state.play.subtitleGuid='_no_display_'`,
    );
    assert.notEqual(
      h.evaluate('chooseSubtitle(state.play)'),
      'other-version-external',
      '另一账号不继承手选记忆',
    );
    h.evaluate(`state.play.streams.subtitle_streams=[];subtitlePanel()`);
    assert.equal(h.w.document.querySelector('[data-sub="other-version-external"]'), null);
    assert.equal(
      await h.evaluate(`loadSubtitle('other-version-external')`),
      false,
      '不查询 NAS 未向当前账号返回的字幕 GUID',
    );
    assert.equal(requests.length, 1);
  } finally {
    h.close();
  }
});
