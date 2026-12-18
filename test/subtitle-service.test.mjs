import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { at } from '../scripts/lib/project.mjs';
import { display, clear } from './pgs-fixtures.mjs';
const require = createRequire(new URL('../services/media/service.js', import.meta.url));
const fixture = Buffer.concat([display(1), clear(3)]);

async function setup(handler) {
  let relay, service;
  const nas = http.createServer(handler);
  nas.listen(0, '127.0.0.1');
  await once(nas, 'listening');
  const base = 'http://127.0.0.1:' + nas.address().port;
  class FakeService {
    methods = new Map();
    constructor() {
      service = this;
    }
    register(name, callback) {
      this.methods.set(name, callback);
    }
  }
  const fakeHttp = {
    ...http,
    createServer(callback) {
      relay = http.createServer(callback);
      const listen = relay.listen.bind(relay);
      relay.listen = () => listen(0, '127.0.0.1');
      return relay;
    },
  };
  runInNewContext(readFileSync(at('services/media/service.js'), 'utf8'), {
    require(name) {
      return name === 'webos-service' ? FakeService : name === 'http' ? fakeHttp : require(name);
    },
    URL,
    Buffer,
    setTimeout,
    clearTimeout,
    setImmediate,
  });
  await once(relay, 'listening');
  let config;
  function configure(token = 'synthetic-token') {
    service.methods.get('configure')({
      payload: { base, token },
      isSubscription: true,
      respond(value) {
        config = value;
      },
    });
    assert.equal(config.returnValue, true);
    return config.key;
  }
  configure();
  return {
    configure,
    get key() {
      return config.key;
    },
    get url() {
      return 'http://127.0.0.1:' + relay.address().port;
    },
    async close() {
      service.methods.get('clear')({ respond() {} });
      await Promise.all(
        [nas, relay].map(
          (server) =>
            new Promise((resolve) => {
              server.close(resolve);
              server.closeAllConnections();
            }),
        ),
      );
    },
  };
}

test('SUP 本地服务鉴权、PNG 响应、缓存复用与账号切换失效通过真实 HTTP 链路', async () => {
  let requests = 0,
    authorization;
  const h = await setup((req, res) => {
    requests++;
    authorization = req.headers.authorization;
    assert.equal(req.url, '/v/api/v1/subtitle/dl/external-sup');
    res.writeHead(200, { 'Content-Length': fixture.length });
    res.end(fixture);
  });
  try {
    const endpoint = h.url + '/local/subtitle-bitmap?subtitle=external-sup&time=2&key=';
    assert.equal((await fetch(endpoint + 'wrong')).status, 403);
    const response = await fetch(endpoint + h.key);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.bitmapFrames[0].end, 3);
    assert.equal(result.bitmapFrames[0].images[0].x, 100);
    assert.equal(authorization, 'synthetic-token');
    assert.equal((await fetch(endpoint + h.key)).status, 200);
    assert.equal(requests, 1);
    const previous = h.key;
    h.configure('changed-synthetic-token');
    assert.equal((await fetch(endpoint + previous)).status, 403);
    assert.equal((await fetch(endpoint + h.key)).status, 200);
    assert.equal(requests, 2);
    assert.equal(authorization, 'changed-synthetic-token');
  } finally {
    await h.close();
  }
});

test('SUP 超大声明、损坏字节与无效参数返回可恢复错误', async () => {
  let oversized = true;
  const h = await setup((req, res) => {
    res.writeHead(200, oversized ? { 'Content-Length': 64 * 1024 * 1024 + 1 } : {});
    res.end('broken SUP');
  });
  try {
    const endpoint = h.url + '/local/subtitle-bitmap?subtitle=external-sup&time=0&key=' + h.key;
    let response = await fetch(endpoint);
    assert.equal(response.status, 422);
    assert.match((await response.json()).error, /limit/);
    oversized = false;
    response = await fetch(endpoint);
    assert.equal(response.status, 422);
    assert.match((await response.json()).error, /Invalid/);
    response = await fetch(h.url + '/local/subtitle-bitmap?subtitle=../file&time=-1&key=' + h.key);
    assert.equal(response.status, 400);
  } finally {
    await h.close();
  }
});

test('取消 SUP 客户端请求会立刻关闭仍在传输的上游', async () => {
  let closed;
  const cancelled = new Promise((resolve) => {
    closed = resolve;
  });
  let started;
  const incoming = new Promise((resolve) => {
    started = resolve;
  });
  const h = await setup((req, res) => {
    res.writeHead(200);
    res.write(fixture.subarray(0, 13));
    started();
    res.on('close', closed);
  });
  try {
    const controller = new AbortController();
    const response = fetch(
      h.url + '/local/subtitle-bitmap?subtitle=external-sup&time=0&key=' + h.key,
      { signal: controller.signal },
    );
    const rejection = assert.rejects(response, /abort/i);
    await incoming;
    controller.abort();
    await rejection;
    await Promise.race([
      cancelled,
      new Promise((_, reject) => {
        const timer = setTimeout(() => reject(Error('upstream cancellation timeout')), 1000);
        timer.unref();
      }),
    ]);
  } finally {
    await h.close();
  }
});
