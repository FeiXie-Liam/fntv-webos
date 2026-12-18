'use strict';
// This reader is used only by the isolated preview worker while seeking is paused.
class PreviewRangeSource {
  constructor(url, send = (...args) => fetch(...args)) {
    this.url = url;
    this.send = send;
    this.controller = new AbortController();
    this.size = null;
    this.bytes = 0;
    this.requests = 0;
    this.pages = new Map();
    this.pending = new Map();
    this.tail = Promise.resolve();
  }
  async range(start, end) {
    if (this.controller.signal.aborted) throw Error('预览已取消');
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end < start ||
      this.bytes + end - start + 1 > 8 * 1024 * 1024 ||
      ++this.requests > 64
    )
      throw Error('预览读取达到本次上限');
    this.bytes += end - start + 1;
    const response = await this.send(this.url, {
      headers: { Range: 'bytes=' + start + '-' + end },
      signal: this.controller.signal,
      redirect: 'error',
      cache: 'no-store',
    });
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range') || '');
    if (
      response.status !== 206 ||
      !range ||
      Number(range[1]) !== start ||
      Number(range[2]) !== end ||
      !Number.isSafeInteger(Number(range[3])) ||
      Number(range[3]) <= end ||
      (this.size !== null && this.size !== Number(range[3]))
    ) {
      await response.body?.cancel();
      throw Error('预览范围响应不受支持');
    }
    this.size = Number(range[3]);
    const reader = response.body.getReader(),
      chunks = [];
    let length = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > end - start + 1) throw Error('预览响应超过请求范围');
        chunks.push(value);
      }
      if (length !== end - start + 1) throw Error('预览响应截断');
      const bytes = new Uint8Array(length);
      let at = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, at);
        at += chunk.length;
      }
      return bytes;
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
  }
  async getSize() {
    if (this.size === null) {
      if (!this.sizePending) this.sizePending = this.range(0, 0);
      await this.sizePending;
    }
    return this.size;
  }
  async page(index) {
    if (this.pages.has(index)) {
      const bytes = this.pages.get(index);
      this.pages.delete(index);
      this.pages.set(index, bytes);
      return bytes;
    }
    if (this.pending.has(index)) return this.pending.get(index);
    const promise = this.tail.then(async () => {
      const start = index * 65536,
        end = Math.min(this.size, start + 65536) - 1;
      const bytes = await this.range(start, end);
      this.pages.set(index, bytes);
      while (this.pages.size > 32) this.pages.delete(this.pages.keys().next().value);
      return bytes;
    });
    this.tail = promise.catch(() => {});
    this.pending.set(index, promise);
    try {
      return await promise;
    } finally {
      this.pending.delete(index);
    }
  }
  async read(start, end) {
    await this.getSize();
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end <= start ||
      end > this.size ||
      end - start > 4 * 1024 * 1024
    )
      throw Error('预览读取范围无效');
    const bytes = new Uint8Array(end - start);
    for (let at = start; at < end; ) {
      const page = await this.page(Math.floor(at / 65536)),
        offset = at % 65536,
        count = Math.min(page.length - offset, end - at);
      bytes.set(page.subarray(offset, offset + count), at - start);
      at += count;
    }
    return bytes;
  }
  dispose() {
    this.controller.abort();
    this.pages.clear();
  }
}
