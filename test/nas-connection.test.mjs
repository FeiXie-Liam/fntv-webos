import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { at } from '../scripts/lib/project.mjs';
import { ui } from './ui-harness.mjs';
const require = createRequire(new URL('../services/media/service.js', import.meta.url));
const { NasConnection, normalizeNasAddress, nasAddress } = require('./nas-connection');

async function server(handler) {
  const instance = http.createServer(handler);
  instance.listen(0, '127.0.0.1');
  await once(instance, 'listening');
  return {
    instance,
    base: 'http://127.0.0.1:' + instance.address().port,
    close: () =>
      new Promise((resolve) => {
        instance.close(resolve);
        instance.closeAllConnections();
      }),
  };
}
async function serviceHarness() {
  let instance, handlers;
  class FakeService {
    constructor() {
      handlers = new Map();
    }
    register(name, callback) {
      handlers.set(name, callback);
    }
  }
  const fakeHttp = {
    ...http,
    createServer(callback) {
      instance = http.createServer(callback);
      const listen = instance.listen.bind(instance);
      instance.listen = () => listen(0, '127.0.0.1');
      return instance;
    },
  };
  runInNewContext(readFileSync(at('services/media/service.js'), 'utf8'), {
    require: (name) =>
      name === 'http' ? fakeHttp : name === 'webos-service' ? FakeService : require(name),
    URL,
    Buffer,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    setImmediate,
  });
  await once(instance, 'listening');
  const base = 'http://127.0.0.1:' + instance.address().port;
  const call = (name, payload = {}) =>
    new Promise((resolve) =>
      handlers.get(name)({
        payload,
        isSubscription: false,
        respond: (result) => resolve({ ...result, ...(result.url ? { url: base } : {}) }),
      }),
    );
  return {
    base,
    call,
    async close() {
      await call('clear');
      await new Promise((resolve) => {
        instance.close(resolve);
        instance.closeAllConnections();
      });
    },
  };
}
const json = (data) =>
  new Response(JSON.stringify({ code: 0, data }), {
    headers: { 'Content-Type': 'application/json' },
  });

test('FN ID / 门户地址规范为中继主机，保留普通代理前缀，拒绝伪造主机与非法地址', () => {
  assert.equal(normalizeNasAddress('example1'), 'https://example1.fnos.net');
  assert.equal(normalizeNasAddress('https://5ddd.com/example1/'), 'https://example1.fnos.net');
  assert.equal(normalizeNasAddress('fnos.net/example1'), 'https://example1.fnos.net');
  assert.equal(normalizeNasAddress('Example-one'), 'https://example-one.fnos.net');
  assert.equal(normalizeNasAddress('https://example1.5ddd.com'), 'https://example1.5ddd.com');
  assert.equal(
    normalizeNasAddress('https://nas.example.test/prefix/'),
    'https://nas.example.test/prefix',
  );
  assert.equal(
    nasAddress('https://nas.example.test/prefix', '/v/api/v1/user/info').href,
    'https://nas.example.test/prefix/v/api/v1/user/info',
  );
  assert.throws(() => normalizeNasAddress('ftp://example.test'), /HTTP/);
  assert.throws(() => normalizeNasAddress('https://user:pass@example.test'), /地址/);
  assert.throws(() => normalizeNasAddress('https://5ddd.com'), /FN ID/);
  assert.throws(() => normalizeNasAddress('http://example1.5ddd.com'), /HTTPS/);
  const fake = new NasConnection('https://5ddd.com.evil.example/');
  assert.equal(fake.headers().Cookie, undefined);
  assert.equal(new NasConnection('https://example1.5ddd.com').headers().Cookie, 'mode=relay');
  assert.throws(() => nasAddress('https://nas.example.test/prefix', '/v/../../outside'), /范围/);
});

test('访问码仅在验证时以 UTF-8 Base64 发送，后续只用网关 Cookie，排除媒体登录 Cookie', async () => {
  let seen;
  const nas = await server((req, res) => {
    seen = req.headers;
    assert.equal(req.url, '/access_code_verify');
    res.writeHead(204, {
      'Set-Cookie': [
        'Trim-MC-token=must-not-copy; Path=/',
        'mode=wrong; Path=/',
        'os-access-code=synthetic-grant; Path=/; Max-Age=600',
      ],
    });
    res.end();
  });
  const connection = new NasConnection(nas.base + '/prefix');
  try {
    await connection.verifyAccessCode('访问码-test');
    assert.equal(seen['x-access-code'], Buffer.from('访问码-test').toString('base64'));
    assert.equal(seen['x-access-source'], 'web');
    assert.equal(seen.authorization, undefined);
    assert.equal(connection.headers().Cookie, 'os-access-code=synthetic-grant');
    assert.equal(connection.headers()['x-access-code'], undefined);
    assert.equal(connection.base, nas.base + '/prefix');
    connection.expires = Date.now() - 1;
    assert.equal(connection.headers().Cookie, undefined);
    connection.close();
    assert.equal(connection.grant, '');
  } finally {
    connection.close();
    await nas.close();
  }
});

test('访问码验证可跟随同主机端口跳转但不转发旧端口 Cookie，拒绝跨主机与错误码', async () => {
  let cookie,
    redirect = true;
  const final = await server((req, res) => {
    cookie = req.headers.cookie;
    res.writeHead(204, { 'Set-Cookie': 'os-access-code=final-grant; Path=/' });
    res.end();
  });
  const first = await server((req, res) => {
    if (redirect)
      res.writeHead(302, {
        Location: final.base + '/access_code_verify',
        'Set-Cookie': 'os-access-code=first-grant; Path=/',
      });
    else res.writeHead(403);
    res.end();
  });
  const connection = new NasConnection(first.base);
  try {
    await connection.verifyAccessCode('synthetic');
    assert.equal(connection.base, final.base);
    assert.equal(cookie, undefined);
    assert.equal(connection.grant, 'os-access-code=final-grant');
    redirect = false;
    const denied = new NasConnection(first.base);
    await assert.rejects(denied.verifyAccessCode('bad'), /访问码错误/);
    assert.equal(denied.grant, '');
    denied.close();
  } finally {
    connection.close();
    await Promise.all([first.close(), final.close()]);
  }
  const hostile = await server((req, res) => {
    res.writeHead(302, { Location: 'http://different.example.test/access_code_verify' });
    res.end();
  });
  const restricted = new NasConnection(hostile.base);
  try {
    await assert.rejects(restricted.verifyAccessCode('test'), /其他主机/);
  } finally {
    restricted.close();
    await hostile.close();
  }
});

test('完整本地网关共享 API / 图片 / Range 会话，保留前缀、请求体与签名，清理后令牌失效', async () => {
  const requests = [];
  const nas = await server(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk.toString();
    requests.push({ path: req.url, headers: req.headers, body });
    if (req.url === '/access_code_verify') {
      res.writeHead(204, { 'Set-Cookie': 'os-access-code=grant; Path=/' });
      res.end();
      return;
    }
    if (req.url.includes('/media/range/')) {
      res.writeHead(206, { 'Content-Range': 'bytes 0-3/4' });
      res.end('data');
      return;
    }
    if (req.url.includes('/sys/img/')) {
      res.setHeader('Content-Type', 'image/png');
      res.end(Buffer.from([1, 2, 3]));
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ code: 0, data: { token: 'synthetic-media' } }));
  });
  const h = await serviceHarness();
  try {
    const session = await h.call('prepareConnection', {
      base: nas.base + '/prefix',
      accessCode: 'test',
    });
    assert.equal(session.returnValue, true);
    let response = await fetch(
      h.base + '/connection/v/api/v2/user/loginByPassword?session=' + session.session,
      {
        method: 'POST',
        headers: {
          Authorization: '',
          authx: 'synthetic-signature',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ username: 'synthetic', password: 'synthetic-hash' }),
      },
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.token, 'synthetic-media');
    assert.equal(requests[1].path, '/prefix/v/api/v2/user/loginByPassword');
    assert.equal(requests[1].headers.authx, 'synthetic-signature');
    assert.equal(JSON.parse(requests[1].body).password, 'synthetic-hash');
    assert.equal(requests[1].headers.cookie, 'os-access-code=grant');
    response = await fetch(
      h.base + '/connection/v/api/v1/sys/img/poster.png?w=100&session=' + session.session,
      { headers: { Authorization: 'synthetic-media' } },
    );
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.equal((await response.arrayBuffer()).byteLength, 3);
    assert.equal(requests[2].path, '/prefix/v/api/v1/sys/img/poster.png?w=100');
    const configured = await h.call('configure', {
      base: session.base,
      token: 'synthetic-media',
      session: session.session,
    });
    response = await fetch(h.base + '/v/api/v1/media/range/file?key=' + configured.key, {
      headers: { Range: 'bytes=0-3' },
    });
    assert.equal(await response.text(), 'data');
    assert.equal(requests[3].headers.cookie, 'os-access-code=grant');
    assert.equal(requests[3].headers.authorization, 'synthetic-media');
    assert.equal(requests[3].headers.range, 'bytes=0-3');
    await h.call('releaseConnections');
    assert.equal(
      (await fetch(h.base + '/connection/v/api/v1/user/info?session=' + session.session)).status,
      403,
    );
    assert.equal(
      (await fetch(h.base + '/v/api/v1/media/range/file?key=' + configured.key)).status,
      403,
    );
  } finally {
    await h.close();
    await nas.close();
  }
});

test('API 不跟随重定向，不把 NAS 密码发到跨站；媒体 302 保留 Range 并移除 Cookie 和令牌', async () => {
  let leaks = 0,
    cdnHeaders;
  const cdn = await server((req, res) => {
    leaks++;
    cdnHeaders = req.headers;
    res.writeHead(206);
    res.end('cdn');
  });
  const nas = await server((req, res) => {
    res.writeHead(302, { Location: cdn.base + '/file?signature=ok' });
    res.end();
  });
  const h = await serviceHarness();
  try {
    const session = await h.call('prepareConnection', { base: nas.base });
    const response = await fetch(
      h.base + '/connection/v/api/v2/user/loginByPassword?session=' + session.session,
      {
        method: 'POST',
        headers: { Authorization: 'nas-token' },
        body: '{"password":"must-not-leak"}',
      },
    );
    assert.equal(response.status, 422);
    assert.equal(leaks, 0);
    const conn = new NasConnection(nas.base);
    conn.grant = 'os-access-code=secret';
    const media = await new Promise((resolve, reject) => {
      const request = conn.request(
        '/v/api/v1/media/range/file',
        { headers: { Authorization: 'secret', Range: 'bytes=0-2' } },
        async (incoming) => {
          try {
            let text = '';
            for await (const chunk of incoming) text += chunk;
            resolve(text);
          } catch (error) {
            reject(error);
          }
        },
      );
      request.on('error', reject);
      request.end();
    });
    assert.equal(media, 'cdn');
    assert.equal(cdnHeaders.cookie, undefined);
    assert.equal(cdnHeaders.authorization, undefined);
    assert.equal(cdnHeaders.range, 'bytes=0-2');
    conn.close();
  } finally {
    await h.close();
    await Promise.all([nas.close(), cdn.close()]);
  }
});

test('网关 HTML、无效路径和异常配置给出恢复提示；候选会话失败不清理已有会话', async () => {
  const nas = await server((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<html>gate</html>');
  });
  const h = await serviceHarness();
  try {
    const session = await h.call('prepareConnection', { base: nas.base });
    const bad = await h.call('prepareConnection', { base: 'ftp://invalid.test' });
    assert.equal(bad.returnValue, false);
    let response = await fetch(
      h.base + '/connection/v/api/v1/user/info?session=' + session.session,
    );
    assert.equal((await response.json()).errorCode, 'ACCESS_CODE_REQUIRED');
    response = await fetch(h.base + '/connection/private?session=' + session.session);
    assert.equal(response.status, 422);
    assert.equal(
      (await h.call('configure', { base: nas.base, token: 'synthetic', session: session.session }))
        .returnValue,
      true,
    );
    await h.call('discardConnection', { session: session.session });
    assert.equal(
      (await fetch(h.base + '/connection/v/api/v1/user/info?session=' + session.session)).status,
      403,
    );
  } finally {
    await h.close();
    await nas.close();
  }
});

function client() {
  const h = ui();
  h.evaluate('focusFirst=()=>{}');
  h.evaluate(readFileSync(at('apps/tv/nas-connection.js'), 'utf8'));
  for (const path of ['media-library.js', 'browser.js'])
    h.evaluate(readFileSync(at('apps/tv/' + path), 'utf8'));
  h.evaluate(`state.base='https://nas.example.test';state.token='old-synthetic';`);
  h.evaluate(readFileSync(at('apps/tv/viewing.js'), 'utf8'));
  h.evaluate(readFileSync(at('apps/tv/connection-ui.js'), 'utf8'));
  return h;
}

test('首次登录允许直接填写 FN ID，通过新中继完成登录且局域网结果不会覆盖输入', async () => {
  const h = client(),
    calls = [],
    requests = [];
  let finishDiscovery;
  h.w.rpc = async (method, payload) => {
    calls.push({ method, payload });
    if (method === 'discoverServers')
      return new Promise((resolve) => {
        finishDiscovery = resolve;
      });
    if (method === 'prepareConnection')
      return {
        base: normalizeNasAddress(payload.base),
        session: 'relay-session',
        url: 'http://local.example.test',
      };
    return {};
  };
  h.w.fetch = async (url, options) => {
    requests.push({ url, options });
    return json({ token: 'test-token' });
  };
  try {
    h.evaluate(`state.base='';state.token='';serviceCall=window.rpc;route=async()=>{};login();
      $('#server').value='demo-nas';$('#username').value='viewer';$('#password').value='example-password'`);
    finishDiscovery({ servers: ['http://discovery.example.test:5666'] });
    await h.clock.tickAsync(1);
    const form = h.w.document.querySelector('#login');
    assert.equal(form.checkValidity(), true);
    assert.equal(h.evaluate("$('#server').value"), 'demo-nas');
    assert.equal(h.evaluate("$('.loginSources .discoveredServers').childElementCount"), 1);
    await form.onsubmit({ preventDefault() {} });
    assert.equal(calls.find((c) => c.method === 'prepareConnection').payload.base, 'demo-nas');
    assert.equal(requests.length, 1);
    assert.equal(new URL(requests[0].url).pathname, '/connection/v/api/v2/user/loginByPassword');
    assert.equal(h.evaluate('state.base'), 'https://demo-nas.fnos.net');
    assert.equal(h.evaluate('state.token'), 'test-token');
    assert.equal(h.evaluate("$('#password').value"), '');
    assert.equal(
      JSON.stringify([requests, calls, h.w.localStorage]).includes('example-password'),
      false,
    );
  } finally {
    h.close();
  }
});

test('前端复用连接、逻辑路径签名与请求取消；普通 NAS 保持原请求路径', async () => {
  const h = client(),
    calls = [],
    sent = [];
  h.w.rpc = async (method, payload) => {
    calls.push({ method, payload });
    return {
      base: 'https://nas.example.test/prefix',
      session: 'synthetic-session',
      url: 'http://local.example.test',
    };
  };
  h.w.fetch = async (url, options) => {
    sent.push({ url, options });
    return json({ guid: 'synthetic-user' });
  };
  try {
    h.evaluate('serviceCall=window.rpc');
    await h.evaluate(
      `Promise.all([api('user/info',undefined,undefined,{base:'https://nas.example.test/prefix'}),api('item/detail',{},undefined,{base:'https://nas.example.test/prefix'})])`,
    );
    assert.equal(calls.length, 1);
    assert.ok(
      sent.every((entry) => entry.url.startsWith('http://local.example.test/connection/v/api/')),
    );
    assert.ok(sent[0].options.headers.authx);
    await h.evaluate(`api('user/info')`);
    assert.equal(sent[2].url, 'https://nas.example.test/v/api/v1/user/info');
    h.evaluate('clearNasClientSessions()');
    const aborted = new h.w.AbortController();
    aborted.abort();
    h.w.aborted = aborted.signal;
    await assert.rejects(
      h.evaluate(
        `fetchNas('https://nas.example.test/prefix/v/api/v1/user/info',{signal:window.aborted},{base:'https://nas.example.test/prefix'})`,
      ),
      (error) => error.name === 'AbortError',
    );
    assert.equal(sent.length, 3);
  } finally {
    h.close();
  }
});

test('访问码登录提交前不改当前连接，失败保留原会话；成功只保存令牌与地址，清空密码和访问码', async () => {
  const h = client(),
    calls = [];
  let failLogin = true;
  h.w.rpc = async (method, payload) => {
    calls.push({ method, payload });
    return {
      base: 'https://new.example.test/prefix',
      session: 'new-session',
      url: 'http://local.example.test',
    };
  };
  h.w.fetch = async () =>
    failLogin
      ? new Response(JSON.stringify({ code: -15, msg: 'credentials rejected' }))
      : json({ token: 'new-token' });
  try {
    h.evaluate(`serviceCall=window.rpc;route=async()=>{};login();$('#server').value='https://new.example.test/prefix';$('#username').value='new-user';$('#password').value='synthetic-password';$('#nasAccessCode').value='session-only-code';
      nasSessionCache.set(state.base,Promise.resolve({session:'old-session'}));fail=()=>{}`);
    const form = h.w.document.querySelector('#login');
    await form.onsubmit({ preventDefault() {} });
    assert.equal(h.evaluate('state.base'), 'https://nas.example.test');
    assert.equal(h.evaluate('state.token'), 'old-synthetic');
    assert.equal((await h.evaluate('nasSessionCache.get(state.base)')).session, 'old-session');
    const candidate = calls.find((c) => c.method === 'prepareConnection');
    assert.equal(candidate.payload.accessCode, 'session-only-code');
    assert.equal(candidate.payload.preserve, 'old-session');
    assert.deepEqual(Object.keys(calls.find((c) => c.method === 'discoverServers').payload), [
      'saved',
    ]);
    assert.ok(calls.some((entry) => entry.method === 'discardConnection'));
    failLogin = false;
    await form.onsubmit({ preventDefault() {} });
    assert.equal(h.evaluate('state.token'), 'new-token');
    assert.equal(h.evaluate('state.base'), 'https://new.example.test/prefix');
    assert.equal(h.w.document.querySelector('#password').value, '');
    assert.equal(h.w.document.querySelector('#nasAccessCode').value, '');
    assert.equal(JSON.stringify(h.w.localStorage).includes('session-only-code'), false);
    assert.equal(JSON.stringify(h.w.localStorage).includes('synthetic-password'), false);
    assert.ok(
      calls.some(
        (entry) => entry.method === 'releaseConnections' && entry.payload.keep === 'new-session',
      ),
    );
  } finally {
    h.close();
  }
});

test('FN ID 起播预热和解码器共用准备中的会话与转发订阅', async () => {
  const h = client();
  const calls = [];
  let finish;
  h.w.rpc = async (method, payload) => {
    calls.push({ method, payload });
    if (method === 'prepareConnection')
      return new Promise((resolve) => {
        finish = resolve;
      });
    return { url: 'http://local.example.test', key: 'test' };
  };
  try {
    const joined = h.evaluate(
      `serviceCall=window.rpc;state.base='https://demo-nas.fnos.net';Promise.all([configureRelay(),configureRelay()])`,
    );
    assert.equal(calls.length, 1);
    finish({
      base: 'https://demo-nas.fnos.net',
      session: 'shared',
      url: 'http://local.example.test',
    });
    const [warm, load] = await joined;
    assert.equal(warm, load);
    assert.equal(h.evaluate('relayConfig'), warm);
    assert.deepEqual(
      calls.map((c) => c.method),
      ['prepareConnection', 'configure'],
    );
    assert.equal(calls[1].payload.session, 'shared');
  } finally {
    h.close();
  }
});

test('切换账号清理前端会话与旧转发订阅，旧请求不能配置成新账号，媒体配置使用同一会话', async () => {
  const h = client();
  let finish,
    cancelled = 0;
  h.w.calls = [];
  h.w.rpc = (method, payload) => {
    h.w.calls.push({ method, payload });
    if (method === 'prepareConnection')
      return new Promise((resolve) => {
        finish = resolve;
      });
    return Promise.resolve({
      returnValue: true,
      url: 'http://local.example.test',
      key: 'synthetic',
    });
  };
  try {
    h.evaluate(
      `serviceCall=window.rpc;state.base='https://nas.example.test/prefix';window.pending=configureRelay()`,
    );
    const rejected = assert.rejects(h.w.pending, /连接已切换/);
    h.w.cancelled = () => {
      cancelled++;
    };
    h.evaluate(
      `relaySubscription={cancel:window.cancelled};state.token='next-account';connectionChanged('new-user')`,
    );
    finish({
      base: 'https://nas.example.test/prefix',
      session: 'late-old-session',
      url: 'http://local.example.test',
    });
    await rejected;
    assert.equal(cancelled, 1);
    assert.equal(h.w.calls.filter((entry) => entry.method === 'configure').length, 0);
    h.evaluate(`nasSessionCache.set(state.base,Promise.resolve({session:'current-session'}))`);
    await h.evaluate('configureRelay()');
    const configure = h.w.calls.find((entry) => entry.method === 'configure');
    assert.equal(configure.payload.session, 'current-session');
    assert.equal(configure.payload.token, 'next-account');
  } finally {
    h.close();
  }
});

test('连接订阅保持服务生命周期且独立于播放器，清理账号时取消订阅', async () => {
  const h = client();
  let cancelled = 0,
    options;
  h.w.webOS.service.request = (endpoint, input) => {
    options = input;
    queueMicrotask(() =>
      input.onSuccess({
        returnValue: true,
        base: 'https://nas.example.test/prefix',
        session: 'synthetic',
        url: 'http://local.example.test',
      }),
    );
    return {
      cancel() {
        cancelled++;
      },
    };
  };
  try {
    const session = await h.evaluate(`getNasSession('https://nas.example.test/prefix')`);
    assert.equal(options.subscribe, true);
    assert.equal(h.evaluate('relaySubscription'), null);
    assert.equal(typeof session.cancelSubscription, 'function');
    h.evaluate('clearNasClientSessions()');
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(cancelled, 1);
  } finally {
    h.close();
  }
});

test('关闭网关客户端会立刻取消正在读取的上游响应', async () => {
  let started, closed;
  const incoming = new Promise((resolve) => {
      started = resolve;
    }),
    ending = new Promise((resolve) => {
      closed = resolve;
    });
  const nas = await server((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{"code":0,');
    res.on('close', closed);
    started();
  });
  const h = await serviceHarness();
  try {
    const session = await h.call('prepareConnection', { base: nas.base });
    const controller = new AbortController();
    const response = fetch(h.base + '/connection/v/api/v1/user/info?session=' + session.session, {
      signal: controller.signal,
    });
    const rejected = assert.rejects(response, /abort/i);
    await incoming;
    controller.abort();
    await rejected;
    let timer;
    try {
      await Promise.race([
        ending,
        new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(Error('upstream not cancelled')), 1000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  } finally {
    await h.close();
    await nas.close();
  }
});

test('候选连接缓存有上限，保留当前工作会话，淘汰后拒绝旧密钥', async () => {
  const h = await serviceHarness();
  try {
    const first = await h.call('prepareConnection', { base: 'https://nas.example.test/prefix' });
    const second = await h.call('prepareConnection', { base: 'https://nas.example.test/prefix' });
    for (let i = 0; i < 4; i++)
      await h.call('prepareConnection', {
        base: 'https://nas.example.test/prefix',
        preserve: first.session,
      });
    assert.equal(
      (await fetch(h.base + '/connection/v/api/v1/user/info?session=' + second.session)).status,
      403,
    );
    assert.equal(
      (await h.call('configure', { base: first.base, token: 'synthetic', session: first.session }))
        .returnValue,
      true,
    );
  } finally {
    await h.close();
  }
});

test('恢复访问码连接仅验证原 NAS 的已存令牌，不要求重新输入密码或发送到新地址', async () => {
  const h = client(),
    sent = [],
    calls = [];
  h.w.rpc = async (method, payload) => {
    calls.push({ method, payload });
    return {
      base: 'https://nas.example.test/prefix',
      session: 'recovered',
      url: 'http://local.example.test',
    };
  };
  h.w.fetch = async (url, options) => {
    sent.push({ url, options });
    return json({ username: 'viewer' });
  };
  try {
    h.evaluate(
      `serviceCall=window.rpc;route=async()=>{};state.base='https://nas.example.test/prefix';localStorage.setItem('fntv.account','viewer');login();$('#nasAccessCode').value='test-code';$('#password').value=''`,
    );
    const recover = h.w.document.querySelector('#recoverNasSession');
    await recover.onclick();
    assert.equal(sent.length, 1);
    assert.match(sent[0].url, /\/user\/info/);
    assert.equal(sent[0].options.headers.Authorization, 'old-synthetic');
    assert.equal(h.evaluate('state.token'), 'old-synthetic');
    assert.equal(h.w.document.querySelector('#password').value, '');
    assert.equal(h.w.document.querySelector('#nasAccessCode').value, '');
    h.evaluate(
      `login();$('#server').value='https://other.example.test/prefix';$('#nasAccessCode').value='test-code'`,
    );
    const before = calls.length;
    await h.w.document.querySelector('#recoverNasSession').onclick();
    assert.equal(sent.length, 1);
    assert.equal(calls.length, before);
    assert.match(h.w.document.querySelector('#toast').textContent, /原服务器/);
  } finally {
    h.close();
  }
});
