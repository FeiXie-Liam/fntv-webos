'use strict';

// 解码与视频并行准备；暂停/缓冲只停输出，保留有界 PCM 缓存和正在读取的容器。
class NativeAudioBridge {
  constructor(p, start = 0) {
    this.p = p;
    this.ctx = new AudioContext({ sampleRate: 48000 });
    this.sources = new Set();
    this.queue = [];
    this.generation = 0;
    this.outputEpoch = 0;
    this.running = false;
    this.disposed = false;
    this.anchor = null;
    this.rate = playbackRate;
    this.position = Math.max(0, start);
    this.stats = {
      frames: 0,
      samples: 0,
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
      try {
        source.stop();
      } catch (e) {}
      source.disconnect();
    }
    this.sources.clear();
    this.outputEpoch++;
  }
  suspend() {
    if (this.running) this.position = nativeVideo.currentTime;
    this.running = false;
    this.anchor = null;
    this.stopOutput();
  }
  resume() {
    if (!this.alive() || nativeVideo.paused || nativeVideo.seeking || nativeVideo.readyState < 3)
      return;
    if (!this.running) {
      this.running = true;
      this.position = nativeVideo.currentTime;
      this.anchor = this.ctx.currentTime - this.position / this.rate;
      this.lastClockCheck = this.ctx.currentTime;
      this.ctx.resume().catch((e) => this.onError(e, this.generation));
    }
    this.drain();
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
    this.rate = playbackRate;
    const generation = this.generation;
    this.stats.restarts++;
    this.pump(generation, this.position).catch((e) => this.onError(e, generation));
  }
  seek(time) {
    if (!this.alive()) return;
    this.suspend();
    this.position = Math.max(0, time);
    // 首次加载原生播放器也会发 seeking，不能取消已经并行预读的同一个位置。
    if (Math.abs(this.position - this.requestedPosition) < 0.05) return;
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
      this.prepare(nativeVideo.currentTime);
    }
    this.resume();
  }
  async pump(generation, start) {
    const opened = await openLocalAudioSamples(this.p, start, (source) => {
      if (this.alive(generation)) this.input = source;
      else source.dispose();
    });
    if (!this.alive(generation)) {
      opened.input.dispose();
      return;
    }
    this.iterator = opened.iterator;
    this.stats.reader = opened.reader;
    let outputFrames = 0,
      origin = null;
    for await (const sample of opened.iterator) {
      if (!this.alive(generation)) {
        sample.close();
        break;
      }
      try {
        const count = sample.numberOfFrames;
        let pcm = new Float32Array(count * 2),
          timestamp = sample.timestamp;
        sample.copyTo(pcm, { planeIndex: 0, format: 'f32' });
        if (this.rate !== 1) {
          if (!this.tempo) {
            this.tempo = new AudioTempo();
            await this.tempo.init(48000, this.rate);
            origin = timestamp;
          }
          pcm = await this.tempo.process(pcm);
          timestamp = origin + (outputFrames * this.rate) / 48000;
          outputFrames += pcm.length / 2;
        }
        if (!this.alive(generation)) break;
        if (pcm.length) {
          const duration = (pcm.length / 2 / 48000) * this.rate;
          this.queue.push({ pcm, timestamp, duration, epoch: -1 });
          if (this.stats.preparedMs === null) {
            this.stats.preparedMs = performance.now() - this.attachedAt;
            log('localAudioPrepared', {
              milliseconds: this.stats.preparedMs,
              timestamp,
              reader: opened.reader,
            });
          }
          this.drain();
          // 只预解码当前位置前方两秒，后台与暂停时同样有内存和网络上界。
          while (
            this.alive(generation) &&
            timestamp + duration > (this.running ? nativeVideo.currentTime : this.position) + 2
          ) {
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
        }
      } finally {
        sample.close();
      }
    }
  }
  tick() {
    if (!this.alive()) return;
    if (this.running) {
      if (nativeVideo.paused || nativeVideo.seeking) {
        this.suspend();
        return;
      }
      const time = nativeVideo.currentTime;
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
    }
  }
  drain() {
    if (!this.running || this.anchor === null || !this.alive() || this.ctx.state !== 'running')
      return;
    for (const frame of this.queue) {
      if (frame.epoch === this.outputEpoch) continue;
      if (frame.timestamp > nativeVideo.currentTime + 1.2) break;
      frame.epoch = this.outputEpoch;
      this.schedule(frame.pcm, frame.timestamp, this.generation);
    }
  }
  schedule(samples, timestamp, generation) {
    if (!samples.length || !this.running || !this.alive(generation)) return;
    const count = samples.length / 2;
    const when = this.anchor + timestamp / this.rate;
    const skip = Math.max(0, Math.ceil((this.ctx.currentTime - when) * 48000));
    if (skip >= count) return;
    const buffer = this.ctx.createBuffer(2, count, 48000);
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
    source.onended = () => {
      this.sources.delete(source);
      source.disconnect();
    };
    source.start(Math.max(this.ctx.currentTime, when), skip / 48000);
    this.stats.frames++;
    this.stats.samples += count - skip;
    this.stats.peak = Math.max(this.stats.peak, peak);
    if (this.stats.firstOutputMs === null) {
      this.stats.firstOutputMs = performance.now() - this.attachedAt;
      log('localAudioFirstOutput', {
        milliseconds: this.stats.firstOutputMs,
        videoTime: nativeVideo.currentTime,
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
    nativeVideo.muted = false;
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
