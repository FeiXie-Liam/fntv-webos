'use strict';

// 保留压缩视频包，只缩放时间戳后交给电视的 MSE 原生解码器；不启用视频编码或软件视频解码。
let hardwareRatePlayback = null;
function useHardwareRate(p, rate = playbackRate) {
  return (
    !!p &&
    !p.disableHardwareRate &&
    p.decoder !== 'software' &&
    rate >= 0.5 &&
    rate <= 2 &&
    /^(h264|hevc|h265|vp9|av1)$/i.test(p.v.codec_name || '')
  );
}
function nominalVideoDuration(v) {
  if (!/mkv|matroska/i.test(v.wrapper || '')) return 0;
  const match = String(v.r_frame_rate || v.avg_frame_rate || '').match(/([\d.]+)(?:\/(\d+))?/);
  if (!match) return 0;
  let fps = Number(match[1]) / (Number(match[2]) || 1);
  for (const exact of [24000 / 1001, 30000 / 1001, 60000 / 1001, 120000 / 1001])
    if (Math.abs(fps - exact) < 0.01) fps = exact;
  return fps > 0 && fps <= 240 ? 1 / fps : 0;
}
class HardwareRatePlayback {
  constructor(p, position) {
    this.p = p;
    this.position = position;
    this.rate = playbackRate;
    this.duration = Number(p.v.duration || p.file?.duration || 0);
    this.disposed = false;
    this.started = false;
    this.listeners = [];
    this.audioTracks = [];
    this.nativeRateMode = true;
    this.timelineOffset = 0;
    this.generation = 1;
    this.packetCache = new Map();
    this.packetNext = new Map();
    this.packetBytes = 0;
    this.frameDuration = nominalVideoDuration(p.v);
  }
  get currentTime() {
    return !this.started
      ? this.position
      : Math.min(
          this.duration,
          this.origin + (nativeVideo.currentTime - this.timelineOffset) * this.rate,
        );
  }
  set currentTime(value) {
    if (Math.abs(value - this.currentTime) < 0.1) return;
    this.seekTo(Math.max(0, Math.min(this.duration - 0.1, value))).catch((e) => this.onError(e));
  }
  get playbackRate() {
    return this.rate;
  }
  set playbackRate(value) {
    if (value !== this.rate && value !== this.transition?.rate) {
      playbackRate = value;
      this.changeRate(value).catch((e) => this.onError(e));
    }
  }
  get paused() {
    return nativeVideo.paused;
  }
  get seeking() {
    return !this.started || nativeVideo.seeking;
  }
  get ended() {
    return nativeVideo.ended;
  }
  get readyState() {
    return this.started ? nativeVideo.readyState : 0;
  }
  get videoWidth() {
    return nativeVideo.videoWidth;
  }
  get videoHeight() {
    return nativeVideo.videoHeight;
  }
  get muted() {
    return nativeVideo.muted;
  }
  set muted(value) {
    nativeVideo.muted = value;
  }
  pause() {
    nativeVideo.pause();
  }
  play() {
    return nativeVideo.play();
  }
  listen(name, callback) {
    nativeVideo.addEventListener(name, callback);
    this.listeners.push([name, callback]);
  }
  reload(position) {
    loadPlayback(position).catch(fail);
  }
  buffered(time) {
    const ranges = this.sourceBuffer?.buffered;
    for (let i = 0; ranges && i < ranges.length; i++)
      if (time >= ranges.start(i) && time + 0.08 <= ranges.end(i)) return true;
    return false;
  }
  cachePacket(packet, previous) {
    const id = packet.sequenceNumber ?? packet.timestamp;
    if (previous) this.packetNext.set(previous.sequenceNumber ?? previous.timestamp, id);
    if (this.packetCache.has(id)) return;
    // 保留 Input 返回的包身份；Mediabunny 的 getNextPacket 不接受 clone 得到的包。
    const copy = packet;
    this.packetCache.set(id, copy);
    this.packetBytes += copy.data.byteLength;
    if (this.packetCache.size % 32 !== 0 && this.packetBytes < 80 * 1024 * 1024) return;
    const entries = [...this.packetCache.entries()].sort(
      (a, b) => a[1].sequenceNumber - b[1].sequenceNumber,
    );
    const threshold = this.currentTime - 18;
    let keep = 0;
    for (let i = 1; i < entries.length; i++)
      if (entries[i][1].type === 'key' && entries[i][1].timestamp <= threshold) keep = i;
    if (this.packetBytes > 80 * 1024 * 1024 && keep === 0)
      keep = entries.findIndex(([, p], i) => i > 0 && p.type === 'key');
    for (let i = 0; i < keep; i++) {
      this.packetCache.delete(entries[i][0]);
      this.packetNext.delete(entries[i][0]);
      this.packetBytes -= entries[i][1].data.byteLength;
    }
  }
  cachedKey(position) {
    let found = null;
    for (const packet of this.packetCache.values())
      if (
        packet.type === 'key' &&
        packet.timestamp <= position &&
        (!found || packet.timestamp > found.timestamp)
      )
        found = packet;
    if (!found) return null;
    if (Math.abs(found.timestamp - position) < 0.001) return found;
    // 缓存里“更早的关键帧”并不代表目标已缓存；远距离跳转必须直接读取目标 GOP。
    const ordered = [...this.packetCache.values()].sort(
      (a, b) => a.sequenceNumber - b.sequenceNumber,
    );
    const index = ordered.indexOf(found);
    for (let i = index; i < ordered.length; i++) {
      if (
        i > index &&
        this.packetNext.get(ordered[i - 1].sequenceNumber ?? ordered[i - 1].timestamp) !==
          (ordered[i].sequenceNumber ?? ordered[i].timestamp)
      )
        return null;
      if (ordered[i].timestamp + ordered[i].duration >= position) return found;
    }
    return null;
  }
  async *packetsFrom(sink, first) {
    const cached = [...this.packetCache.values()].sort(
      (a, b) => a.sequenceNumber - b.sequenceNumber,
    );
    const index = cached.findIndex(
      (p) => p.sequenceNumber === first.sequenceNumber && p.timestamp === first.timestamp,
    );
    if (index < 0 || typeof sink.getNextPacket !== 'function') {
      yield* sink.packets(first);
      return;
    }
    const run = [];
    for (let i = index; i < cached.length; i++) {
      if (
        run.length &&
        this.packetNext.get(run[run.length - 1].sequenceNumber ?? run[run.length - 1].timestamp) !==
          (cached[i].sequenceNumber ?? cached[i].timestamp)
      )
        break;
      run.push(cached[i]);
    }
    yield* run;
    const next = await sink.getNextPacket(run[run.length - 1]);
    if (next) yield* sink.packets(next);
  }
  async warmPackets() {
    // 高码率原片优先让音视频共用当前数据窗口，避免预读远处数据挤掉热缓存。
    if (Number(this.p.v.bps) > 30000000) return;
    while (!this.disposed) {
      if (this.transition || !this.started) {
        await new Promise((r) => setTimeout(r, 100));
        continue;
      }
      const position = this.currentTime,
        ahead = Math.max(
          6,
          Math.min(24, (40 * 1024 * 1024 * 8) / (Number(this.p.v.bps) || 14000000)),
        ),
        target = Math.min(this.duration, position + ahead);
      if (this.warmUntil >= target - 1) {
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }
      const epoch = this.warmEpoch;
      const first = this.cachedKey(position) || (await this.sink.getKeyPacket(position));
      if (!first) return;
      let previous = null;
      for await (const packet of this.packetsFrom(this.sink, first)) {
        if (this.disposed || this.transition || epoch !== this.warmEpoch) break;
        this.cachePacket(packet, previous);
        previous = packet;
        this.warmUntil = packet.timestamp;
        if (packet.timestamp >= target) break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  async seekTo(position) {
    const target = this.timelineOffset + (position - this.origin) / this.rate;
    if (
      !this.transition &&
      position >= this.origin &&
      target >= this.timelineOffset &&
      this.buffered(target)
    ) {
      nativeVideo.currentTime = target;
      log('hardwareRateControl', { kind: 'seek-buffered', milliseconds: 0, position });
      return;
    }
    return this.transitionTo(position, this.rate, 'seek');
  }
  changeRate(rate) {
    if (rate === this.rate && !this.transition) return Promise.resolve();
    return this.transitionTo(this.currentTime, rate, 'rate');
  }
  async transitionTo(position, rate, kind) {
    if (this.disposed) return;
    if (this.transition) {
      // 连续按键只保留最后一个目标，避免并发操作同一个 SourceBuffer。
      this.nextControl = { position, rate, kind };
      return this.transition.promise.then(() => {
        const next = this.nextControl;
        this.nextControl = null;
        if (next) return this.transitionTo(next.position, next.rate, next.kind);
      });
    }
    const control = { position, rate, kind, at: performance.now(), paused: nativeVideo.paused };
    control.promise = new Promise((resolve, reject) => {
      control.resolve = resolve;
      control.reject = reject;
    });
    this.transition = control;
    this.warmEpoch = (this.warmEpoch || 0) + 1;
    this.warmUntil = 0;
    const frozenClock = {
      currentTime: position,
      paused: true,
      seeking: true,
      readyState: 0,
      onAudioPrepared: () => this.tryCommit(),
      nativeRateMode: true,
      onError: (error) => this.onError(error),
    };
    control.audio = new NativeAudioBridge(this.p, position, frozenClock);
    control.timer = setTimeout(() => this.onError(Error('播放调整超时')), 4000);
    control.poll = setInterval(() => {
      if (kind === 'rate') control.audio.position = this.currentTime;
      this.tryCommit();
    }, 20);
    (async () => {
      const first =
        this.cachedKey(position) ||
        (await this.sink.getKeyPacket(position)) ||
        (await this.sink.getFirstPacket());
      if (!first || this.disposed || this.transition !== control) return;
      control.first = first;
      this.generation++;
      this.iterator?.return().catch(() => {});
      await this.output.cancel();
      if (this.disposed || this.transition !== control) return;
      const sb = this.sourceBuffer;
      // 大原片分块提交时可能停在 mdat 中间；重置解析状态后才能切换时间戳偏移。
      sb.abort();
      control.offset = sb.buffered.length
        ? sb.buffered.end(sb.buffered.length - 1) + 0.5
        : nativeVideo.currentTime + 0.5;
      sb.timestampOffset = control.offset;
      this.mediaSource.duration = Math.max(
        this.mediaSource.duration,
        control.offset + (this.duration - first.timestamp) / rate,
      );
      const B = Mediabunny,
        source = new B.EncodedVideoPacketSource(this.track.codec);
      const output = new B.Output({
        format: new B.Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: 0.4 }),
        target: new B.AppendOnlyStreamTarget(
          new WritableStream({ write: (data) => this.append(data) }),
        ),
      });
      this.output = output;
      output.addVideoTrack(source);
      await output.start();
      this.pump(this.sink, first, source, this.config, {
        origin: first.timestamp,
        rate,
        generation: this.generation,
        output,
        control,
      }).catch((error) => this.onError(error));
    })().catch((error) => this.onError(error));
    return control.promise;
  }
  tryCommit() {
    const control = this.transition;
    if (!control?.first || control.offset === undefined || this.disposed) return;
    const position = control.kind === 'rate' ? this.currentTime : control.position;
    const target = control.offset + (position - control.first.timestamp) / control.rate;
    const audio = control.audio,
      first = audio.queue[0],
      last = audio.queue[audio.queue.length - 1];
    if (
      !this.buffered(target) ||
      !first ||
      !last ||
      first.timestamp > position ||
      last.timestamp + last.duration < position + 0.08
    )
      return;
    this.bridge.dispose();
    this.bridge = audio;
    audio.video = this;
    nativeAudioBridge = audio;
    this.p.localAudio = true;
    this.origin = control.first.timestamp;
    this.timelineOffset = control.offset;
    this.rate = control.rate;
    this.position = position;
    this.transition = null;
    clearTimeout(control.timer);
    clearInterval(control.poll);
    nativeVideo.currentTime = target;
    if (!control.paused) nativeVideo.play().catch(fail);
    audio.seek(position);
    audio.resume();
    log('hardwareRateControl', {
      kind: control.kind,
      milliseconds: performance.now() - control.at,
      position,
      rate: this.rate,
    });
    control.resolve();
  }
  async append(data, generation = this.generation) {
    if (this.disposed) throw Error('播放已取消');
    const sb = this.sourceBuffer;
    const update = (operation) =>
      new Promise((resolve, reject) => {
        const done = () => {
          cleanup();
          this.disposed ? reject(Error('播放已取消')) : resolve();
        };
        const error = () => {
          cleanup();
          reject(Error('电视无法处理此视频分段'));
        };
        const cleanup = () => {
          sb.removeEventListener('updateend', done);
          sb.removeEventListener('error', error);
          sb.removeEventListener('abort', error);
        };
        sb.addEventListener('updateend', done);
        sb.addEventListener('error', error);
        sb.addEventListener('abort', error);
        try {
          operation();
        } catch (e) {
          cleanup();
          reject(e);
        }
      });
    const evict = async () => {
      const behind = Number(this.p.v.bps) > 30000000 ? 2 : 10;
      const key = this.cachedKey(this.currentTime - behind);
      const cutoff = Math.max(
        this.timelineOffset - 0.01,
        key && key.timestamp >= this.origin
          ? this.timelineOffset + (key.timestamp - this.origin) / this.rate
          : 0,
      );
      if (cutoff > 0 && sb.buffered.length && sb.buffered.start(0) < cutoff - 0.1)
        await update(() => sb.remove(0, cutoff));
    };
    for (let offset = 0; offset < data.byteLength; offset += 256 * 1024) {
      if (this.disposed || generation !== this.generation) throw Error('分段已取消');
      const budget =
        nativeVideo.seeking || nativeVideo.readyState < 3
          ? 3
          : Math.max(
              0.5,
              Math.min(3, (8 * 1024 * 1024 * 8) / ((Number(this.p.v.bps) || 14000000) * this.rate)),
            );
      while (
        !this.transition &&
        this.started &&
        sb.buffered.length &&
        sb.buffered.end(sb.buffered.length - 1) - nativeVideo.currentTime > budget
      ) {
        if (this.disposed || generation !== this.generation) throw Error('分段已取消');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await evict();
      const part = data.subarray(offset, Math.min(data.byteLength, offset + 256 * 1024));
      this.lastAppendBytes = part.byteLength;
      for (let retry = 0; ; retry++) {
        try {
          await update(() => sb.appendBuffer(part));
          break;
        } catch (error) {
          if (
            error.name !== 'QuotaExceededError' ||
            retry >= 20 ||
            this.disposed ||
            generation !== this.generation
          )
            throw error;
          await new Promise((resolve) => setTimeout(resolve, 100));
          await evict();
        }
      }
      this.tryCommit();
    }
  }
  async open() {
    const B = Mediabunny;
    this.sourceCacheBytes = Number(this.p.v.bps) > 30000000 ? 32 * 1024 * 1024 : 8 * 1024 * 1024;
    this.input = new B.Input({
      source: new B.UrlSource(mediaUrl('/v/api/v1/media/range/' + this.p.v.media_guid), {
        maxCacheSize: this.sourceCacheBytes,
        parallelism: 2,
      }),
      formats: B.ALL_FORMATS,
    });
    const track = await this.input.getPrimaryVideoTrack();
    if (!track || this.disposed) throw Error('未找到可播放视频');
    const config = await track.getDecoderConfig();
    const mime = 'video/mp4; codecs=' + config?.codec;
    if (!config || typeof MediaSource !== 'function' || !MediaSource.isTypeSupported(mime))
      throw Error('电视不支持该片源的硬件倍速路径');
    const sink = new B.EncodedPacketSink(track),
      first = (await sink.getKeyPacket(this.position)) || (await sink.getFirstPacket());
    if (!first || this.disposed) throw Error('未找到视频关键帧');
    this.track = track;
    this.config = config;
    this.sink = sink;
    this.origin = first.timestamp;
    if (!this.duration) this.duration = await track.computeDuration();
    if (this.disposed) throw Error('播放已取消');
    // 音频在视频分段准备期间并行解码；音频时钟使用原始媒体时间。
    if (Number(this.p.v.bps) > 30000000)
      this.p.sharedDemux = { input: this.input, cacheBytes: this.sourceCacheBytes, owner: this };
    this.bridge = new NativeAudioBridge(this.p, this.position, this);
    nativeAudioBridge = this.bridge;
    nativeVideo.muted = true;
    nativeVideo.playbackRate = 1;
    this.mediaSource = new MediaSource();
    this.url = URL.createObjectURL(this.mediaSource);
    const opened = new Promise((resolve) =>
      this.mediaSource.addEventListener('sourceopen', resolve, { once: true }),
    );
    nativeVideo.src = this.url;
    nativeVideo.load();
    await opened;
    if (this.disposed) throw Error('播放已取消');
    this.sourceBuffer = this.mediaSource.addSourceBuffer(mime);
    this.mediaSource.duration = Math.max(0, (this.duration - this.origin) / this.rate);
    const source = new B.EncodedVideoPacketSource(track.codec);
    this.output = new B.Output({
      format: new B.Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: 0.4 }),
      target: new B.AppendOnlyStreamTarget(
        new WritableStream({ write: (data) => this.append(data) }),
      ),
    });
    this.output.addVideoTrack(source);
    const ready = new Promise((resolve) =>
      this.listen('canplay', () => {
        if (!this.started) {
          this.started = true;
          const offset = Math.max(0, (this.position - this.origin) / this.rate);
          if (Math.abs(nativeVideo.currentTime - offset) > 0.05) nativeVideo.currentTime = offset;
        }
        this.p.loaded = true;
        this.bridge.resume();
        resolve();
      }),
    );
    await this.output.start();
    this.pump(sink, first, source, config).catch((e) => this.onError(e));
    nativeVideo.play().catch((e) => {
      if (e.name !== 'AbortError') this.onError(e);
    });
    await ready;
    this.warmPackets().catch((error) => {
      if (!this.disposed) log('hardwareRatePrefetchError', error.message);
    });
    this.p.transport = 'local-hardware-rate';
    log('hardwareRateStarted', {
      rate: this.rate,
      codec: this.p.v.codec_name,
      width: this.p.v.width,
      height: this.p.v.height,
    });
  }
  async pump(
    sink,
    first,
    source,
    config,
    remux = {
      origin: this.origin,
      rate: this.rate,
      generation: this.generation,
      output: this.output,
    },
  ) {
    this.iterator = this.packetsFrom(sink, first);
    let previous = null;
    for await (const packet of this.iterator) {
      if (this.disposed || remux.generation !== this.generation) return;
      this.cachePacket(packet, previous);
      previous = packet;
      // HEVC CRA 后可能带有时间早于 CRA 的 RASL 帧。不能把负时间戳交给 MSE，
      // 否则它会重新要求随机访问帧，并丢弃直到下一个关键帧的整个片段。
      if (packet.timestamp < remux.origin - 0.000001) continue;
      while (
        !this.disposed &&
        remux.generation === this.generation &&
        packet.timestamp >
          (remux.control && this.transition === remux.control
            ? remux.control.position
            : this.currentTime) +
            (this.started ? 6 * remux.rate : 30)
      )
        await new Promise((r) => setTimeout(r, 20));
      if (this.disposed || remux.generation !== this.generation) return;
      try {
        await source.add(
          packet.clone({
            timestamp: (packet.timestamp - remux.origin) / remux.rate,
            duration: (this.frameDuration || packet.duration) / remux.rate,
          }),
          { decoderConfig: config },
        );
      } catch (error) {
        if (remux.generation === this.generation && !this.disposed) throw error;
        return;
      }
    }
    if (!this.disposed && remux.generation === this.generation) {
      await remux.output.finalize();
      if (this.mediaSource.readyState === 'open') this.mediaSource.endOfStream();
    }
  }
  onError(error) {
    if (this.disposed || state.play !== this.p) return;
    const position = this.currentTime;
    log('hardwareRateError', error.message);
    log('hardwareRateBuffer', {
      origin: this.origin,
      position: this.currentTime,
      nativeTime: nativeVideo.currentTime,
      lastAppendBytes: this.lastAppendBytes,
      buffered: this.sourceBuffer
        ? Array.from({ length: this.sourceBuffer.buffered.length }, (_, i) => [
            this.sourceBuffer.buffered.start(i),
            this.sourceBuffer.buffered.end(i),
          ])
        : [],
    });
    this.p.disableHardwareRate = true;
    playbackRate = 1;
    localStorage.setItem('fntv.speed', '1');
    this.p.rateStatus = 'unsupported';
    notify('当前硬件倍速无法继续，已恢复 1×：' + error.message);
    loadPlayback(position).catch(fail);
  }
  selectAudio(guid) {
    this.p.audioGuid = guid;
    this.bridge.dispose();
    this.bridge = new NativeAudioBridge(this.p, this.currentTime, this);
    nativeAudioBridge = this.bridge;
    this.bridge.resume();
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.transition) {
      clearTimeout(this.transition.timer);
      clearInterval(this.transition.poll);
      this.transition.audio.dispose();
      this.transition.resolve();
      this.transition = null;
    }
    this.listeners.forEach(([name, callback]) => nativeVideo.removeEventListener(name, callback));
    this.bridge?.dispose();
    if (nativeAudioBridge === this.bridge) nativeAudioBridge = null;
    this.input?.dispose();
    if (this.p.sharedDemux?.owner === this) this.p.sharedDemux = null;
    this.packetCache.clear();
    this.packetNext.clear();
    this.packetBytes = 0;
    this.iterator?.return().catch(() => {});
    if (typeof this.output?.cancel === 'function') this.output.cancel().catch(() => {});
    try {
      if (this.sourceBuffer?.updating) this.sourceBuffer.abort();
    } catch (e) {}
    if (this.url) URL.revokeObjectURL(this.url);
  }
}
const cleanupBeforeHardwareRate = cleanupVideo;
cleanupVideo = function () {
  hardwareRatePlayback?.dispose();
  hardwareRatePlayback = null;
  video = softwarePlayback || nativeVideo;
  cleanupBeforeHardwareRate();
};
const loadBeforeHardwareRate = loadPlayback;
loadPlayback = async function (resume) {
  const p = state.play;
  if (!useHardwareRate(p)) return loadBeforeHardwareRate(resume);
  cleanupVideo();
  const generation = state.generation;
  await configureRelay();
  if (state.play !== p || state.generation !== generation) return;
  p.start = 0;
  p.loaded = false;
  p.playLink = '/v/api/v1/media/range/' + p.v.media_guid;
  p.subtitleGuid = preferredSubtitle(p);
  p.nativeRate = null;
  const engine = new HardwareRatePlayback(p, resume);
  hardwareRatePlayback = engine;
  video = engine;
  let timer;
  try {
    await Promise.race([
      engine.open(),
      new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(Error('硬件倍速启动超时')), 6000);
      }),
    ]);
    if (engine.disposed || state.play !== p) return;
    updatePlayingInfo();
    if (p.subtitleGuid !== '_no_display_') await loadSubtitle(p.subtitleGuid, true);
  } catch (error) {
    engine.onError(error);
  } finally {
    clearTimeout(timer);
  }
};
const nativeRateBeforeHardwareRate = requestNativeRate;
requestNativeRate = async function (rate) {
  const p = state.play;
  if (hardwareRatePlayback || useHardwareRate(p, rate)) {
    if (hardwareRatePlayback) {
      playbackRate = rate;
      return hardwareRatePlayback.changeRate(rate);
    }
    const position = video.currentTime;
    playbackRate = rate;
    await loadPlayback(position);
    return;
  }
  return nativeRateBeforeHardwareRate(rate);
};
const audioPanelBeforeHardwareRate = audioPanel;
audioPanel = function () {
  if (!hardwareRatePlayback) return audioPanelBeforeHardwareRate();
  const engine = hardwareRatePlayback,
    p = engine.p,
    tracks = p.streams.audio_streams.filter((a) => a.media_guid === p.v.media_guid);
  panel(
    '音轨',
    tracks
      .map(
        (a) =>
          '<button class="choice" data-hardware-audio="' +
          esc(a.guid) +
          '" role="radio" aria-checked="' +
          (a.guid === p.audioGuid) +
          '">' +
          esc([a.title, a.language, a.codec_name?.toUpperCase()].filter(Boolean).join(' · ')) +
          '</button>',
      )
      .join(''),
  );
  dialog.querySelectorAll('[data-hardware-audio]').forEach(
    (button) =>
      (button.onclick = () => {
        if (state.play === p && hardwareRatePlayback === engine)
          engine.selectAudio(button.dataset.hardwareAudio);
        closePanel();
      }),
  );
};
$('#audio').onclick = () => audioPanel();
Object.assign(window.fntv, { loadPlayback, audioPanel, useHardwareRate });
