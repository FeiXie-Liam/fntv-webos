'use strict';
// The bundled audio-only WASM contains no video decoders and no encoders.
class LocalAudioDecoderClient {
  constructor() {
    this.worker = new Worker('audio-codec-worker.js');
    this.pending = new Map();
    this.id = 0;
    this.closed = false;
    this.worker.onmessage = ({ data }) => {
      const promise = this.pending.get(data.id);
      if (!promise) return;
      this.pending.delete(data.id);
      clearTimeout(promise.timer);
      data.error ? promise.reject(Error(data.error)) : promise.resolve(data.frames || []);
    };
    this.worker.onerror = (e) => {
      this.fail(Error(e.message || '本地音频解码失败'));
    };
  }
  call(data, transfer = []) {
    if (this.closed) return Promise.reject(Error('音频解码已关闭'));
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const timer = setTimeout(
        () => this.fail(Error('本地音频解码超时')),
        data.type === 'init' ? 10000 : 5000,
      );
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.worker.postMessage({ ...data, id }, transfer);
      } catch (error) {
        this.fail(error);
      }
    });
  }
  init(codec, config) {
    return this.call({ type: 'init', codec, config });
  }
  decode(packets, flush = false) {
    return this.call(
      { type: flush ? 'flush' : 'decode', packets },
      packets.map((p) => p.data),
    );
  }
  fail(error) {
    if (this.closed) return;
    this.closed = true;
    this.worker.terminate();
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(error);
    }
    this.pending.clear();
  }
  close() {
    this.fail(Error('音频解码已取消'));
  }
}
class BundledAudioDecoder extends Mediabunny.CustomAudioDecoder {
  static supports(codec) {
    return /^(dts|truehd|mlp|ac3|ac-3|eac3|ec-3)$/i.test(codec || '');
  }
  async init() {
    this.closed = false;
    this.batch = [];
    this.batchDuration = 0;
    this.client = new LocalAudioDecoderClient();
    await this.client.init(this.codec, this.config);
  }
  async submit(flush = false) {
    if (this.closed) return;
    const batch = this.batch;
    this.batch = [];
    this.batchDuration = 0;
    const frames = await this.client.decode(batch, flush);
    if (this.closed) return;
    for (const frame of frames)
      this.onSample(
        new Mediabunny.AudioSample({
          data: frame.data,
          format: 'f32',
          numberOfChannels: 2,
          sampleRate: 48000,
          timestamp: frame.timestamp,
        }),
      );
  }
  decode(packet) {
    this.batch.push({ timestamp: packet.timestamp, data: packet.data.slice().buffer });
    this.batchDuration += Math.max(0, packet.duration || 0);
    if (this.batchDuration >= 0.04 || this.batch.length >= (this.codec === 'truehd' ? 48 : 4))
      return this.submit();
  }
  flush() {
    return this.submit(true);
  }
  close() {
    this.closed = true;
    this.batch = [];
    this.client?.close();
  }
}
Mediabunny.registerDecoder(BundledAudioDecoder);
