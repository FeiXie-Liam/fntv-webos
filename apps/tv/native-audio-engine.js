'use strict';

// 解码与视频并行准备；暂停/缓冲只停输出，保留有界 PCM 缓存和正在读取的容器。
class NativeAudioBridge {
  constructor(p, start = 0, clock = nativeVideo, rate = playbackRate) {
    this.video = clock;
    this.p = p;
    this.ctx = new AudioContext({ sampleRate: 48000 });
    this.sources = new Set();
    this.queue = [];
    this.generation = 0;
    this.outputEpoch = 0;
    this.audioCursor = -Infinity;
    this.clockReady = false;
    this.waitingHint = null;
    this.running = false;
    this.disposed = false;
    this.anchor = null;
    this.requestedRate = rate;
    this.rate = rate;
    this.position = Math.max(0, start);
    this.stats = {
      frames: 0,
      samples: 0,
      scheduledSeconds: 0,
      peak: 0,
      restarts: 0,
      errors: 0,
      maxDrift: 0,
      preparedMs: null,
      firstOutputMs: null,
    };
    this.attachedAt = performance.now();
    p.localAudio = true;
    p.audioStats = this.stats;
    this.monitor = setInterval(() => this.tick(), 20);
    this.ctx.resume().catch((e) => this.onError(e, this.generation));
    this.prepare(this.position);
  }
  alive(generation = this.generation) {
    return !this.disposed && generation === this.generation && state.play === this.p;
  }
  stopOutput() {
    for (const source of this.sources) {
      const timing = source.fntvTiming;
      if (timing) {
        if (this.ctx.currentTime >= timing.start)
          this.audioCursor = Math.max(
            this.audioCursor,
            timing.mediaStart +
              Math.min(timing.duration, this.ctx.currentTime - timing.start) * this.rate,
          );
        timing.cancelled = true;
      }
      try {
        source.stop();
      } catch (e) {}
      source.disconnect();
    }
    this.sources.clear();
    this.outputEpoch++;
  }
  suspend() {
    this.emptySince = null;
    if (this.running) this.position = this.video.currentTime;
    this.running = false;
    this.anchor = null;
    this.clockReady = false;
    this.waitingHint = null;
    this.stopOutput();
  }
  resume() {
    if (!this.alive() || this.video.paused || this.video.seeking || this.video.readyState < 3)
      return;
    if (!this.running) {
      this.running = true;
      this.position = this.video.currentTime;
      this.clockProbe = this.position;
      this.clockReady = false;
      this.anchor = this.ctx.currentTime - this.position / this.rate;
      this.lastClockCheck = this.ctx.currentTime;
      this.ctx.resume().catch((e) => this.onError(e, this.generation));
    }
    this.drain();
  }
  noteWaiting() {
    // webOS 在追加/移除 MSE 数据时也可能发 waiting；以媒体时钟确认实际停滞后再停音。
    this.waitingHint = { time: this.video.currentTime, at: performance.now() };
  }
  cancelRead() {
    this.input?.dispose();
    this.input = null;
    const iterator = this.iterator;
    this.iterator = null;
    iterator?.return().catch(() => {});
    this.tempo?.dispose();
    this.tempo = null;
  }
  prepare(time) {
    this.generation++;
    this.cancelRead();
    this.queue = [];
    this.position = Math.max(0, time);
    this.requestedPosition = this.position;
    this.rate = this.requestedRate;
    const generation = this.generation;
    this.stats.restarts++;
    this.pump(generation, this.position).catch((e) => this.onError(e, generation));
  }
  seek(time) {
    if (!this.alive()) return;
    this.suspend();
    this.position = Math.max(0, time);
    this.audioCursor = -Infinity;
    // 首次加载原生播放器也会发 seeking，不能取消已经并行预读的同一个位置。
    if (this.stats.frames === 0 && Math.abs(this.position - this.requestedPosition) < 0.05) return;
    const first = this.queue[0],
      last = this.queue[this.queue.length - 1];
    if (
      first &&
      this.position >= first.timestamp &&
      this.position < last.timestamp + last.duration - 0.1
    )
      return;
    this.prepare(this.position);
  }
  restart() {
    if (!this.alive()) return;
    if (this.rate !== playbackRate) {
      this.suspend();
      this.requestedRate = playbackRate;
      this.prepare(this.video.currentTime);
    }
    this.resume();
  }
  setDelay(seconds) {
    if (!Number.isFinite(seconds) || seconds < -0.5 || seconds > 0.5 || !this.alive()) return;
    this.suspend();
    this.p.audioDelay = seconds;
    this.audioCursor = -Infinity;
    this.resume();
  }
  async openSamples(generation, start) {
    const key = (this.p.v?.media_guid || '') + ':' + (this.p.audioGuid || '');
    const frames =
      this.p.rawAudioCache?.key === key
        ? this.p.rawAudioCache.frames.filter(
            (f) => f.timestamp + f.pcm.length / 2 / (f.sampleRate || 48000) > start - 0.05,
          )
        : [];
    const end = frames.length
      ? frames[frames.length - 1].timestamp +
        frames[frames.length - 1].pcm.length / 2 / (frames[frames.length - 1].sampleRate || 48000)
      : 0;
    const register = (source) => {
      if (this.alive(generation)) this.input = source;
      else source.dispose();
    };
    if (
      !frames.length ||
      frames[0].timestamp > start ||
      end < start + 0.15 ||
      frames.some(
        (frame, i) =>
          i > 0 &&
          Math.abs(
            frame.timestamp -
              frames[i - 1].timestamp -
              frames[i - 1].pcm.length / 2 / (frames[i - 1].sampleRate || 48000),
          ) > 0.05,
      )
    ) {
      // 远跳后不能把两段不相邻的 PCM 接到同一变速时间线上。回跳未命中时
      // 同样要换掉未来的缓存，否则新的较小时间戳永远无法入队。
      if (this.alive(generation)) this.p.rawAudioCache = null;
      return openLocalAudioSamples(this.p, start, register);
    }
    const owner = this,
      input = {
        closed: false,
        child: null,
        dispose() {
          this.closed = true;
          this.child?.dispose();
        },
      };
    register(input);
    async function* cachedSamples() {
      for (const frame of frames) {
        if (input.closed) return;
        yield {
          timestamp: frame.timestamp,
          numberOfFrames: frame.pcm.length / 2,
          numberOfChannels: 2,
          sampleRate: frame.sampleRate || 48000,
          copyTo(target) {
            target.set(frame.pcm);
          },
          close() {},
        };
      }
      if (input.closed) return;
      const opened = await openLocalAudioSamples(owner.p, end, (source) => {
        input.child = source;
        if (input.closed) source.dispose();
      });
      if (owner.alive(generation)) owner.stats.reader = opened.reader;
      try {
        for await (const sample of opened.iterator) {
          if (input.closed) {
            sample.close();
            return;
          }
          const sampleRate = sample.sampleRate || 48000;
          const trim = Math.max(0, Math.ceil((end - sample.timestamp) * sampleRate));
          if (trim >= sample.numberOfFrames) {
            sample.close();
            continue;
          }
          if (!trim) {
            yield sample;
            continue;
          }
          const channels = sample.numberOfChannels || 2,
            pcm = new Float32Array(sample.numberOfFrames * channels),
            timestamp = sample.timestamp + trim / sampleRate;
          sample.copyTo(pcm, { planeIndex: 0, format: 'f32' });
          sample.close();
          const rest = pcm.subarray(trim * channels);
          yield {
            timestamp,
            numberOfFrames: rest.length / channels,
            numberOfChannels: channels,
            sampleRate,
            copyTo(target) {
              target.set(rest);
            },
            close() {},
          };
        }
      } finally {
        opened.input.dispose();
      }
    }
    return { input, iterator: cachedSamples(), reader: 'pcm-cache' };
  }
  async pump(generation, start) {
    const opened = await this.openSamples(generation, start);
    if (!this.alive(generation)) {
      opened.input.dispose();
      return;
    }
    this.iterator = opened.iterator;
    this.stats.reader = opened.reader;
    let outputFrames = 0,
      origin = null,
      tempo = null;
    for await (const sample of opened.iterator) {
      if (!this.alive(generation)) {
        sample.close();
        break;
      }
      try {
        const count = sample.numberOfFrames;
        const sampleRate = sample.sampleRate || 48000;
        let pcm = new Float32Array(count * 2),
          timestamp = sample.timestamp;
        const channels = sample.numberOfChannels || 2;
        if (channels === 2) sample.copyTo(pcm, { planeIndex: 0, format: 'f32' });
        else {
          const input = new Float32Array(count * channels);
          sample.copyTo(input, { planeIndex: 0, format: 'f32' });
          for (let i = 0; i < count; i++) {
            const at = i * channels;
            const center = channels > 2 ? input[at + 2] * 0.707 : 0;
            pcm[i * 2] = input[at] + center;
            pcm[i * 2 + 1] = input[at + Math.min(1, channels - 1)] + center;
            if (channels > 4) pcm[i * 2] += input[at + 4] * 0.5;
            if (channels > 5) pcm[i * 2 + 1] += input[at + 5] * 0.5;
          }
        }
        {
          const key = (this.p.v?.media_guid || '') + ':' + (this.p.audioGuid || '');
          let cache = this.p.rawAudioCache;
          if (!cache || cache.key !== key) cache = this.p.rawAudioCache = { key, frames: [] };
          if (
            !cache.frames.length ||
            timestamp > cache.frames[cache.frames.length - 1].timestamp + 0.001
          )
            cache.frames.push({ timestamp, pcm: pcm.slice(), sampleRate });
          while (
            cache.frames.length &&
            cache.frames[0].timestamp +
              cache.frames[0].pcm.length / 2 / (cache.frames[0].sampleRate || 48000) <
              (this.running ? this.video.currentTime : this.position) - 20
          )
            cache.frames.shift();
          while (cache.frames.length > 1200) cache.frames.shift();
        }
        if (this.rate !== 1) {
          if (!tempo) {
            tempo = this.tempo = new AudioTempo();
            await tempo.init(sampleRate, this.rate);
            if (!this.alive(generation)) break;
            origin = timestamp;
          }
          pcm = await tempo.process(pcm);
          if (!this.alive(generation)) break;
          timestamp = origin + (outputFrames * this.rate) / sampleRate;
          outputFrames += pcm.length / 2;
        }
        if (!this.alive(generation)) break;
        if (pcm.length) {
          const duration = (pcm.length / 2 / sampleRate) * this.rate;
          this.queue.push({ pcm, timestamp, duration, sampleRate, epoch: -1 });
          this.video.onAudioPrepared?.();
          if (this.stats.preparedMs === null) {
            this.stats.preparedMs = performance.now() - this.attachedAt;
            log('localAudioPrepared', {
              milliseconds: this.stats.preparedMs,
              timestamp,
              reader: opened.reader,
            });
          }
          this.drain();
          // 预解码常用 ±15 秒跳转范围，暂停时同样以媒体时间限制内存和网络读取。
          while (
            this.alive(generation) &&
            timestamp + duration >
              (this.running ? this.video.currentTime : this.position) + this.decodeAhead()
          ) {
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
        }
      } finally {
        sample.close();
      }
    }
  }
  decodeAhead() {
    const owner = this.p.sharedDemux?.owner;
    if (!owner?.budget) return this.p.sharedDemux ? 2 : 20;
    // 同一个 MKV 的两轨要同时消费热缓存。封装器读到下一个关键帧时，
    // 让 PCM 跟到同一位置。这里只提前解码，实际送声仍由 drain 限流。
    const clock = this.running ? this.video.currentTime : this.position;
    const head = owner.pumpState;
    const lead =
      head?.generation === owner.generation && Number.isFinite(head?.timestamp)
        ? head.timestamp - clock
        : 0;
    return owner.budget.audioAhead(this.rate, lead);
  }
  recoverStarvedAudio(time) {
    if (
      !this.alive() ||
      !this.p.sharedDemux?.owner ||
      this.rate <= 1 ||
      !this.clockReady ||
      this.video.readyState < 3 ||
      this.video.paused ||
      this.video.seeking ||
      this.stats.firstOutputMs === null ||
      this.sources.size ||
      this.queue.some((frame) => frame.timestamp + frame.duration > time) ||
      this.video.duration - time < 2
    ) {
      this.emptySince = null;
      return;
    }
    const now = performance.now();
    this.emptySince ??= now;
    if (now - this.emptySince < 600 || now - (this.lastRecovery ?? -Infinity) < 8000) return;
    this.lastRecovery = now;
    this.emptySince = null;
    this.stats.recoveries = (this.stats.recoveries || 0) + 1;
    this.suspend();
    this.audioCursor = -Infinity;
    this.prepare(time);
    this.resume();
  }
  tick() {
    if (!this.alive()) return;
    if (!this.running) {
      if (
        !this.video.paused &&
        !this.video.seeking &&
        this.video.readyState >= 3 &&
        this.video.currentTime > this.position + 0.005
      )
        this.resume();
      return;
    }
    if (this.running) {
      if (this.video.paused || this.video.seeking) {
        this.suspend();
        return;
      }
      const time = this.video.currentTime;
      if (this.waitingHint) {
        if (time > this.waitingHint.time + 0.005) this.waitingHint = null;
        else if (performance.now() - this.waitingHint.at > 300 && this.video.readyState < 3) {
          this.suspend();
          return;
        }
      }
      if (!this.clockReady) {
        if (time <= this.clockProbe + 0.005) return;
        this.clockReady = true;
        this.anchor = this.ctx.currentTime - time / this.rate;
        this.lastClockCheck = this.ctx.currentTime;
      }
      while (this.queue.length && this.queue[0].timestamp + this.queue[0].duration < time - 0.5)
        this.queue.shift();
      if (this.ctx.currentTime - this.lastClockCheck >= 0.5) {
        this.lastClockCheck = this.ctx.currentTime;
        const delta = (this.ctx.currentTime - this.anchor) * this.rate - time;
        this.stats.maxDrift = Math.max(this.stats.maxDrift, Math.abs(delta));
        // webOS 的 currentTime 可能约 200 ms 才更新一次；避免把量化抖动当作重新解码的理由。
        if (Math.abs(delta) > 0.35) {
          this.stopOutput();
          this.anchor = this.ctx.currentTime - time / this.rate;
          log('localAudioClockAdjusted', { delta });
        }
      }
      this.drain();
      this.recoverStarvedAudio(time);
    }
  }
  drain() {
    if (
      !this.running ||
      !this.clockReady ||
      this.anchor === null ||
      !this.alive() ||
      this.ctx.state !== 'running'
    )
      return;
    for (const frame of this.queue) {
      if (frame.epoch === this.outputEpoch) continue;
      if (frame.timestamp > this.video.currentTime + 1.2) break;
      frame.epoch = this.outputEpoch;
      this.schedule(frame.pcm, frame.timestamp, this.generation, frame.sampleRate);
    }
  }
  schedule(samples, timestamp, generation, sampleRate = 48000) {
    if (!samples.length || !this.running || !this.alive(generation)) return;
    const count = samples.length / 2;
    const when = this.anchor + timestamp / this.rate + (this.p.audioDelay || 0);
    const skip = Math.max(
      0,
      Math.ceil((this.ctx.currentTime - when) * sampleRate),
      Math.ceil(((this.audioCursor - timestamp) / this.rate) * sampleRate),
    );
    if (skip >= count) return;
    const buffer = this.ctx.createBuffer(2, count, sampleRate);
    const left = buffer.getChannelData(0),
      right = buffer.getChannelData(1);
    let peak = 0;
    for (let i = 0; i < count; i++) {
      left[i] = samples[i * 2];
      right[i] = samples[i * 2 + 1];
      peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    }
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = 1;
    source.connect(this.ctx.destination);
    this.sources.add(source);
    const start = Math.max(this.ctx.currentTime, when);
    source.fntvTiming = {
      start,
      mediaStart: timestamp + (skip / sampleRate) * this.rate,
      duration: (count - skip) / sampleRate,
      cancelled: false,
    };
    source.onended = () => {
      if (!source.fntvTiming.cancelled)
        this.audioCursor = Math.max(this.audioCursor, timestamp + (count / sampleRate) * this.rate);
      this.sources.delete(source);
      source.disconnect();
    };
    source.start(start, skip / sampleRate);
    this.stats.frames++;
    this.stats.samples += count - skip;
    this.stats.scheduledSeconds += (count - skip) / sampleRate;
    this.stats.peak = Math.max(this.stats.peak, peak);
    if (this.stats.firstOutputMs === null) {
      this.stats.firstOutputMs = performance.now() - this.attachedAt;
      log('localAudioFirstOutput', {
        milliseconds: this.stats.firstOutputMs,
        videoTime: this.video.currentTime,
        timestamp,
      });
    }
  }
  onError(error, generation) {
    if (!this.alive(generation)) return;
    this.stats.errors++;
    log('localAudioError', error.message);
    this.suspend();
    this.generation++;
    this.cancelRead();
    this.queue = [];
    if (this.video.nativeRateMode) {
      this.video.onError(error);
      return;
    }
    this.video.muted = false;
    notify('音轨解码失败，请选择其他音轨：' + error.message);
  }
  dispose() {
    if (this.disposed) return;
    this.suspend();
    this.disposed = true;
    this.generation++;
    this.cancelRead();
    this.queue = [];
    clearInterval(this.monitor);
    this.ctx.close().catch(() => {});
    this.p.localAudio = false;
  }
}
