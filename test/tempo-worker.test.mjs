import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, Script } from 'node:vm';
import { test } from 'node:test';
import { at } from '../scripts/lib/project.mjs';

// Execute the real bundled DSP and production Worker protocol, with synthetic PCM only.
function worker() {
  let response;
  const scope = createContext({
    Float32Array,
    Math,
    self: {
      postMessage(data) {
        response = data;
      },
    },
  });
  scope.importScripts = (path) => {
    assert.equal(path, 'vendor/soundtouch.js');
    new Script(readFileSync(at('third_party/soundtouch/soundtouch.js'), 'utf8')).runInContext(
      scope,
    );
  };
  new Script(readFileSync(at('apps/tv/tempo-worker.js'), 'utf8')).runInContext(scope);
  let id = 0;
  return (data) => {
    scope.self.onmessage({ data: { ...data, id: ++id } });
    assert.equal(response.id, id);
    assert.equal(response.error, undefined);
    return response.samples ? new Float32Array(response.samples) : null;
  };
}
function frequency(pcm, channel, sampleRate) {
  const start = Math.round(sampleRate * 0.3),
    end = pcm.length / 2 - start;
  let crossings = 0;
  for (let i = start + 1; i < end; i++)
    if (pcm[(i - 1) * 2 + channel] <= 0 && pcm[i * 2 + channel] > 0) crossings++;
  return (crossings * sampleRate) / (end - start);
}
test('真实 SoundTouch 在 44.1/48 kHz、0.5×–2× 下保持音高、声道和目标时长', () => {
  for (const sampleRate of [44100, 48000])
    for (const rate of [0.5, 0.75, 1.25, 1.5, 2]) {
      const call = worker(),
        frames = sampleRate * 4,
        chunkSize = Math.round(sampleRate * 0.04),
        output = [];
      call({ type: 'init', sampleRate, tempo: rate });
      for (let offset = 0; offset < frames; offset += chunkSize) {
        const count = Math.min(chunkSize, frames - offset),
          pcm = new Float32Array(count * 2);
        for (let i = 0; i < count; i++) {
          pcm[i * 2] = Math.sin((2 * Math.PI * 440 * (offset + i)) / sampleRate) * 0.2;
          pcm[i * 2 + 1] = Math.sin((2 * Math.PI * 660 * (offset + i)) / sampleRate) * 0.2;
        }
        output.push(call({ type: 'process', samples: pcm.buffer }));
      }
      output.push(call({ type: 'process', samples: new Float32Array(sampleRate).buffer }));
      const target = Math.round(frames / rate),
        length = output.reduce((n, pcm) => n + pcm.length / 2, 0);
      assert.ok(length >= target, `${sampleRate} / ${rate}: 尾部补齐后应有足够输出`);
      const pcm = new Float32Array(target * 2);
      let copied = 0;
      for (const part of output) {
        const count = Math.min(part.length, pcm.length - copied);
        pcm.set(part.subarray(0, count), copied);
        copied += count;
        if (copied === pcm.length) break;
      }
      for (const [channel, expected] of [
        [0, 440],
        [1, 660],
      ]) {
        const actual = frequency(pcm, channel, sampleRate);
        assert.ok(
          Math.abs(actual - expected) < 3,
          `${sampleRate} / ${rate}: 声道 ${channel} 频率 ${actual}`,
        );
      }
      assert.ok(pcm.some((x) => Math.abs(x) > 0.1));
      assert.ok(pcm.every(Number.isFinite));
    }
});
