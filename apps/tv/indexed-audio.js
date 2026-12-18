'use strict';
function parseIndexedAudio(buffer) {
  if (buffer.byteLength < 4) throw Error('音频数据不完整');
  const view = new DataView(buffer),
    size = view.getUint32(0, true);
  if (size > 512 * 1024 || size + 4 > buffer.byteLength) throw Error('音频索引长度无效');
  const metadata = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, size)));
  if (!Array.isArray(metadata.packets) || metadata.packets.length > 4096)
    throw Error('音频索引无效');
  let offset = 4 + size;
  const packets = metadata.packets.map((packet) => {
    if (
      !Number.isSafeInteger(packet.length) ||
      packet.length < 1 ||
      packet.length > 4 * 1024 * 1024 ||
      offset + packet.length > buffer.byteLength ||
      !Number.isFinite(packet.timestamp)
    )
      throw Error('音频包无效');
    const data = buffer.slice(offset, offset + packet.length);
    offset += packet.length;
    return { timestamp: packet.timestamp, duration: packet.duration, data };
  });
  if (offset !== buffer.byteLength) throw Error('音频数据长度不匹配');
  return { ...metadata, packets };
}
function indexedAudioCodec(name) {
  const c = String(name || '').toLowerCase();
  if (/truehd/.test(c)) return 'truehd';
  if (/mlp/.test(c)) return 'mlp';
  if (/eac3|ec-3|e-ac-3/.test(c)) return 'eac3';
  if (/ac3|ac-3/.test(c)) return 'ac3';
  if (/dts|dca/.test(c)) return 'dts';
  return '';
}
class IndexedAudioSource {
  constructor(p, start) {
    this.p = p;
    this.time = Math.max(0, start - 0.15);
    this.cursor = null;
    this.ended = false;
    this.closed = false;
    this.controllers = new Set();
    this.client = null;
    this.first = null;
    this.stats = { bytes: 0, chunks: 0 };
    const track = p.streams.audio_streams.find((a) => a.guid === p.audioGuid);
    this.track = track;
    this.codec = indexedAudioCodec(track?.codec_name) || 'dts';
    this.config = {
      sampleRate: Number(track?.sample_rate) || 48000,
      numberOfChannels: Number(track?.channels) || 2,
    };
  }
  async read() {
    if (this.closed) throw Error('音频读取已取消');
    const controller = new AbortController();
    this.controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const url = mediaUrl(
          '/local/audio?media=' +
            encodeURIComponent(this.p.v.media_guid) +
            '&track=' +
            this.track.index +
            '&time=' +
            this.time +
            '&seconds=' +
            (this.stats.chunks === 0 ? '.5' : '.9') +
            (this.cursor ? '&cursor=' + encodeURIComponent(JSON.stringify(this.cursor)) : ''),
        ),
        response = await fetch(url, { signal: controller.signal });
      if (!response.ok) {
        const error = Error('音频索引读取失败（HTTP ' + response.status + '）');
        error.code = 'INDEXED_AUDIO_UNSUPPORTED';
        throw error;
      }
      const buffer = await response.arrayBuffer();
      this.stats.bytes += buffer.byteLength;
      this.stats.chunks++;
      const result = parseIndexedAudio(buffer);
      this.cursor = result.cursor;
      this.ended = result.ended;
      const last = result.packets[result.packets.length - 1];
      if (last) this.time = Math.max(0, last.timestamp + (last.duration || 0));
      return result;
    } finally {
      clearTimeout(timer);
      this.controllers.delete(controller);
    }
  }
  async open() {
    try {
      this.client = new LocalAudioDecoderClient();
      const [first] = await Promise.all([this.read(), this.client.init(this.codec, this.config)]);
      this.first = first;
      if (this.closed) throw Error('音频读取已取消');
      if (!this.first.packets.length) throw Error('音轨没有可读取的数据');
    } catch (e) {
      if (!this.closed && e.name !== 'AbortError') e.code = 'INDEXED_AUDIO_UNSUPPORTED';
      throw e;
    }
  }
  async *samples() {
    try {
      let chunk = this.first;
      for (;;) {
        if (this.closed) return;
        const ended = this.ended;
        const previous = this.cursor;
        // 下一段读取与当前解码并行；将错误转成值，避免暂停期间未消费造成未处理拒绝。
        const next = ended
          ? null
          : this.read().then(
              (value) => ({ value }),
              (error) => ({ error }),
            );
        const frames = await this.client.decode(chunk.packets, ended);
        if (this.closed) return;
        for (const frame of frames)
          yield new Mediabunny.AudioSample({
            data: frame.data,
            format: 'f32',
            numberOfChannels: 2,
            sampleRate: 48000,
            timestamp: frame.timestamp,
          });
        if (ended) return;
        const result = await next;
        if (result.error) throw result.error;
        chunk = result.value;
        if (!chunk.packets.length && JSON.stringify(previous) === JSON.stringify(this.cursor))
          throw Error('音频索引未前进');
      }
    } finally {
      this.dispose();
    }
  }
  dispose() {
    if (this.closed) return;
    this.closed = true;
    this.controllers.forEach((c) => c.abort());
    this.controllers.clear();
    this.client?.close();
  }
}
// Keep compressed audio moving out of the shared MKV cache while the previous batch
// is decoded and time-stretched. Only the small selected audio payloads cross
// the worker boundary. Video and other tracks stay with the original Input.
async function* sharedAudioSamples(track, start, source, stats, codec, depth) {
  const client = (source.client = new LocalAudioDecoderClient());
  const sink = new Mediabunny.EncodedPacketSink(track);
  const from = Math.max(0, start - 0.15);
  const pending = [];
  let done = false;
  try {
    const [first] = await Promise.all([
      sink.getPacket(from).then((packet) => packet || sink.getFirstPacket()),
      track.getDecoderConfig().then((config) => {
        if (source.closed) throw Error('音频读取已取消');
        if (!config) throw Error('音频解码参数缺失');
        return client.init(codec, config);
      }),
    ]);
    if (source.closed) return;
    if (!first) throw Error('音轨为空');
    const packets = (source.packets = sink.packets(first));
    async function batch() {
      if (done || source.closed) return {};
      const group = [];
      let bytes = 0;
      while (!source.closed && group.length < 16 && bytes < 256 * 1024) {
        const result = await packets.next();
        if (source.closed) return {};
        if (result.done) {
          done = true;
          break;
        }
        const packet = result.value;
        if (packet.data.length > 4 * 1024 * 1024) throw Error('音频包过大');
        group.push({ timestamp: packet.timestamp, data: packet.data.slice().buffer });
        bytes += packet.data.length;
        if (packet.timestamp - group[0].timestamp >= 0.115) break;
      }
      if (source.closed) return {};
      const counter = codec + 'Batches';
      stats[counter] = (stats[counter] || 0) + 1;
      return {
        decoded: client.decode(group, done).then(
          (frames) => ({ frames }),
          (error) => ({ error }),
        ),
      };
    }
    // Serialise demux only. Up to three batches can be in flight in total.
    let tail = Promise.resolve();
    const queue = () => {
      tail = tail.then(batch).catch((error) => {
        done = true;
        return { error };
      });
      pending.push(tail);
    };
    const refill = () => {
      const target = depth();
      stats.batchDepth = target;
      while (!done && pending.length < target) queue();
    };
    refill();
    while (pending.length && !source.closed) {
      const item = await pending.shift();
      if (source.closed) return;
      if (item.error) throw item.error;
      if (!item.decoded) break;
      const { frames, error } = await item.decoded;
      if (source.closed) return;
      if (error) throw error;
      refill();
      for (const frame of frames) {
        if (source.closed) return;
        yield new Mediabunny.AudioSample({
          data: frame.data,
          format: 'f32',
          numberOfChannels: 2,
          sampleRate: 48000,
          timestamp: frame.timestamp,
        });
      }
    }
  } finally {
    source.stopDecoder();
  }
}
async function openLocalAudioSamples(p, start, register) {
  const shared = p.sharedDemux;
  if (shared) {
    let iterator = null;
    const source = {
      closed: false,
      stopDecoder() {
        this.packets?.return().catch(() => {});
        this.packets = null;
        this.client?.close();
        this.client = null;
      },
      dispose() {
        this.closed = true;
        this.stopDecoder();
        iterator?.return().catch(() => {});
      },
    };
    register?.(source);
    shared.audioTracks ||= shared.input.getAudioTracks();
    const tracks = await shared.audioTracks;
    if (source.closed) throw Error('音频读取已取消');
    const list = p.streams.audio_streams.filter((a) => a.media_guid === p.v.media_guid),
      index = list.findIndex((a) => a.guid === p.audioGuid),
      track = tracks[Math.max(0, index)];
    if (!track) throw Error('未找到所选音轨');
    const codec = indexedAudioCodec(list[index]?.codec_name);
    if (
      codec &&
      typeof track.getCodec === 'function' &&
      indexedAudioCodec(await track.getCodec()) === codec
    ) {
      if (source.closed) throw Error('音频读取已取消');
      const owner = shared.owner;
      const depth = () => owner.budget.batchDepth(owner.transition?.rate ?? owner.rate);
      iterator = sharedAudioSamples(track, start, source, p.audioStats || {}, codec, depth);
      return { input: source, iterator, reader: 'shared-' + codec };
    }
    iterator = new Mediabunny.AudioSampleSink(track).samples(Math.max(0, start - 0.15));
    return { input: source, iterator, reader: 'shared-container' };
  }
  const selectedAudio = p.streams.audio_streams.find((a) => a.guid === p.audioGuid);
  const indexed =
    relayConfig?.features?.indexedAudio &&
    !!indexedAudioCodec(selectedAudio?.codec_name) &&
    (/mkv|matroska/i.test(p.v.wrapper || '') || /\.mkv$/i.test(p.file?.file_name || ''));
  if (indexed) {
    const source = new IndexedAudioSource(p, start);
    register?.(source);
    try {
      await source.open();
      return { input: source, iterator: source.samples(), reader: 'indexed' };
    } catch (e) {
      source.dispose();
      if (e.code !== 'INDEXED_AUDIO_UNSUPPORTED') throw e;
      log('indexedAudioFallback', e.message);
    }
  }
  const B = Mediabunny,
    input = new B.Input({
      source: new B.UrlSource(mediaUrl('/v/api/v1/media/range/' + p.v.media_guid), {
        maxCacheSize: 8 * 1024 * 1024,
        parallelism: 1,
        getRetryDelay: (n) => (n < 2 ? 1 : null),
      }),
      formats: B.ALL_FORMATS,
    });
  register?.(input);
  try {
    const tracks = await input.getAudioTracks(),
      list = p.streams.audio_streams.filter((a) => a.media_guid === p.v.media_guid),
      index = list.findIndex((a) => a.guid === p.audioGuid),
      track = tracks[Math.max(0, index)];
    if (!track) throw Error('未找到所选音轨');
    return {
      input,
      iterator: new B.AudioSampleSink(track).samples(Math.max(0, start - 0.3)),
      reader: 'container',
    };
  } catch (e) {
    input.dispose();
    throw e;
  }
}
