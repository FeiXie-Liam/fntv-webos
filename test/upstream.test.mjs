import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { test } from 'node:test';
const { requestMedia } = createRequire(import.meta.url)('../services/media/upstream.js');

async function server(handler) {
  const instance = createServer(handler);
  instance.listen(0, '127.0.0.1');
  await once(instance, 'listening');
  return {
    instance,
    url: 'http://127.0.0.1:' + instance.address().port,
    close: () =>
      new Promise((resolve) => {
        instance.close(resolve);
        instance.closeAllConnections();
      }),
  };
}
function read(url, options = {}) {
  return new Promise((resolve, reject) => {
    const request = requestMedia(url, { timeout: 1000, ...options }, async (response) => {
      try {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString() });
      } catch (error) {
        reject(error);
      }
    });
    request.on('error', reject);
    request.end();
  });
}

test('NAS 302 到 CDN 后保留 Range 与签名查询，移除 NAS 授权头', async () => {
  let seen;
  const cdn = await server((req, res) => {
    seen = { headers: req.headers, url: req.url };
    res.writeHead(206, { 'Content-Range': 'bytes 0-3/4' });
    res.end('data');
  });
  const nas = await server((req, res) => {
    res.writeHead(302, { Location: cdn.url + '/file?signature=synthetic' });
    res.end();
  });
  try {
    const result = await read(nas.url, {
      headers: { Authorization: 'nas-token', authx: 'nas-signature', Range: 'bytes=0-3' },
    });
    assert.equal(result.status, 206);
    assert.equal(result.text, 'data');
    assert.equal(seen.headers.authorization, undefined);
    assert.equal(seen.headers.authx, undefined);
    assert.equal(seen.headers.range, 'bytes=0-3');
    assert.equal(seen.url, '/file?signature=synthetic');
  } finally {
    await nas.close();
    await cdn.close();
  }
});

test('同源相对跳转保留鉴权，HEAD 请求不变成 GET', async () => {
  let method, authorization;
  const nas = await server((req, res) => {
    if (req.url === '/') {
      res.writeHead(307, { Location: '/final' });
      res.end();
    } else {
      method = req.method;
      authorization = req.headers.authorization;
      res.end();
    }
  });
  try {
    await read(nas.url, { method: 'HEAD', headers: { Authorization: 'nas-token' } });
    assert.equal(method, 'HEAD');
    assert.equal(authorization, 'nas-token');
  } finally {
    await nas.close();
  }
});

test('跳转循环有上限，拒绝非 HTTP 地址及含凭据跳转', async () => {
  let requests = 0;
  const nas = await server((req, res) => {
    requests++;
    res.writeHead(302, { Location: '/' });
    res.end();
  });
  try {
    await assert.rejects(read(nas.url), /redirect limit/);
    assert.equal(requests, 6);
    await assert.rejects(read('file:///invalid'), /Unsupported/);
    await assert.rejects(read('http://name:password@example.test/'), /Unsupported/);
  } finally {
    await nas.close();
  }
});

test('服务器不返回响应头时请求限时结束', async () => {
  const nas = await server(() => {});
  try {
    await assert.rejects(read(nas.url, { timeout: 30 }), /timed out/);
  } finally {
    await nas.close();
  }
});
