import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { at } from '../scripts/lib/project.mjs';
import { mkvChapters } from './chapter-fixtures.mjs';
const require = createRequire(new URL('../services/media/service.js', import.meta.url));
const fixture = mkvChapters();
async function setup(handler) {
  let relay, methods;
  const nas = http.createServer(handler);
  nas.listen(0, '127.0.0.1');
  await once(nas, 'listening');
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
      relay = http.createServer(callback);
      const listen = relay.listen.bind(relay);
      relay.listen = () => listen(0, '127.0.0.1');
      return relay;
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
  await once(relay, 'listening');
  let config;
  const configure = (token = 'synthetic') => {
    methods.get('configure')({
      payload: { base: 'http://127.0.0.1:' + nas.address().port, token },
      isSubscription: true,
      respond(value) {
        config = value;
      },
    });
    return config.key;
  };
  configure();
  return {
    configure,
    get endpoint() {
      return (
        'http://127.0.0.1:' + relay.address().port + '/local/chapters?media=movie&key=' + config.key
      );
    },
    async close() {
      methods.get('clear')({ respond() {} });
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

test('章节真实 HTTP 链路鉴权、Range、账号切换及元数据响应', async () => {
  const requests = [];
  const h = await setup((req, res) => {
    requests.push(req.headers);
    assert.equal(req.url, '/v/api/v1/media/range/movie');
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range),
      start = Number(from),
      end = Number(to);
    res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${fixture.length}` });
    res.end(fixture.subarray(start, end + 1));
  });
  try {
    assert.equal((await fetch(h.endpoint + 'wrong')).status, 403);
    assert.equal(requests.length, 0);
    const result = await (await fetch(h.endpoint)).json();
    assert.deepEqual(
      result.chapters.map((entry) => entry.title),
      ['OP', '正片', 'ED'],
    );
    assert.ok(requests.every((headers) => headers.authorization === 'synthetic'));
    const previous = h.endpoint;
    h.configure('other-synthetic');
    assert.equal((await fetch(previous)).status, 403);
    await fetch(h.endpoint);
    assert.equal(requests.at(-1).authorization, 'other-synthetic');
  } finally {
    await h.close();
  }
});

test('章节拒绝错误范围、忽略 Range 的服务及无效媒体标识，不发布部分章节', async () => {
  let status = 200,
    oversized = false;
  const h = await setup((req, res) => {
    res.writeHead(status, {
      'Content-Range': oversized ? `bytes 0-15/${fixture.length}` : 'bytes 4-19/2000',
    });
    res.end(oversized ? Buffer.alloc(17) : fixture.subarray(0, 16));
  });
  try {
    let response = await fetch(h.endpoint);
    assert.equal(response.status, 422);
    assert.match((await response.json()).error, /Range/);
    status = 206;
    response = await fetch(h.endpoint);
    assert.equal(response.status, 422);
    assert.match((await response.json()).error, /范围/);
    oversized = true;
    response = await fetch(h.endpoint);
    assert.equal(response.status, 422);
    assert.match((await response.json()).error, /Range too large/);
    assert.equal((await fetch(h.endpoint.replace('media=movie', 'media=..%2Ffile'))).status, 400);
  } finally {
    await h.close();
  }
});

test('取消章节请求关闭上游媒体流，最多并行两次元数据读取', async () => {
  const arrivals = [],
    closes = [];
  let arrived;
  const firstArrived = new Promise((resolve) => {
    arrived = resolve;
  });
  const h = await setup((req, res) => {
    arrivals.push(req);
    arrived();
    res.writeHead(206, { 'Content-Range': `bytes 0-15/${fixture.length}` });
    res.write(fixture.subarray(0, 2));
    closes.push(new Promise((resolve) => res.on('close', resolve)));
  });
  const controller = new AbortController(),
    secondController = new AbortController();
  try {
    const first = fetch(h.endpoint, { signal: controller.signal }).catch((error) => error);
    await firstArrived;
    const second = fetch(h.endpoint, { signal: secondController.signal }).catch((error) => error);
    const deadline = Date.now() + 2000;
    while (arrivals.length < 2 && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(arrivals.length, 2, '第二个请求应到达合成 NAS');
    assert.equal((await fetch(h.endpoint)).status, 429);
    controller.abort();
    secondController.abort();
    await Promise.all([first, second]);
    await Promise.race([
      Promise.all(closes),
      new Promise((_, reject) =>
        setTimeout(() => reject(Error('取消后上游仍在传输')), 2000).unref(),
      ),
    ]);
    assert.ok(arrivals.every((req) => req.destroyed));
  } finally {
    controller.abort();
    secondController.abort();
    await h.close();
  }
});
