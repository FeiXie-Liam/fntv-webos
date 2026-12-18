import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ui } from './ui-harness.mjs';
import { at } from '../scripts/lib/project.mjs';

function setup(kind) {
  const h = ui(),
    workers = [];
  h.w.Worker = class {
    messages = [];
    terminated = false;
    constructor() {
      workers.push(this);
    }
    postMessage(data) {
      this.messages.push(data);
    }
    terminate() {
      this.terminated = true;
    }
  };
  h.w.Mediabunny = { CustomAudioDecoder: class {}, registerDecoder() {} };
  h.evaluate(readFileSync(at('apps/tv/software.js'), 'utf8'));
  h.evaluate(readFileSync(at('apps/tv/audio-codecs.js'), 'utf8'));
  const client = h.evaluate(
    kind === 'tempo' ? 'new AudioTempo()' : 'new LocalAudioDecoderClient()',
  );
  return { ...h, client, worker: workers[0] };
}
for (const kind of ['tempo', 'decoder']) {
  test(`${kind} Worker 成功响应取消超时器；停滞、迟到响应和关闭不会残留任务`, async () => {
    const h = setup(kind);
    try {
      const initializing = h.client.call({ type: 'init' });
      const id = h.worker.messages[0].id;
      h.worker.onmessage({ data: { id, frames: [], samples: new Float32Array(2).buffer } });
      await initializing;
      assert.equal(h.client.pending.size, 0);
      await h.clock.tickAsync(10001);
      assert.equal(h.worker.terminated, false, '成功请求的过期计时器不能关闭正在使用的 Worker');
      const stalled = h.client.call({ type: 'process' });
      const rejected = assert.rejects(stalled, /超时/);
      await h.clock.tickAsync(5001);
      await rejected;
      assert.equal(h.worker.terminated, true);
      assert.equal(h.client.pending.size, 0);
      h.worker.onmessage({ data: { id: h.worker.messages[1].id, frames: [] } });
      await assert.rejects(h.client.call({ type: 'process' }), /已关闭/);
      assert.equal(h.worker.messages.length, 2);
      assert.equal(h.clock.countTimers(), 0, '音频请求没有残留超时任务');
    } finally {
      h.close();
    }
  });
  test(`${kind} Worker 同步发送失败和显式退出均拒绝未完成任务并释放资源`, async () => {
    const h = setup(kind);
    try {
      h.worker.postMessage = () => {
        throw Error('message transfer failed');
      };
      await assert.rejects(h.client.call({ type: 'init' }), /message transfer failed/);
      assert.equal(h.client.pending.size, 0);
      assert.equal(h.worker.terminated, true);
    } finally {
      h.close();
    }
    const closed = setup(kind);
    try {
      const pending = closed.client.call({ type: 'init' }),
        rejected = assert.rejects(pending, /取消/);
      if (kind === 'tempo') closed.client.dispose();
      else closed.client.close();
      await rejected;
      assert.equal(closed.client.pending.size, 0);
      assert.equal(closed.worker.terminated, true);
    } finally {
      closed.close();
    }
  });
}
