import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { at } from '../scripts/lib/project.mjs';
import { ui } from './ui-harness.mjs';
const require = createRequire(import.meta.url);
const {
  DanmakuClient,
  providerConfig,
  danmakuHeaders,
  normalizeComments,
} = require('../services/media/danmaku.js');

test('弹幕官方签名按路径和时间生成，配置拒绝含凭据地址且不内置密钥', () => {
  const config = providerConfig({
    base: 'https://api.dandanplay.net',
    appId: 'synthetic-id',
    secret: 'synthetic-secret',
  });
  const url = new URL(config.base + '/api/v2/comment/42?withRelated=true');
  const headers = danmakuHeaders(config, url, 1700000000123);
  assert.equal(headers['X-Timestamp'], '1700000000');
  assert.equal(
    headers['X-Signature'],
    createHash('sha256')
      .update('synthetic-id1700000000/api/v2/comment/42synthetic-secret')
      .digest('base64'),
  );
  assert.equal(headers.Authorization, undefined);
  assert.throws(() => providerConfig({ base: 'https://user:pass@example.test/' }), /地址/);
  assert.throws(() => providerConfig({ base: 'https://example.test/?token=secret' }), /地址/);
  assert.throws(() => providerConfig({ base: 'https://api.dandanplay.net' }), /AppId/);
  assert.throws(() => providerConfig({ appId: 'partial' }), /同时/);
  assert.equal(
    providerConfig({ base: 'http://localhost:3456/prefix/' }).base,
    'http://localhost:3456/prefix',
  );
});

test('弹幕标准协议拒绝坏时间、特效脚本与超长文本，排序、去重且有数量上限', () => {
  const comments = normalizeComments([
    { p: '2,5,65280,user', m: '顶部' },
    { p: '1,1,16777215,u', m: '<b>文字</b>' },
    { p: '1.01,1,1,u', m: '<b>文字</b>' },
    { p: '-1,1,0,u', m: '错误' },
    { p: 'NaN,1,0,u', m: '错误' },
    { p: '1,7,0,u', m: '高级脚本' },
    { p: '4,4,999999999,u', m: 'a'.repeat(300) },
  ]);
  assert.equal(comments.length, 3);
  assert.equal(comments[0].text, '<b>文字</b>');
  assert.equal(comments[1].color, '#00ff00');
  assert.equal(comments[2].color, '#ffffff');
  assert.equal(comments[2].text.length, 180);
  assert.equal(
    normalizeComments(Array.from({ length: 51000 }, (_, i) => ({ p: `${i},1,0,u`, m: 'n' + i })))
      .length,
    50000,
  );
});

async function provider(handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    server,
    base: 'http://127.0.0.1:' + server.address().port,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}
test('弹幕 HTTP 链路隔离 NAS 令牌、保留自建路径前缀并缓存，重配置后失效', async () => {
  const incoming = [];
  const h = await provider((req, res) => {
    incoming.push({ url: req.url, headers: req.headers });
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify(
        req.url.includes('/search/')
          ? {
              success: true,
              animes: [
                { animeId: 42, animeTitle: '测试剧', typeDescription: 'TV', episodeCount: 2 },
              ],
            }
          : req.url.includes('/bangumi/')
            ? {
                bangumi: {
                  animeTitle: '测试剧',
                  episodes: [{ episodeId: 43, episodeTitle: '第1话', episodeNumber: '1' }],
                },
              }
            : { comments: [{ p: '1,1,16777215,u', m: '合成弹幕' }] },
      ),
    );
  });
  const client = new DanmakuClient();
  try {
    client.configure({
      base: h.base + '/prefix',
      token: 'must-not-forward',
      appId: 'synthetic',
      secret: 'test-only',
    });
    assert.equal((await client.read('search', { keyword: '测试剧' })).animes[0].id, '42');
    assert.equal((await client.read('episodes', { id: '42' })).episodes[0].id, '43');
    const result = await client.read('comments', { id: '43' });
    assert.equal(result.comments[0].text, '合成弹幕');
    await client.read('comments', { id: '43' });
    assert.equal(incoming.length, 3);
    assert.equal(
      incoming[0].url,
      '/prefix/api/v2/search/anime?keyword=' + encodeURIComponent('测试剧'),
    );
    assert.equal(incoming[2].headers.authorization, undefined);
    assert.equal(incoming[2].headers.cookie, undefined);
    assert.equal(incoming[2].headers['x-appid'], 'synthetic');
    assert.equal(
      incoming[2].headers['x-signature'],
      createHash('sha256')
        .update(
          'synthetic' + incoming[2].headers['x-timestamp'] + '/prefix/api/v2/comment/43test-only',
        )
        .digest('base64'),
    );
    client.configure({ base: h.base + '/prefix' });
    await client.read('comments', { id: '43' });
    assert.equal(incoming.length, 4);
    assert.equal(incoming[3].headers['x-signature'], undefined);
  } finally {
    client.clear();
    await h.close();
  }
});

test('弹幕服务重定向、过大响应、非 JSON 和错误码均可恢复', async () => {
  let kind = 'redirect',
    hit = 0;
  const h = await provider((req, res) => {
    hit++;
    if (kind === 'redirect') {
      res.writeHead(302, { Location: '/elsewhere' });
      res.end();
    } else if (kind === 'large') {
      res.writeHead(200, { 'Content-Length': 16 * 1024 * 1024 + 1 });
      res.end();
    } else
      res.end(
        kind === 'json'
          ? '<html>bad gateway</html>'
          : JSON.stringify({ success: false, errorCode: 401 }),
      );
  });
  const client = new DanmakuClient();
  client.configure({ base: h.base });
  try {
    await assert.rejects(client.read('comments', { id: '1' }), /redirect/);
    assert.equal(hit, 1);
    kind = 'large';
    await assert.rejects(client.read('comments', { id: '1' }), /限制/);
    kind = 'json';
    await assert.rejects(client.read('comments', { id: '1' }), /JSON/);
    kind = 'error';
    await assert.rejects(client.read('comments', { id: '1' }), /拒绝/);
    await assert.rejects(client.read('comments', { id: '../escape' }), /ID/);
  } finally {
    client.clear();
    await h.close();
  }
});

test('弹幕取消和账号清理立刻销毁上游，不接受延迟结果', async () => {
  const requests = [];
  const client = new DanmakuClient((url, options, callback) => {
    const request = new EventEmitter();
    request.end = () => {};
    request.destroy = (error) => {
      request.destroyed = true;
      request.emit('error', error);
    };
    requests.push({ request, callback });
    return request;
  });
  client.configure({ base: 'https://example.test' });
  const controller = new AbortController();
  const first = client.read('comments', { id: '1' }, controller.signal);
  const cancelled = assert.rejects(first, /取消/);
  controller.abort();
  await cancelled;
  assert.equal(requests[0].request.destroyed, true);
  const second = client.read('comments', { id: '2' });
  const cleared = assert.rejects(second, /取消/);
  client.clear();
  await cleared;
  assert.equal(requests[1].request.destroyed, true);
  assert.equal(client.cache.size, 0);
  assert.equal(client.active.size, 0);
});

test('本地弹幕网关需要随机密钥，账号切换会撤销旧密钥与弹幕会话', async () => {
  const serviceRequire = createRequire(new URL('../services/media/service.js', import.meta.url));
  let relay, service, key;
  class FakeService {
    methods = new Map();
    constructor() {
      service = this;
    }
    register(name, method) {
      this.methods.set(name, method);
    }
  }
  const fakeHttp = {
    ...require('node:http'),
    createServer(callback) {
      relay = createServer(callback);
      const listen = relay.listen.bind(relay);
      relay.listen = () => listen(0, '127.0.0.1');
      return relay;
    },
  };
  runInNewContext(readFileSync(at('services/media/service.js'), 'utf8'), {
    require: (name) =>
      name === 'webos-service' ? FakeService : name === 'http' ? fakeHttp : serviceRequire(name),
    URL,
    Buffer,
    setTimeout,
    clearTimeout,
    setImmediate,
  });
  await once(relay, 'listening');
  const base = 'http://127.0.0.1:' + relay.address().port;
  const configure = (token) =>
    service.methods.get('configure')({
      payload: { base: 'https://nas.example.test', token },
      isSubscription: true,
      respond: (value) => {
        key = value.key;
      },
    });
  const upstream = await provider((req, res) => {
    assert.equal(req.headers.authorization, undefined);
    res.end(JSON.stringify({ comments: [{ p: '1,1,16777215,u', m: '网关合成弹幕' }] }));
  });
  try {
    configure('synthetic-account-1');
    assert.equal((await fetch(base + '/local/danmaku?action=comments&id=1&key=wrong')).status, 403);
    let response = await fetch(base + '/local/danmaku/config?key=' + key, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base: upstream.base }),
    });
    assert.equal(response.status, 200);
    response = await fetch(base + '/local/danmaku?action=comments&id=1&key=' + key);
    assert.equal((await response.json()).comments[0].text, '网关合成弹幕');
    const oldKey = key;
    configure('synthetic-account-2');
    assert.equal(
      (await fetch(base + '/local/danmaku?action=comments&id=1&key=' + oldKey)).status,
      403,
    );
    response = await fetch(base + '/local/danmaku?action=comments&id=1&key=' + key);
    assert.equal(response.status, 422);
    assert.match((await response.json()).error, /先配置/);
  } finally {
    service.methods.get('clear')({ respond() {} });
    await upstream.close();
    await new Promise((resolve) => {
      relay.close(resolve);
      relay.closeAllConnections();
    });
  }
});

function canvasMock() {
  let measures = 0;
  const ctx = {
    clearRect() {},
    measureText(text) {
      measures++;
      return { width: text.length * 34 };
    },
    strokeText() {},
    fillText() {},
  };
  return {
    width: 1920,
    height: 1080,
    clientWidth: 1920,
    clientHeight: 1080,
    getContext: () => ctx,
    get measures() {
      return measures;
    },
  };
}
const preferences = {
  fontSize: 34,
  area: 0.5,
  opacity: 0.8,
  speed: 1,
  density: 40,
  modes: [1, 4, 5],
  deduplicate: true,
  colorful: true,
  filters: [],
};
function renderer(comments, prefs = {}) {
  const canvas = canvasMock();
  const Renderer = runInNewContext(
    readFileSync(at('apps/tv/danmaku-renderer.js'), 'utf8') + '\nDanmakuRenderer',
    {},
  );
  return { canvas, engine: new Renderer(canvas, comments, { ...preferences, ...prefs }) };
}
const comment = (time, text, mode = 1) => ({ time, text, mode, color: '#ffffff' });

test('弹幕按原片时钟移动，暂停保持位置，反向跳转与远距定位恢复正确时间窗', () => {
  const { engine } = renderer([
    comment(1, '滚动'),
    comment(1, '顶部', 5),
    comment(1, '底部', 4),
    comment(100, '远处'),
  ]);
  const first = engine.draw(2),
    paused = engine.draw(2);
  assert.equal(first[0].x, paused[0].x);
  assert.ok(engine.draw(2.5)[0].x < first[0].x);
  assert.equal(engine.draw(2)[0].x, first[0].x);
  assert.equal(engine.draw(50).length, 0);
  assert.equal(engine.draw(101)[0].text, '远处');
  assert.equal(engine.draw(109).length, 0);
  assert.equal(engine.draw(2).length, 3);
  assert.equal(engine.draw(-0.5).length, 0, '正偏移或跳回片头不应提前显示零秒弹幕');
  assert.equal(engine.visible.length, 0);
});

test('弹幕滚动轨道不会追尾，低显示区域与大字号仍可显示三种类型', () => {
  const list = Array.from({ length: 200 }, (_, i) =>
    comment(i / 10, (i % 4 ? '短' : '长'.repeat(30)) + i),
  );
  const { engine } = renderer(list, { modes: [1], area: 0.25, density: 60 });
  for (let time = 0; time < 25; time += 0.1) {
    const positions = engine.draw(time);
    for (const a of positions)
      for (const b of positions) {
        if (a === b || a.lane !== b.lane || a.time >= b.time) continue;
        assert.ok(a.x + a.width + 30 <= b.x + 0.01, '同轨道弹幕应保留间距');
      }
    assert.ok(positions.every((p) => p.y + 34 <= 1080 * 0.25));
  }
  const compact = renderer([comment(1, '滚动'), comment(1, '顶部', 5), comment(1, '底部', 4)], {
    fontSize: 50,
    area: 0.25,
  });
  assert.equal(compact.engine.draw(2).length, 3);
});

test('弹幕过滤、去重、密度与高密度跳转均有界，不影响字幕安全区', () => {
  const list = [
    comment(1, '屏蔽词内容'),
    comment(1, '重复'),
    comment(1.2, '重复'),
    ...Array.from({ length: 50000 }, (_, i) => comment(2 + i / 10000, '合成' + i)),
  ];
  const { engine, canvas } = renderer(list, { filters: ['屏蔽词'], density: 20, area: 0.75 });
  const early = engine.draw(1.5);
  assert.equal(early.length, 1);
  assert.equal(early[0].text, '重复');
  const dense = engine.draw(5);
  assert.ok(dense.length <= 20);
  assert.ok(dense.every((p) => p.y + 34 < 1080 * 0.75));
  assert.ok(canvas.measures < 650, '远距 seek 不应对全部弹幕测量文字');
  engine.dispose();
  assert.equal(engine.visible.length, 0);
});

function frontend() {
  const h = ui();
  h.w.HTMLCanvasElement.prototype.getContext = () => canvasMock().getContext();
  h.evaluate(`state.base='https://nas.example.test';state.token='synthetic-nas'`);
  h.evaluate(readFileSync(at('apps/tv/viewing.js'), 'utf8'));
  h.evaluate(`state.base='https://nas.example.test';state.token='synthetic-nas';
    state.play={info:{guid:'ep',type:'Episode',parent_guid:'season',item:{tv_title:'测试剧',title:'第一集',episode_number:1}},
      v:{media_guid:'file'},streams:{audio_streams:[]},loaded:true};
    $('#player').hidden=false;$('#playingTitle').textContent='测试剧 第一集';
    configureRelay=async()=>{relayConfig={url:'http://relay.example.test',key:'synthetic-key'};relaySubscription={cancel(){}}};
    loadPlayback=async()=>{};`);
  for (const path of ['danmaku-renderer.js', 'danmaku.js'])
    h.evaluate(readFileSync(at('apps/tv/' + path), 'utf8'));
  return h;
}
const response = (value) => ({ ok: true, json: async () => value });

test('弹幕默认不访问网络；起播不等待弹幕，退出时取消未完成下载', async () => {
  const h = frontend();
  let hits = 0,
    started;
  const incoming = new Promise((resolve) => {
    started = resolve;
  });
  h.w.fetch = async (url, options) => {
    hits++;
    if (url.includes('/config')) return response({ configured: true });
    started(options.signal);
    return new Promise((resolve, reject) =>
      options.signal.addEventListener('abort', () => reject(Error('cancelled'))),
    );
  };
  try {
    await h.evaluate('loadPlayback(0)');
    assert.equal(hits, 0);
    h.evaluate(
      `storeViewing('danmaku',{enabled:true});storeViewing(danmakuMapKey(state.play),{provider:danmakuDefaults.base,episodeId:'42',title:'测试剧',episodeTitle:'第一集'})`,
    );
    await h.evaluate('loadPlayback(0)');
    const signal = await incoming;
    assert.equal(signal.aborted, false);
    h.evaluate('cleanupVideo()');
    assert.equal(signal.aborted, true);
    assert.equal(h.evaluate('danmakuRun'), null);
    assert.equal(h.w.document.querySelector('#danmakuCanvas').hidden, true);
  } finally {
    h.close();
  }
});

test('弹幕只沿用用户确认的同季、同服务、明确集数，拒绝特典和歧义', async () => {
  const h = frontend();
  try {
    assert.equal(await h.evaluate('resolveDanmakuMapping(state.play)'), null);
    h.evaluate(`storeViewing(danmakuSeasonKey(state.play),{provider:danmakuDefaults.base,animeId:'42',title:'测试剧'});
      danmakuQuery=async()=>({episodes:[{id:'sp',number:'SP1'},{id:'one',number:'1',title:'第一集'}]})`);
    assert.equal((await h.evaluate('resolveDanmakuMapping(state.play)')).episodeId, 'one');
    h.evaluate(`state.play.info.item.episode_number=2`);
    assert.equal(await h.evaluate('resolveDanmakuMapping(state.play)'), null);
    assert.equal(h.evaluate(`danmakuExactEpisode([{number:'1'},{number:'01'}],1)`), null);
    h.evaluate(`state.play.info.parent_guid='other-season'`);
    assert.equal(await h.evaluate('resolveDanmakuMapping(state.play)'), null);
    h.evaluate(
      `state.play.info.parent_guid='season';storeViewing('danmaku',{base:'https://other.example.test'})`,
    );
    assert.equal(await h.evaluate('resolveDanmakuMapping(state.play)'), null);
  } finally {
    h.close();
  }
});

test('弹幕搜索、分集选择与遥控菜单可用，旧搜索不覆盖新结果，离开面板取消查询', async () => {
  const h = frontend();
  const requests = [];
  h.w.fetch = async (url, options) => {
    if (url.includes('/config')) return response({});
    if (url.includes('action=episodes'))
      return response({ episodes: [{ id: '43', number: '1', title: '第1话' }], title: '测试剧' });
    if (url.includes('action=comments')) return response({ comments: [comment(1, '合成弹幕')] });
    return new Promise((resolve) => requests.push({ resolve, signal: options.signal }));
  };
  try {
    h.evaluate(`storeViewing('danmaku',{enabled:true});danmakuSearchPanel()`);
    const form = h.w.document.querySelector('#danmakuSearchForm');
    const first = form.onsubmit({ preventDefault() {} });
    await new Promise((resolve) => setImmediate(resolve));
    const second = form.onsubmit({ preventDefault() {} });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(requests[0].signal.aborted, true);
    requests[1].resolve(
      response({ animes: [{ id: '42', title: '新结果', type: 'TV', count: 1 }] }),
    );
    await second;
    requests[0].resolve(
      response({ animes: [{ id: 'old', title: '旧结果', type: 'TV', count: 1 }] }),
    );
    await first;
    assert.ok(h.w.document.querySelector('#danmakuResults').textContent.includes('新结果'));
    assert.equal(
      h.w.document.querySelector('#danmakuResults').textContent.includes('旧结果'),
      false,
    );
    h.w.document.querySelector('[data-danmaku-anime]').click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(
      h.w.document.activeElement.dataset.danmakuEpisode,
      '0',
      h.w.document.querySelector('#playerDialog').innerHTML,
    );
    h.w.document.querySelector('#danmakuRememberSeason').value = 'yes';
    h.w.document.querySelector('[data-danmaku-episode]').click();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(h.evaluate(`readViewing(danmakuMapKey(state.play),null).episodeId`), '43');
    assert.equal(h.evaluate(`readViewing(danmakuSeasonKey(state.play),null).animeId`), '42');
    assert.equal(h.evaluate('danmakuRun.mapping.title'), '新结果');
    h.evaluate('danmakuPanel()');
    const select = h.w.document.querySelector('[data-danmaku="area"]');
    select.focus();
    const key = new h.w.KeyboardEvent('keydown', { keyCode: 40, bubbles: true, cancelable: true });
    select.dispatchEvent(key);
    assert.equal(key.defaultPrevented, true);
    key;
    select.value = '0.25';
    select.dispatchEvent(new h.w.Event('change'));
    assert.equal(h.evaluate('danmakuRun.renderer.preferences.area'), 0.25);
    h.evaluate('danmakuSearchPanel()');
    const pending = h.w.document
      .querySelector('#danmakuSearchForm')
      .onsubmit({ preventDefault() {} });
    await new Promise((resolve) => setImmediate(resolve));
    const last = requests.at(-1);
    h.evaluate('closePanel()');
    assert.equal(last.signal.aborted, true);
    last.resolve(response({ animes: [] }));
    await pending;
    assert.equal(h.evaluate('dialog.hidden'), true);
  } finally {
    h.evaluate('stopDanmaku()');
    h.close();
  }
});

test('弹幕会话密钥不写入电视存储，切换账号清除凭据及异步结果', async () => {
  const h = frontend();
  let complete;
  h.w.fetch = async (url) => {
    if (url.includes('/config')) return response({});
    return new Promise((resolve) => {
      complete = resolve;
    });
  };
  try {
    h.evaluate(`storeViewing('danmaku',{enabled:true});danmakuSession={appId:'synthetic-id',secret:'session-only-secret'};
      window.pending=startDanmaku(state.play,{episodeId:'1',title:'旧影片',episodeTitle:'第一集'})`);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(JSON.stringify(h.w.localStorage).includes('session-only-secret'), false);
    h.evaluate(`connectionChanged('other-account')`);
    complete(response({ comments: [comment(1, '旧结果')] }));
    await h.w.pending;
    assert.equal(h.evaluate('danmakuRun'), null);
    assert.equal(h.evaluate('danmakuSession.secret'), '');
    assert.equal(h.w.document.querySelector('#danmakuCanvas').hidden, true);
  } finally {
    h.close();
  }
});
