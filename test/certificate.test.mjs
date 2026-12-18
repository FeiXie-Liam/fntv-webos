import assert from 'node:assert/strict';
import https from 'node:https';
import http from 'node:http';
import { once } from 'node:events';
import { X509Certificate } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'node:test';
import { at } from '../scripts/lib/project.mjs';
import { ui } from './ui-harness.mjs';
import { testCertificate } from './certificate-fixture.mjs';
const require = createRequire(new URL('../services/media/service.js', import.meta.url));
const { inspectCertificate, normalizeFingerprint } = require('./certificate');
const { NasConnection } = require('./nas-connection');
const firstCertificate = testCertificate(),
  rotatedCertificate = testCertificate();
async function tlsServer(certificate = firstCertificate, handler = (req, res) => res.end('ok')) {
  const server = https.createServer(certificate, handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    server,
    base: 'https://127.0.0.1:' + server.address().port,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}
function read(connection, path = '/v/api/v1/user/info', options = {}) {
  return new Promise((resolve, reject) => {
    const request = connection.request(path, { timeout: 2000, ...options }, async (response) => {
      try {
        let body = '';
        for await (const chunk of response) body += chunk;
        resolve({ status: response.statusCode, body });
      } catch (error) {
        reject(error);
      }
    });
    request.on('error', reject);
    request.end();
  });
}

test('证书检查只做 TLS 握手，不发送 HTTP 请求、NAS 凭据或访问码', async () => {
  const parsed = new X509Certificate(firstCertificate.cert);
  assert.equal(parsed.verify(parsed.publicKey), true, '合成证书由独立的 OpenSSL X509 实现校验签名');
  let requests = 0;
  const h = await tlsServer(firstCertificate, (req, res) => {
    requests++;
    res.end();
  });
  try {
    const result = await inspectCertificate(h.base);
    assert.equal(result.origin, h.base);
    assert.equal(result.fingerprint, firstCertificate.fingerprint);
    assert.equal(result.authorized, false);
    assert.equal(result.subject, 'localhost');
    assert.ok(result.validTo > Date.now());
    assert.equal(requests, 0);
    assert.equal(
      normalizeFingerprint(result.fingerprint.toUpperCase().match(/../g).join(':')),
      result.fingerprint,
    );
  } finally {
    await h.close();
  }
});

test('默认系统验证拒绝自签证书；只在指纹匹配后发送认证请求体，错误指纹无 HTTP 字节到达 NAS', async () => {
  const seen = [];
  const h = await tlsServer(firstCertificate, async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk.toString();
    seen.push({ body, headers: req.headers });
    res.end('accepted');
  });
  const strict = new NasConnection(h.base),
    wrong = new NasConnection(h.base, undefined, rotatedCertificate.fingerprint);
  const pinned = new NasConnection(h.base, undefined, firstCertificate.fingerprint);
  try {
    await assert.rejects(
      read(strict, undefined, { headers: { Authorization: 'secret-token' } }),
      /self-signed/i,
    );
    assert.equal(seen.length, 0);
    await assert.rejects(
      read(wrong, undefined, {
        method: 'POST',
        body: 'secret-password',
        headers: { Authorization: 'secret-token' },
      }),
      (error) => error.code === 'CERTIFICATE_CHANGED',
    );
    assert.equal(seen.length, 0);
    const response = await read(pinned, undefined, {
      method: 'POST',
      body: '{"password":"synthetic"}',
      headers: { Authorization: 'synthetic-token' },
    });
    assert.equal(response.body, 'accepted');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].headers.authorization, 'synthetic-token');
    assert.equal(seen[0].body, '{"password":"synthetic"}');
    await assert.rejects(read(strict), /self-signed/i);
    assert.equal(seen.length, 1, '已信任连接池不能影响默认系统验证');
  } finally {
    for (const connection of [strict, wrong, pinned]) connection.close();
    await h.close();
  }
});

test('证书轮换即使沿用相同主机和端口也拒绝旧指纹，新指纹需显式配置', async () => {
  let requests = 0;
  const h = await tlsServer(firstCertificate, (req, res) => {
    requests++;
    // 显式结束 TLS 连接，避免 CONNECT 代理尚未转发 FIN 时复用旧连接，
    // 令测试在新证书握手前偶发 ECONNRESET。
    res.setHeader('Connection', 'close');
    res.end('ok');
  });
  const connection = new NasConnection(h.base, undefined, firstCertificate.fingerprint);
  try {
    await read(connection);
    h.server.setSecureContext(rotatedCertificate);
    h.server.closeAllConnections();
    await assert.rejects(read(connection), (error) => error.code === 'CERTIFICATE_CHANGED');
    assert.equal(requests, 1);
    assert.equal(connection.certificateError.code, 'CERTIFICATE_CHANGED');
    const replacement = new NasConnection(h.base, undefined, rotatedCertificate.fingerprint);
    try {
      assert.equal((await read(replacement)).status, 200);
    } finally {
      replacement.close();
    }
  } finally {
    connection.close();
    await h.close();
  }
});

test('相同证书跨端口不自动信任，媒体 CDN 跳转恢复系统验证且不泄漏令牌', async () => {
  let targetRequests = 0;
  const cdn = await tlsServer(firstCertificate, (req, res) => {
    targetRequests++;
    res.end('bad');
  });
  const nas = await tlsServer(firstCertificate, (req, res) => {
    res.writeHead(302, { Location: cdn.base + '/asset' });
    res.end();
  });
  const connection = new NasConnection(nas.base, undefined, firstCertificate.fingerprint);
  try {
    await assert.rejects(
      read(connection, '/v/api/v1/media/range/file', {
        headers: { Authorization: 'must-not-leak' },
      }),
      /self-signed/i,
    );
    assert.equal(targetRequests, 0);
  } finally {
    connection.close();
    await Promise.all([nas.close(), cdn.close()]);
  }
});

test('过期证书即使指纹匹配也不能用于发送 NAS 请求', async () => {
  const expired = testCertificate({
    validFrom: Date.now() - 172800000,
    validTo: Date.now() - 86400000,
  });
  let requests = 0;
  const h = await tlsServer(expired, (req, res) => {
    requests++;
    res.end();
  });
  const connection = new NasConnection(h.base, undefined, expired.fingerprint);
  try {
    await assert.rejects(read(connection), (error) => error.code === 'CERTIFICATE_EXPIRED');
    assert.equal(requests, 0);
  } finally {
    connection.close();
    await h.close();
  }
});

async function serviceHarness() {
  let server, methods;
  class FakeService {
    constructor() {
      methods = new Map();
    }
    register(name, callback) {
      methods.set(name, callback);
    }
  }
  const fakeHttp = {
    ...http,
    createServer(callback) {
      server = http.createServer(callback);
      const listen = server.listen.bind(server);
      server.listen = () => listen(0, '127.0.0.1');
      return server;
    },
  };
  runInNewContext(readFileSync(at('services/media/service.js'), 'utf8'), {
    require: (name) =>
      name === 'http' ? fakeHttp : name === 'webos-service' ? FakeService : require(name),
    URL,
    URLSearchParams,
    Buffer,
    setTimeout,
    clearTimeout,
    setImmediate,
  });
  await once(server, 'listening');
  // 某些 Windows 环境把临时端口范围下调至 1024，可能撞上 Fetch 禁用端口。
  // 只在发出请求之前重选端口，不重试任何证书校验或网络断言。
  const blocked = new Set([
    2049, 3659, 4045, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697, 10080,
  ]);
  for (
    let attempt = 0;
    attempt < 8 && (server.address().port < 1024 || blocked.has(server.address().port));
    attempt++
  ) {
    await new Promise((resolve) => server.close(resolve));
    server.listen();
    await once(server, 'listening');
  }
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = (method, payload = {}) =>
    new Promise((resolve) =>
      methods.get(method)({
        payload,
        isSubscription: false,
        respond: (response) => resolve({ ...response, ...(response.url ? { url: base } : {}) }),
      }),
    );
  return {
    base,
    call,
    async close() {
      await call('clear');
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
    },
  };
}

test('本地服务 API、图片、Range 和访问码均执行指纹，撤销立即使会话与播放密钥失效', async () => {
  const seen = [];
  const nas = await tlsServer(firstCertificate, (req, res) => {
    seen.push({
      path: req.url,
      auth: req.headers.authorization,
      code: req.headers['x-access-code'],
    });
    if (req.url === '/access_code_verify') {
      res.writeHead(204, { 'Set-Cookie': 'os-access-code=synthetic; Path=/' });
      res.end();
      return;
    }
    if (req.url.includes('/media/range/')) {
      res.writeHead(206);
      res.end('data');
      return;
    }
    res.setHeader('Content-Type', req.url.includes('/sys/img/') ? 'image/png' : 'application/json');
    res.end('{}');
  });
  const h = await serviceHarness();
  try {
    const probe = await h.call('inspectCertificate', { base: nas.base });
    assert.equal(probe.certificate.fingerprint, firstCertificate.fingerprint);
    assert.equal(seen.length, 0);
    const wrong = await h.call('prepareConnection', {
      base: nas.base,
      accessCode: 'private',
      fingerprint: rotatedCertificate.fingerprint,
    });
    assert.equal(wrong.returnValue, false);
    assert.equal(seen.length, 0);
    const session = await h.call('prepareConnection', {
      base: nas.base,
      accessCode: 'private',
      fingerprint: firstCertificate.fingerprint,
    });
    assert.equal(session.returnValue, true);
    for (const path of ['/v/api/v1/user/info', '/v/api/v1/sys/img/poster.png']) {
      assert.equal(
        (
          await fetch(h.base + '/connection' + path + '?session=' + session.session, {
            headers: { Authorization: 'synthetic' },
          })
        ).status,
        200,
      );
    }
    const relay = await h.call('configure', {
      base: nas.base,
      session: session.session,
      token: 'synthetic',
    });
    assert.equal(
      await (await fetch(h.base + '/v/api/v1/media/range/file?key=' + relay.key)).text(),
      'data',
    );
    assert.equal(seen.length, 4);
    await h.call('revokeCertificateTrust', { origin: nas.base });
    assert.equal(
      (await fetch(h.base + '/connection/v/api/v1/user/info?session=' + session.session)).status,
      403,
    );
    assert.equal((await fetch(h.base + '/v/api/v1/media/range/file?key=' + relay.key)).status, 403);
    assert.equal(seen.length, 4);
  } finally {
    await h.close();
    await nas.close();
  }
});

function client() {
  const h = ui();
  h.clock.setSystemTime(Date.now());
  h.evaluate('focusFirst=()=>{}');
  for (const path of ['nas-connection.js', 'certificates.js', 'media-library.js', 'browser.js'])
    h.evaluate(readFileSync(at('apps/tv/' + path), 'utf8'));
  h.evaluate(`state.base='https://nas.example.test';state.token='synthetic';`);
  for (const path of ['viewing.js', 'connection-ui.js'])
    h.evaluate(readFileSync(at('apps/tv/' + path), 'utf8'));
  return h;
}
function certificate(
  origin = 'https://nas.example.test',
  fingerprint = firstCertificate.fingerprint,
) {
  return {
    origin,
    fingerprint,
    subject: '合成 NAS',
    issuer: '合成 NAS',
    names: 'DNS:localhost',
    authorized: false,
    validFrom: Date.now() - 60000,
    validTo: Date.now() + 86400000,
  };
}

test('证书界面默认聚焦取消，展示完整指纹并转义证书字段，取消不保存也不登录', async () => {
  const h = client(),
    calls = [];
  h.w.cert = { ...certificate(), subject: '<img src=x onerror=alert(1)>' };
  h.w.rpc = async (method) => {
    calls.push(method);
    h.w.document.activeElement.blur();
    return { base: 'https://nas.example.test', certificate: h.w.cert };
  };
  try {
    h.evaluate('serviceCall=window.rpc;login()');
    h.w.document.querySelector('#inspectLoginCertificate').focus();
    await h.w.document.querySelector('#inspectLoginCertificate').onclick();
    assert.equal(h.w.document.activeElement.id, 'cancelCertificate');
    assert.equal(h.w.document.querySelector('.certificateDetails img'), null);
    assert.match(h.w.document.querySelector('.certificateDetails').textContent, /<img/);
    assert.ok(h.w.document.querySelector('.certificateFingerprint').textContent.includes(':'));
    const details = h.w.document.querySelector('[data-remote-scroll]');
    Object.defineProperties(details, {
      clientHeight: { value: 200 },
      scrollHeight: { value: 700 },
    });
    const navigate = (keyCode) =>
      h.w.document.activeElement.dispatchEvent(
        new h.w.KeyboardEvent('keydown', { keyCode, bubbles: true, cancelable: true }),
      );
    navigate(40);
    assert.ok(details.scrollTop > 0, '下键能翻阅溢出内容');
    assert.equal(h.w.document.activeElement.id, 'cancelCertificate');
    navigate(38);
    assert.equal(details.scrollTop, 0, '上键返回详情顶部');
    h.w.dispatchEvent(
      new h.w.KeyboardEvent('keydown', { keyCode: 461, bubbles: true, cancelable: true }),
    );
    assert.equal(h.w.document.activeElement.id, 'inspectLoginCertificate');
    assert.equal(h.evaluate('savedCertificates().length'), 0);
    assert.deepEqual(calls, ['discoverServers', 'inspectCertificate']);
  } finally {
    h.close();
  }
});

test('临时与持久信任按精确 origin 隔离，准备会话传入指纹，撤销清理连接和存储', async () => {
  const h = client(),
    calls = [];
  let cancellations = 0;
  h.w.cert = certificate();
  h.w.rpc = async (method, payload) => {
    calls.push({ method, payload });
    return {
      base: 'https://nas.example.test',
      session: 'synthetic',
      url: 'http://local.example.test',
      cancelSubscription: () => cancellations++,
    };
  };
  try {
    h.evaluate(`serviceCall=window.rpc;rememberCertificate(window.cert,false)`);
    assert.equal(h.evaluate('savedCertificates().length'), 0);
    assert.equal(h.evaluate(`needsNasSession('https://nas.example.test')`), true);
    assert.equal(h.evaluate(`certificateTrustFor('https://nas.example.test:444')`), null);
    assert.equal(h.evaluate(`certificateTrustFor('https://different.example.test')`), null);
    await h.evaluate(`getNasSession(state.base)`);
    assert.equal(calls[0].payload.fingerprint, firstCertificate.fingerprint);
    h.evaluate('rememberCertificate(window.cert,true)');
    assert.equal(h.evaluate('savedCertificates().length'), 1);
    await h.evaluate(`revokeCertificate('https://nas.example.test')`);
    assert.equal(h.evaluate('savedCertificates().length'), 0);
    assert.equal(h.evaluate(`certificateTrustFor(state.base)`), null);
    assert.equal(h.evaluate('nasSessionCache.size'), 0);
    assert.equal(cancellations, 1);
    assert.ok(calls.some((call) => call.method === 'revokeCertificateTrust'));
  } finally {
    h.close();
  }
});

test('过期证书不能批准，迟到的证书检查不能用于已编辑的新地址', async () => {
  const h = client();
  let complete;
  h.w.cert = { ...certificate(), validTo: Date.now() - 60000 };
  h.w.rpc = async () => ({ base: 'https://nas.example.test', certificate: h.w.cert });
  try {
    h.evaluate('serviceCall=window.rpc;login()');
    await h.w.document.querySelector('#inspectLoginCertificate').onclick();
    assert.equal(h.w.document.querySelector('#trustCertificateSaved').disabled, true);
    assert.throws(() => h.evaluate('rememberCertificate(window.cert,true)'), /过期/);
    h.evaluate('closePanel();login()');
    h.w.rpc = () =>
      new Promise((resolve) => {
        complete = resolve;
      });
    h.evaluate('serviceCall=window.rpc');
    const pending = h.w.document.querySelector('#inspectLoginCertificate').onclick();
    h.w.document.querySelector('#server').value = 'https://other.example.test';
    complete({ base: 'https://nas.example.test', certificate: certificate() });
    await pending;
    assert.equal(h.evaluate('dialog.hidden'), true);
    assert.equal(h.evaluate('savedCertificates().length'), 0);
  } finally {
    h.close();
  }
});

test('核对后显式批准才保存信任，保持原登录表单且不会自动发送密码', async () => {
  const h = client(),
    calls = [];
  h.w.rpc = async (method, payload) => {
    calls.push({ method, payload });
    return { base: 'https://nas.example.test', certificate: certificate() };
  };
  try {
    h.evaluate(`serviceCall=window.rpc;login();$('#password').value='test-password'`);
    await h.w.document.querySelector('#inspectLoginCertificate').onclick();
    assert.equal(h.evaluate('savedCertificates().length'), 0);
    await h.w.document.querySelector('#trustCertificateSaved').onclick();
    assert.equal(h.evaluate('savedCertificates().length'), 1);
    assert.equal(h.w.document.querySelector('#password').value, 'test-password');
    assert.equal(h.evaluate('dialog.hidden'), true);
    assert.deepEqual(
      calls.map((value) => value.method),
      ['discoverServers', 'inspectCertificate', 'revokeCertificateTrust'],
    );
    assert.equal(JSON.stringify(h.w.localStorage).includes('test-password'), false);
    h.evaluate('settings()');
    assert.ok(h.w.document.querySelector('#manageCertificates'));
  } finally {
    h.close();
  }
});

test('撤销指纹会关闭仍在传输的 HTTPS 视频，上游不能继续发送数据', async () => {
  let closed;
  const ended = new Promise((resolve) => {
    closed = resolve;
  });
  const nas = await tlsServer(firstCertificate, (req, res) => {
    res.writeHead(206, { 'Content-Type': 'video/mp4' });
    res.write('data');
    res.on('close', closed);
  });
  const h = await serviceHarness();
  try {
    const session = await h.call('prepareConnection', {
      base: nas.base,
      fingerprint: firstCertificate.fingerprint,
    });
    const relay = await h.call('configure', {
      base: nas.base,
      session: session.session,
      token: 'synthetic',
    });
    const response = await fetch(h.base + '/v/api/v1/media/range/file?key=' + relay.key);
    const reader = response.body.getReader();
    assert.equal((await reader.read()).done, false);
    await h.call('revokeCertificateTrust', { origin: nas.base });
    let timer;
    try {
      await Promise.race([
        ended,
        new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(Error('TLS stream still open')), 1000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    assert.equal((await reader.read()).done, true);
  } finally {
    await h.close();
    await nas.close();
  }
});
