'use strict';

// 保留压缩视频包，缩放封装时间戳并同步 HEVC 参数集帧率声明，交给电视 MSE 硬解；不编码视频。
let hardwareRatePlayback = null;
function directNeedsOriginalSpeed(p) {
  return !!p && p.decoder !== 'software' && playbackPlan(p, 1).originalOnly;
}
function useHardwareRate(p, rate = playbackRate) {
  return !!p && playbackPlan(p, rate).engine === 'mse';
}
function nominalVideoDuration(v) {
  if (!/mkv|matroska/i.test(v.wrapper || '')) return 0;
  let fps = sourceFrameRate(v);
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
    this.pendingUpdates = new Set();
    this.plan = playbackPlan(p, this.rate);
    this.readRanges = [];
    this.packetCacheLimit = this.plan.packetsMiB * 1048576;
    this.frameDuration = nominalVideoDuration(p.v);
    // 电视写入领先过多会把音频仍需读取的 Cluster 挤出共享缓存。
    this.appendBudgetBytes = playbackLimits.appendMiB * 1048576;
    this.appendChunkBytes = 1024 * 1024;
    this.acceptedSinceQuota = 0;
    this.timelineKeys = [];
    this.stats = p.hardwareStats = {
      quotaRetries: 0,
      controls: 0,
      lastControlMs: null,
      containerBytes: 0,
      repeatedBytes: 0,
    };
    this.budget = new PlaybackBudget(this.plan, this.stats);
  }
  recordRead(start, end) {
    if (
      this.disposed ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end <= start
    )
      return;
    this.stats.containerBytes += end - start;
    // 只保留最近的区间端点。每段重叠只计一次，不保留内容或 URL。
    const ranges = this.readRanges;
    const last = ranges[ranges.length - 1];
    if (last && last.end === start && ranges.length === 1) {
      last.end = end;
      return;
    }
    let from = start,
      to = end;
    for (let i = ranges.length - 1; i >= 0; i--) {
      const range = ranges[i];
      if (range.start > end || range.end < start) continue;
      this.stats.repeatedBytes += Math.min(range.end, end) - Math.max(range.start, start);
      from = Math.min(from, range.start);
      to = Math.max(to, range.end);
      ranges.splice(i, 1);
    }
    ranges.push({ start: from, end: to });
    if (ranges.length > 64) ranges.shift();
  }
  get currentTime() {
    if (this.transition) return this.transition.position;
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
    return this.transition?.paused ?? nativeVideo.paused;
  }
  get seeking() {
    return !this.started || !!this.transition || nativeVideo.seeking;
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
    if (this.transition) this.transition.paused = true;
    nativeVideo.pause();
  }
  play() {
    if (this.transition) {
      this.transition.paused = false;
      return Promise.resolve();
    }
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
    if (previous) {
      const previousId = previous.sequenceNumber ?? previous.timestamp;
      if (previousId !== id && this.packetCache.has(previousId))
        this.packetNext.set(previousId, id);
    }
    if (this.packetCache.has(id)) return;
    if (!this.packetCache.size && packet.type !== 'key') return;
    // 保留 Input 返回的包身份；Mediabunny 的 getNextPacket 不接受 clone 得到的包。
    const copy = packet;
    this.packetCache.set(id, copy);
    this.packetBytes += copy.data.byteLength;
    if (
      this.packetCache.size % 32 !== 0 &&
      this.packetBytes <= this.packetCacheLimit &&
      this.packetCache.size <= 4096
    )
      return;
    const entries = [...this.packetCache.entries()].sort(
      (a, b) => a[1].sequenceNumber - b[1].sequenceNumber,
    );
    const threshold = this.currentTime - 18;
    let keep = 0;
    for (let i = 1; i < entries.length; i++)
      if (entries[i][1].type === 'key' && entries[i][1].timestamp <= threshold) keep = i;
    let remaining = this.packetBytes;
    for (let i = 0; i < keep; i++) remaining -= entries[i][1].data.byteLength;
    while (
      (remaining > this.packetCacheLimit || entries.length - keep > 4096) &&
      keep < entries.length
    ) {
      const next = entries.findIndex(([, p], i) => i > keep && p.type === 'key');
      const end = next < 0 ? entries.length : next;
      for (let i = keep; i < end; i++) remaining -= entries[i][1].data.byteLength;
      keep = end;
    }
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
    let packet = this.packetCache.get(first.sequenceNumber ?? first.timestamp);
    if (
      !packet ||
      packet.timestamp !== first.timestamp ||
      typeof sink.getNextPacket !== 'function'
    ) {
      yield* sink.packets(first);
      return;
    }
    // 只持有当前包。整批缓存快照会跨越后续的容器迭代，令已经淘汰的数据仍存活数小时。
    const seen = new Set();
    for (;;) {
      const id = packet.sequenceNumber ?? packet.timestamp;
      seen.add(id);
      yield packet;
      const nextId = this.packetNext.get(id),
        next = this.packetCache.get(nextId);
      if (!next || seen.has(nextId) || seen.size >= 4096) break;
      packet = next;
    }
    const next = await sink.getNextPacket(packet);
    if (next) yield* sink.packets(next);
  }
  async warmPackets() {
    // 高码率原片优先让音视频共用当前数据窗口，避免预读远处数据挤掉热缓存。
    if (this.plan.compact) return;
    while (!this.disposed) {
      if (this.transition || !this.started || !this.stats.prefetch || nativeVideo.paused) {
        await new Promise((r) => setTimeout(r, 100));
        continue;
      }
      const position = this.currentTime,
        ahead = this.budget.warmSeconds(),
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
        if (this.disposed || this.transition || !this.stats.prefetch || epoch !== this.warmEpoch)
          break;
        this.cachePacket(packet, previous);
        previous = packet;
        this.warmUntil = packet.timestamp;
        if (packet.timestamp >= target) break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  async seekTo(position) {
    this.budget.reset();
    this.readRanges.length = 0;
    this.warmEpoch = (this.warmEpoch || 0) + 1;
    this.warmUntil = null;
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
    return this.transitionTo(
      position,
      this.nextControl?.rate ?? this.transition?.rate ?? this.rate,
      'seek',
    );
  }
  changeRate(rate) {
    if (rate === this.rate && !this.transition) return Promise.resolve();
    return this.transitionTo(this.currentTime, rate, 'rate');
  }
  async transitionTo(position, rate, kind, paused = nativeVideo.paused) {
    if (this.disposed) return;
    if (!this.sink) {
      if (kind === 'seek') this.position = position;
      this.rate = rate;
      return;
    }
    if (this.transition) {
      // 连续按键只保留最后一个目标，避免并发操作同一个 SourceBuffer。
      const active = this.transition;
      // 跳转后又选倍速时，保留最新跳转位置；仅切速才沿用提交后的时钟。
      this.nextControl =
        kind === 'rate' && this.nextControl?.kind === 'seek'
          ? { ...this.nextControl, rate }
          : { position, rate, kind };
      return (active.queuedPromise ||= active.promise.then(() => {
        const next = this.nextControl;
        this.nextControl = null;
        if (!next || this.disposed) return;
        if (next.kind === 'rate' && next.rate === this.rate) return;
        return this.transitionTo(
          next.kind === 'rate' ? this.currentTime : next.position,
          next.rate,
          next.kind,
          active.paused,
        );
      }));
    }
    const control = { position, rate, kind, at: performance.now(), paused };
    control.promise = new Promise((resolve, reject) => {
      control.resolve = resolve;
      control.reject = reject;
    });
    this.transition = control;
    // Immediately retire the paused timeline. While getKeyPacket is waiting
    // for the NAS, the old pump can no longer drain its buffered frames.
    // Letting it write without backpressure here exhausts webOS MSE quota.
    this.generation++;
    this.iterator?.return().catch(() => {});
    this.readRanges.length = 0;
    this.warmUntil = null;
    this.budget.reset();
    // 高码率片源不能保证新时间线读取快于仍在播放的旧时间线。
    // 冻结目标后并行准备音视频，避免追赶中的四秒超时及不必要的整片回退。
    nativeVideo.pause();
    this.bridge.dispose();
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
    control.audio = new NativeAudioBridge(this.p, position, frozenClock, rate);
    // 高码率长 GOP 需要读到下一关键帧才有完整分段。持续有视频进展时
    // 不用固定四秒中断，但无进展及总等待仍分别有界。
    control.progressAt = control.at;
    control.timer = setInterval(() => this.checkTransitionTimeout(), 100);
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
      await this.output.cancel();
      if (this.disposed || this.transition !== control) return;
      const sb = this.sourceBuffer;
      // 大原片分块提交时可能停在 mdat 中间；重置解析状态后才能切换时间戳偏移。
      sb.abort();
      control.offset = sb.buffered.length
        ? sb.buffered.end(sb.buffered.length - 1) + 0.5
        : nativeVideo.currentTime + 0.5;
      // 已停止旧时间线且无法回滚其音频；先释放它占用的解码缓冲，
      // 避免新旧高码率 GOP 同驻导致电视配额耗尽。压缩包缓存仍可复用。
      if (sb.buffered.length)
        await this.updateBuffer(() => sb.remove(0, sb.buffered.end(sb.buffered.length - 1)));
      if (this.disposed || this.transition !== control) return;
      sb.timestampOffset = control.offset;
      this.timelineKeys.length = 0;
      this.mediaSource.duration = Math.max(
        this.mediaSource.duration,
        control.offset + (this.duration - first.timestamp) / rate,
      );
      const B = Mediabunny,
        source = new B.EncodedVideoPacketSource(this.track.codec),
        generation = this.generation;
      const output = new B.Output({
        format: new B.Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: 0.4 }),
        target: new B.AppendOnlyStreamTarget(
          new WritableStream({ write: (data) => this.append(data, generation) }),
        ),
      });
      this.output = output;
      output.addVideoTrack(source);
      await output.start();
      this.runPump(this.sink, first, source, this.config, {
        origin: first.timestamp,
        rate,
        generation: this.generation,
        output,
        control,
      });
    })().catch((error) => {
      if (this.transition === control) this.onError(error);
    });
    return control.promise;
  }
  checkTransitionTimeout() {
    const control = this.transition;
    if (!control || this.disposed) return;
    const now = performance.now();
    if (now - control.at >= 12000 || now - control.progressAt >= 5000)
      this.onError(Error('播放调整超时'));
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
    clearInterval(control.timer);
    clearInterval(control.poll);
    nativeVideo.currentTime = target;
    const superseded =
      this.nextControl && (this.nextControl.kind === 'seek' || this.nextControl.rate !== this.rate);
    if (!superseded) {
      if (!control.paused) this.startVideo();
      audio.seek(position);
      audio.resume();
    }
    this.stats.controls++;
    this.stats.lastControlMs = Math.round(performance.now() - control.at);
    log('hardwareRateControl', {
      kind: control.kind,
      milliseconds: performance.now() - control.at,
      position,
      rate: this.rate,
    });
    control.resolve();
  }
  startVideo() {
    const generation = this.generation;
    nativeVideo.play().catch((error) => {
      // 连按倍速或马上跳转会先 pause，旧 play 的拒绝可能迟于新会话。
      if (this.disposed || generation !== this.generation || state.play !== this.p) return;
      if (error.name === 'AbortError' && (this.transition || nativeVideo.paused)) return;
      this.onError(error);
    });
  }
  updateBuffer(operation, generation = this.generation) {
    if (this.disposed) throw Error('播放已取消');
    const sb = this.sourceBuffer;
    return new Promise((resolve, reject) => {
      const done = () => {
        cleanup();
        this.disposed || generation !== this.generation ? reject(Error('分段已取消')) : resolve();
      };
      const error = () => {
        cleanup();
        reject(Error('电视无法处理此视频分段'));
      };
      const cleanup = () => {
        clearTimeout(timer);
        this.pendingUpdates.delete(cancel);
        sb.removeEventListener('updateend', done);
        sb.removeEventListener('error', error);
        sb.removeEventListener('abort', error);
      };
      const cancel = (error = Error('分段已取消')) => {
        cleanup();
        reject(error);
      };
      const timer = setTimeout(() => cancel(Error('电视视频缓冲响应超时')), 5000);
      this.pendingUpdates.add(cancel);
      sb.addEventListener('updateend', done);
      sb.addEventListener('error', error);
      sb.addEventListener('abort', error);
      try {
        if (this.disposed || generation !== this.generation) throw Error('分段已取消');
        operation();
      } catch (e) {
        cleanup();
        reject(e);
      }
    });
  }
  async evictPlayed(generation, pressure = false) {
    const sb = this.sourceBuffer;
    if (!sb.buffered.length || this.transition || this.disposed || generation !== this.generation)
      return false;
    // 压缩包缓存可能只够一两个 GOP，甚至已全部淘汰。回收电视缓冲只需要
    // 当前封装时间线上的关键帧时间，不应依赖缓存中还留有完整压缩包。
    const behind = this.budget.keepBehind(pressure);
    const limit = nativeVideo.currentTime - behind;
    let cutoff = this.timelineOffset - 0.01;
    for (let i = this.timelineKeys.length - 1; i >= 0; i--) {
      const time = this.timelineOffset + (this.timelineKeys[i] - this.origin) / this.rate;
      if (time <= limit) {
        // 留出时间戳量化误差，不能删掉当前 GOP 的解码入口。
        cutoff = Math.max(cutoff, time - 0.005);
        break;
      }
    }
    if (cutoff <= 0 || sb.buffered.start(0) >= cutoff - 0.1) return false;
    await this.updateBuffer(() => sb.remove(0, cutoff), generation);
    this.stats.evictions = (this.stats.evictions || 0) + 1;
    return true;
  }
  audioLead() {
    const queue = this.bridge?.running ? this.bridge.queue : null;
    const last = queue?.[queue.length - 1];
    return last ? last.timestamp + last.duration - this.currentTime : queue ? 0 : null;
  }
  sampleBudget() {
    const time = nativeVideo.currentTime;
    const ranges = nativeVideo.buffered;
    let buffer = 0;
    for (let i = 0; i < ranges.length; i++) {
      if (ranges.start(i) <= time && time < ranges.end(i)) {
        buffer = ranges.end(i) - time;
        break;
      }
    }
    const lead = this.audioLead();
    this.budget.observe({
      now: performance.now(),
      rate: this.rate,
      playing: this.started && !this.transition && !nativeVideo.paused && !nativeVideo.seeking,
      buffer,
      audio: lead == null ? null : lead / this.rate,
      waits: this.p.metrics?.waits || 0,
    });
  }
  writeAheadSeconds() {
    if (nativeVideo.seeking || nativeVideo.readyState < 3) return 3;
    return this.budget.videoAhead(this.rate, this.appendBudgetBytes, this.audioLead());
  }
  async append(data, generation = this.generation) {
    if (this.disposed) throw Error('播放已取消');
    const sb = this.sourceBuffer;
    const update = (operation) => this.updateBuffer(operation, generation);
    for (let offset = 0; offset < data.byteLength; ) {
      if (this.disposed || generation !== this.generation) throw Error('分段已取消');
      while (
        !this.transition &&
        this.started &&
        sb.buffered.length &&
        sb.buffered.end(sb.buffered.length - 1) - nativeVideo.currentTime > this.writeAheadSeconds()
      ) {
        if (this.disposed || generation !== this.generation) throw Error('分段已取消');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await this.evictPlayed(generation);
      let part = data.subarray(offset, Math.min(data.byteLength, offset + this.appendChunkBytes));
      for (let retry = 0; ; retry++) {
        try {
          this.lastAppendBytes = part.byteLength;
          const at = performance.now();
          await update(() => sb.appendBuffer(part));
          const elapsed = performance.now() - at;
          this.stats.appendCalls = (this.stats.appendCalls || 0) + 1;
          this.stats.appendBytes = (this.stats.appendBytes || 0) + part.byteLength;
          this.stats.appendMs = (this.stats.appendMs || 0) + elapsed;
          this.stats.maxAppendMs = Math.max(this.stats.maxAppendMs || 0, elapsed);
          // 短时配额压力不应令整部影片都以 64 KiB 小块写入。按成功字节
          // 逐级恢复，不因暂停时间或 init 分段成功而跳回大块。
          this.acceptedSinceQuota += part.byteLength;
          if (this.acceptedSinceQuota >= 4 * 1024 * 1024) {
            this.acceptedSinceQuota = 0;
            this.appendChunkBytes = Math.min(1024 * 1024, this.appendChunkBytes * 2);
            this.appendBudgetBytes = Math.min(
              playbackLimits.appendMiB * 1048576,
              this.appendBudgetBytes * 2,
            );
          }
          this.stats.chunkKiB = this.appendChunkBytes / 1024;
          this.stats.budgetMiB = this.appendBudgetBytes / 1048576;
          break;
        } catch (error) {
          if (
            error.name !== 'QuotaExceededError' ||
            retry >= 20 ||
            this.disposed ||
            generation !== this.generation
          )
            throw error;
          this.stats.quotaRetries++;
          this.acceptedSinceQuota = 0;
          this.appendBudgetBytes = Math.max(2 * 1024 * 1024, this.appendBudgetBytes / 2);
          this.appendChunkBytes = Math.max(64 * 1024, this.appendChunkBytes / 2);
          part = data.subarray(offset, Math.min(data.byteLength, offset + this.appendChunkBytes));
          if (!(await this.evictPlayed(generation, true)))
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      offset += part.byteLength;
      this.tryCommit();
    }
  }
  async open() {
    const B = Mediabunny;
    this.sourceCacheBytes = this.plan.cacheMiB * 1048576;
    this.stats.cacheMiB = this.plan.cacheMiB;
    this.stats.readers = this.plan.readers;
    const container = new B.UrlSource(mediaUrl('/v/api/v1/media/range/' + this.p.v.media_guid), {
      maxCacheSize: this.sourceCacheBytes,
      parallelism: this.stats.readers,
    });
    container.on?.('read', ({ start, end }) => this.recordRead(start, end));
    this.input = new B.Input({
      source: container,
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
    // 所有码率复用容器元数据与 Range 缓存，避免起播时为音频再次打开同一片源。
    // Input 仍由视频持有；切换音轨只取消音频迭代器。
    this.p.sharedDemux = { input: this.input, cacheBytes: this.sourceCacheBytes, owner: this };
    this.bridge = new NativeAudioBridge(this.p, this.position, this, this.rate);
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
    const generation = this.generation;
    this.output = new B.Output({
      format: new B.Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: 0.4 }),
      target: new B.AppendOnlyStreamTarget(
        new WritableStream({ write: (data) => this.append(data, generation) }),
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
    this.runPump(sink, first, source, config);
    this.startVideo();
    await ready;
    if (this.disposed) return;
    this.budgetTimer = setInterval(() => this.sampleBudget(), 500);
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
  runPump(sink, first, source, config, remux) {
    const generation = remux?.generation ?? this.generation;
    this.pump(sink, first, source, config, remux).catch((error) => {
      if (!this.disposed && generation === this.generation) this.onError(error);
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
    const originalConfig = config;
    let timingSupported = true;
    try {
      config = retimeVideoConfig(config, remux.rate);
    } catch (error) {
      timingSupported = false;
      log('hardwareRateTimingUnsupported', error.message);
    }
    this.stats.timingAdjusted = config !== originalConfig;
    const progress = (this.pumpState = {
      generation: remux.generation,
      packets: 0,
      bytes: 0,
      stage: 'reading',
      firstTimestamp: first.timestamp,
    });
    this.iterator = this.packetsFrom(sink, first);
    let previous = null;
    for await (const packet of this.iterator) {
      if (this.disposed || remux.generation !== this.generation) return;
      this.cachePacket(packet, previous);
      previous = packet;
      // HEVC CRA 后可能带有时间早于 CRA 的 RASL 帧。不能把负时间戳交给 MSE，
      // 否则它会重新要求随机访问帧，并丢弃直到下一个关键帧的整个片段。
      if (packet.timestamp < remux.origin - 0.000001) continue;
      if (packet.type === 'key') {
        this.timelineKeys.push(packet.timestamp);
        if (this.timelineKeys.length > 512) this.timelineKeys.shift();
      }
      progress.packets++;
      progress.bytes += packet.data.byteLength;
      this.stats.videoBytes = (this.stats.videoBytes || 0) + packet.data.byteLength;
      progress.timestamp = packet.timestamp;
      progress.stage = 'writing';
      if (remux.control && this.transition === remux.control)
        remux.control.progressAt = performance.now();
      // 封装器要读到后续关键帧才能输出完整分段。不能按未输出包的 PTS 限流，
      // 否则长 GOP 会在缓冲耗尽后永远等不到下一段；背压由 append 的实际缓冲控制。
      try {
        const data = timingSupported
          ? retimeVideoPacket(packet.data, originalConfig, remux.rate)
          : packet.data;
        if (data !== packet.data) {
          this.stats.timingPackets = (this.stats.timingPackets || 0) + 1;
          this.stats.timingAdjusted = true;
        }
        await source.add(
          packet.clone({
            data,
            timestamp: (packet.timestamp - remux.origin) / remux.rate,
            duration: (this.frameDuration || packet.duration) / remux.rate,
          }),
          { decoderConfig: config },
        );
        progress.stage = 'reading';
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
    const control = this.transition;
    const lastAudio = control?.audio?.queue[control.audio.queue.length - 1];
    const position = control?.kind === 'seek' ? control.position : this.currentTime;
    const paused = this.transition?.paused ?? nativeVideo.paused;
    log('hardwareRateError', error.message);
    log('hardwareRateBuffer', {
      origin: this.origin,
      position: this.currentTime,
      nativeTime: nativeVideo.currentTime,
      lastAppendBytes: this.lastAppendBytes,
      pump: this.pumpState,
      transition: control
        ? {
            kind: control.kind,
            position: control.position,
            rate: control.rate,
            offset: control.offset,
            firstVideoTime: control.first?.timestamp,
            audioStart: control.audio?.queue[0]?.timestamp,
            audioEnd: lastAudio ? lastAudio.timestamp + lastAudio.duration : null,
            pendingUpdates: this.pendingUpdates.size,
          }
        : null,
      buffered: this.sourceBuffer
        ? Array.from({ length: this.sourceBuffer.buffered.length }, (_, i) => [
            this.sourceBuffer.buffered.start(i),
            this.sourceBuffer.buffered.end(i),
          ])
        : [],
    });
    this.p.mseFailed = true;
    this.p.disableHardwareRate = true;
    playbackRate = 1;
    if (this.p.directFailed) {
      cleanupVideo();
      this.p.failed = true;
      fail(error);
      return;
    }
    this.p.rateStatus = 'unsupported';
    notify('当前硬件倍速无法继续，已恢复 1×：' + error.message);
    loadPlayback(position)
      .then(() => {
        if (paused && state.play === this.p) video.pause();
      })
      .catch(fail);
  }
  selectAudio(guid) {
    this.p.audioGuid = guid;
    this.bridge.dispose();
    this.bridge = new NativeAudioBridge(this.p, this.currentTime, this, this.rate);
    nativeAudioBridge = this.bridge;
    this.bridge.resume();
    saveProgress();
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.budgetTimer);
    for (const cancel of this.pendingUpdates) cancel();
    if (this.transition) {
      clearInterval(this.transition.timer);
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
  if (!p) return;
  if (p.decoder === 'software' && isHdrVideo(p.v)) p.decoder = 'hardware';
  const plan = playbackPlan(p, playbackRate);
  p.engineDecision = { engine: plan.engine, reason: plan.reason };
  if (plan.engine === 'direct' && (plan.originalOnly || p.mseFailed)) playbackRate = 1;
  if (plan.engine !== 'mse') return loadBeforeHardwareRate(resume);
  p.failed = false;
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
    if (p.subtitleGuid !== '_no_display_') loadSubtitle(p.subtitleGuid, true).catch(fail);
  } catch (error) {
    engine.onError(error);
  } finally {
    clearTimeout(timer);
  }
};
const nativeRateBeforeHardwareRate = requestNativeRate;
requestNativeRate = async function (rate) {
  const p = state.play;
  if (
    !p ||
    !Number.isFinite(rate) ||
    rate < playbackLimits.minRate ||
    rate > playbackLimits.maxRate
  )
    return;
  if (rate !== 1 && directNeedsOriginalSpeed(p) && !playbackPlan(p, rate).canRemux)
    throw Error('该设备无法为此片源提供可靠的硬件倍速，已保留原速');
  if (p.mseFailed && rate !== 1)
    throw Error('当前片源的 MSE 已回退，请在解码方式中重新选择 MSE 后再试');
  if (
    p.disableHardwareRate &&
    directNeedsOriginalSpeed(p) &&
    rate !== 1 &&
    playbackPlan(p, rate).canRemux
  ) {
    // 部分 LG 机型的 URI 快放只显示关键帧且关闭声音，时钟仍显示正常。
    // 用户从原速直放选择倍速时，重新走保留完整帧的 MSE 路径。
    const position = video.currentTime,
      paused = video.paused;
    p.disableHardwareRate = false;
    p.engineChoice = 'mse';
    p.rateSerial = (p.rateSerial || 0) + 1;
    p.rateApplying = null;
    playbackRate = rate;
    await loadPlayback(position);
    if (state.play === p && paused) video.pause();
    return;
  }
  if (hardwareRatePlayback || useHardwareRate(p, rate)) {
    if (hardwareRatePlayback) {
      playbackRate = rate;
      return hardwareRatePlayback.changeRate(rate);
    }
    const position = video.currentTime,
      paused = video.paused;
    p.rateSerial = (p.rateSerial || 0) + 1;
    p.rateApplying = null;
    playbackRate = rate;
    await loadPlayback(position);
    if (state.play === p && paused) video.pause();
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
