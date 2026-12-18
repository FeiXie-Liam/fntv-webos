import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import http from 'node:http';
import { once } from 'node:events';
import { at } from '../scripts/lib/project.mjs';
import { ui } from './ui-harness.mjs';
const sourceCode = readFileSync(at('apps/tv/preview-source.js'), 'utf8');
const Source = runInNewContext(sourceCode + '\nPreviewRangeSource', {
  fetch,
  AbortController,
  Uint8Array,
  Promise,
  Map,
  Error,
  Number,
});
async function rangeServer(handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}
test('预览真实 HTTP 范围读取合并页请求、检查长度且有缓存与总读取上限', async () => {
  const seen = [],
    bytes = Buffer.alloc(5 * 1024 * 1024);
  bytes[65535] = 17;
  bytes[65536] = 33;
  const h = await rangeServer((req, res) => {
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range),
      start = Number(from),
      end = Number(to);
    seen.push([start, end]);
    res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` });
    res.end(bytes.subarray(start, end + 1));
  });
  const source = new Source(h.url);
  try {
    const [first, second] = await Promise.all([
      source.read(65535, 65537),
      source.read(65535, 65537),
    ]);
    assert.deepEqual(Array.from(first), [17, 33]);
    assert.deepEqual(Array.from(second), [17, 33]);
    assert.equal(seen.length, 3, '一次大小探测和两个跨界页');
    await source.read(65535, 65537);
    assert.equal(seen.length, 3);
    for (let i = 2; i < 62; i++) await source.read(i * 65536, i * 65536 + 1);
    assert.ok(source.pages.size <= 32);
    await assert.rejects(
      source.read(64 * 65536, 64 * 65536 + 1).then(() => source.read(65 * 65536, 65 * 65536 + 1)),
      /上限/,
    );
    assert.ok(source.bytes <= 8 * 1024 * 1024);
  } finally {
    source.dispose();
    await h.close();
  }
});
test('预览不接受整片、伪造 Range 或超长响应，取消时中止真实上游', async () => {
  let mode = 'whole',
    arrived,
    closed;
  const arrival = new Promise((resolve) => {
      arrived = resolve;
    }),
    ended = new Promise((resolve) => {
      closed = resolve;
    });
  const h = await rangeServer((req, res) => {
    if (mode === 'whole') {
      res.writeHead(200);
      res.end('all');
      return;
    }
    res.writeHead(206, { 'Content-Range': mode === 'wrong' ? 'bytes 1-1/100' : 'bytes 0-0/100' });
    if (mode === 'long') res.end('oversized');
    else if (mode === 'wrong') res.end('x');
    else {
      arrived();
      res.on('close', closed);
      res.flushHeaders();
    }
  });
  try {
    for (const value of ['whole', 'wrong', 'long']) {
      mode = value;
      const source = new Source(h.url);
      await assert.rejects(source.getSize(), /响应/);
      source.dispose();
    }
    mode = 'slow';
    const source = new Source(h.url),
      pending = source.getSize();
    await arrival;
    source.dispose();
    await assert.rejects(pending);
    await Promise.race([
      ended,
      new Promise((_, reject) =>
        setTimeout(() => reject(Error('预览取消未关闭上游')), 2000).unref(),
      ),
    ]);
  } finally {
    await h.close();
  }
});

function client() {
  const h = ui(),
    workers = [],
    paints = [];
  h.w.ImageData = class {
    constructor(data, width, height) {
      this.data = data;
      this.width = width;
      this.height = height;
    }
  };
  h.w.HTMLCanvasElement.prototype.getContext = () => ({
    putImageData: (data) => paints.push(data),
  });
  h.w.Worker = class {
    constructor() {
      this.jobs = [];
      workers.push(this);
    }
    postMessage(message) {
      this.jobs.push(message);
    }
    terminate() {
      this.terminated = true;
    }
  };
  h.evaluate('focusFirst=()=>{}');
  for (const path of ['media-library.js', 'browser.js', 'viewing.js', 'seek-thumbnails.js'])
    h.evaluate(readFileSync(at('apps/tv/' + path), 'utf8'));
  h.evaluate(
    `state.play={v:{media_guid:'synthetic',duration:600},info:{guid:'item'},streams:{audio_streams:[]}};prepareViewing(state.play);state.play.loaded=true;relayConfig={url:'http://127.0.0.1:1',key:'synthetic'};$('#player').hidden=false;`,
  );
  const video = h.w.document.querySelector('#video');
  let time = 100,
    paused = false;
  Object.defineProperties(video, {
    duration: { value: 600 },
    currentTime: {
      get: () => time,
      set(value) {
        time = value;
      },
    },
    paused: { get: () => paused },
  });
  video.pause = () => {
    paused = true;
  };
  video.play = async () => {
    paused = false;
  };
  return { ...h, workers, paints, video };
}
function result(h, job, time = job.time) {
  return { id: job.id, time, width: 320, height: 180, rgba: new h.w.ArrayBuffer(320 * 180 * 4) };
}
test('长按预览合并到单个解码任务，丢弃旧位置，实际跳转无需等待图片', async () => {
  const h = client();
  try {
    assert.equal(h.workers.length, 0, '起播不创建预览解码器');
    h.evaluate('state.play.loaded=false;seekBy(15)');
    await h.clock.tickAsync(110);
    assert.equal(h.workers.length, 0, '原片尚未就绪时不争用初始化读取');
    h.evaluate('cancelSeekPreview();state.play.loaded=true');
    h.evaluate('seekBy(15)');
    await h.clock.tickAsync(110);
    assert.equal(h.video.currentTime, 100);
    const worker = h.workers[0],
      first = worker.jobs[0];
    h.evaluate('seekBy(15);seekBy(15)');
    assert.equal(worker.jobs.length, 1);
    worker.onmessage({ data: result(h, first) });
    assert.equal(h.paints.length, 0, '旧目标不能闪到新目标');
    assert.equal(worker.jobs.length, 2);
    const last = worker.jobs[1];
    worker.onmessage({ data: result(h, last, 144) });
    assert.equal(h.paints.length, 1);
    assert.match(h.w.document.querySelector('#seekThumbnail').textContent, /02:24/);
    await h.evaluate('commitSeekPreview()');
    assert.equal(h.video.currentTime, 145);
    assert.equal(worker.terminated, true);
    assert.equal(h.w.document.querySelector('#seekThumbnail').hidden, true);
  } finally {
    h.close();
  }
});
test('预览失败和超时不影响遥控跳转，关闭选项无请求，退出释放缓存', async () => {
  const h = client();
  try {
    h.evaluate(`viewingPrefs.keyframes='off';seekBy(15)`);
    await h.clock.tickAsync(110);
    assert.equal(h.workers.length, 0);
    await h.evaluate('commitSeekPreview()');
    h.evaluate(`viewingPrefs.keyframes='auto';seekBy(15)`);
    await h.clock.tickAsync(110);
    const worker = h.workers[0];
    worker.onmessage({ data: { id: worker.jobs[0].id, error: 'unsupported' } });
    assert.equal(worker.terminated, true);
    await h.evaluate('commitSeekPreview()');
    assert.equal(h.video.currentTime, 130);
    h.evaluate('seekBy(15)');
    await h.clock.tickAsync(110);
    const another = h.workers[1];
    // Keep the gesture alive while the independent preview decoder stalls.
    for (let i = 0; i < 8; i++) {
      h.evaluate('seekBy(1)');
      await h.clock.tickAsync(210);
    }
    assert.equal(another.terminated, true);
    assert.equal(h.video.currentTime, 130);
    await h.evaluate('commitSeekPreview()');
    assert.equal(h.video.currentTime, 153);
    h.evaluate('cleanupVideo()');
    assert.equal(h.evaluate('state.play.seekThumbnails'), null);
  } finally {
    h.close();
  }
});
test('预览响应跨影片和旧 Worker 错误均不能影响新位置，缓存受限', async () => {
  const h = client();
  try {
    h.evaluate('seekBy(15)');
    await h.clock.tickAsync(110);
    const first = h.workers[0],
      stale = result(h, first.jobs[0]);
    h.evaluate('cancelSeekPreview();seekBy(30)');
    await h.clock.tickAsync(110);
    const second = h.workers[1];
    first.onerror();
    assert.notEqual(second.terminated, true);
    first.onmessage({ data: stale });
    assert.equal(h.paints.length, 0);
    second.onmessage({ data: result(h, second.jobs[0]) });
    for (let i = 0; i < 20; i++) {
      h.evaluate('seekBy(1)');
      await h.clock.tickAsync(110);
      second.onmessage({ data: result(h, second.jobs.at(-1)) });
    }
    assert.equal(h.evaluate('state.play.seekThumbnails.cache.size'), 16);
    const count = h.paints.length;
    h.evaluate('seekBy(1)');
    await h.clock.tickAsync(110);
    h.evaluate(`state.play={v:{media_guid:'other'}}`);
    second.onmessage({ data: result(h, second.jobs.at(-1)) });
    assert.equal(h.paints.length, count);
  } finally {
    h.close();
  }
});
