'use strict';
// WebCodecs 软件优先解码 + 本地解封装 + Web Audio，不请求 NAS 转码。
const nativeVideo = video;
let softwarePlayback = null,
  decoderSwitchBusy = false;
function softwareSupport(p) {
  if (typeof VideoDecoder !== 'function' || typeof AudioDecoder !== 'function')
    return '电视系统未提供软件解码接口';
  if (isHdrVideo(p?.v)) return 'HDR 视频使用硬件解码';
  if (!/^(h264|hevc|h265|vp9|av1)$/i.test(p?.v.codec_name || ''))
    return '当前片源编码不支持软件解码';
  if (p.v.width > 4096 || p.v.height > 2160) return '软件解码暂不支持超过 4K 的片源';
  return '';
}
class AudioTempo {
  constructor() {
    this.worker = new Worker('tempo-worker.js');
    this.pending = new Map();
    this.id = 0;
    this.closed = false;
    this.worker.onmessage = ({ data }) => {
      const promise = this.pending.get(data.id);
      if (!promise) return;
      this.pending.delete(data.id);
      clearTimeout(promise.timer);
      if (data.error) promise.reject(Error(data.error));
      else promise.resolve(data.samples ? new Float32Array(data.samples) : null);
    };
    this.worker.onerror = (e) => {
      this.fail(Error(e.message || '音频变速失败'));
    };
  }
  call(data, transfer = []) {
    if (this.closed) return Promise.reject(Error('音频变速器已关闭'));
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const timer = setTimeout(
        () => this.fail(Error('音频变速处理超时')),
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
  init(sampleRate, tempo) {
    return this.call({ type: 'init', sampleRate, tempo });
  }
  process(samples) {
    return this.call({ type: 'process', samples: samples.buffer }, [samples.buffer]);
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
  dispose() {
    this.fail(Error('音频处理已取消'));
  }
}
class SoftwarePlayback {
  constructor(p) {
    this.p = p;
    this.input = null;
    this.ctx = null;
    this.canvas = document.createElement('canvas');
    this.canvas.id = 'softwareCanvas';
    this.canvas.width = p.v.width;
    this.canvas.height = p.v.height;
    this.paint = this.canvas.getContext('2d', { alpha: false });
    nativeVideo.after(this.canvas);
    this.paused = true;
    this.seeking = false;
    this.ended = false;
    this.readyState = 0;
    this.videoWidth = p.v.width;
    this.videoHeight = p.v.height;
    this.duration = 0;
    this.rate = playbackRate;
    this.position = 0;
    this.generation = 0;
    this.sources = new Set();
    this.frames = [];
    this.disposed = false;
    this.audioTracks = [];
    this.tempoWorker = null;
    this.tickTimer = null;
    this.frameLimit = p.v.width > 1920 || p.v.height > 1080 ? 3 : 8;
  }
  event(name) {
    if (!this.disposed) nativeVideo.dispatchEvent(new Event(name));
  }
  get currentTime() {
    return Math.min(
      this.duration,
      this.paused
        ? this.position
        : Math.max(this.position, this.position + (this.ctx.currentTime - this.anchor) * this.rate),
    );
  }
  set currentTime(value) {
    if (!Number.isFinite(value)) return;
    this.restart(Math.max(0, Math.min(this.duration, value)), this.paused).catch((e) =>
      this.onError(e),
    );
  }
  seekTo(value) {
    return this.restart(Math.max(0, Math.min(this.duration, value)), this.paused);
  }
  get playbackRate() {
    return this.rate;
  }
  set playbackRate(value) {
    if (value === this.rate) return;
    const time = this.currentTime;
    this.rate = value;
    this.restart(time, this.paused).catch((e) => this.onError(e));
    this.event('ratechange');
  }
  async open(start) {
    const B = Mediabunny;
    this.input = new B.Input({
      source: new B.UrlSource(mediaUrl('/v/api/v1/media/range/' + this.p.v.media_guid), {
        maxCacheSize: 8 * 1024 * 1024,
        parallelism: 1,
        getRetryDelay: (n) => (n < 2 ? 1 : null),
      }),
      formats: B.ALL_FORMATS,
    });
    const track = await this.input.getPrimaryVideoTrack();
    if (this.disposed) throw Error('播放已取消');
    if (!track) throw Error('未找到视频轨道');
    const config = await track.getDecoderConfig();
    if (
      !config ||
      !(
        await VideoDecoder.isConfigSupported({ ...config, hardwareAcceleration: 'prefer-software' })
      ).supported
    ) {
      throw Error('当前电视未提供该编码与分辨率的软件解码能力');
    }
    if (this.disposed) throw Error('播放已取消');
    this.videoSink = new B.VideoSampleSink(track, { hardwareAcceleration: 'prefer-software' });
    const tracks = await this.input.getAudioTracks();
    if (this.disposed) throw Error('播放已取消');
    if (!tracks.length) throw Error('未找到音轨');
    const selected = this.p.streams.audio_streams
      .filter((a) => a.media_guid === this.p.v.media_guid)
      .findIndex((a) => a.guid === this.p.audioGuid);
    this.audioIndex = Math.max(0, selected);
    this.audioInputTracks = tracks;
    if (!(await tracks[this.audioIndex].canDecode())) throw Error('当前音轨不支持电视本地软件解码');
    this.audioSink = new B.AudioBufferSink(tracks[this.audioIndex]);
    this.ctx = new AudioContext();
    this.duration = await track.computeDuration();
    if (this.disposed) throw Error('播放已取消');
    this.position = Math.max(0, Math.min(this.duration, start));
    const sample = await this.videoSink.getSample(this.position);
    if (this.disposed) {
      sample?.close();
      throw Error('播放已取消');
    }
    if (!sample) throw Error('无法解码当前画面');
    try {
      sample.draw(this.paint, 0, 0, this.canvas.width, this.canvas.height);
    } finally {
      sample.close();
    }
    this.audioTracks = tracks.map((t, i) => {
      const entry = { label: '音轨 ' + (i + 1), language: t.languageCode || '' };
      Object.defineProperty(entry, 'enabled', {
        get: () => i === this.audioIndex,
        set: (enabled) => {
          if (enabled && i !== this.audioIndex) this.selectAudio(i).catch((e) => this.onError(e));
        },
      });
      return entry;
    });
    this.readyState = 3;
    this.p.loaded = true;
    this.p.failed = false;
    this.p.start = 0;
    this.event('loadedmetadata');
    this.event('canplay');
    const render = () => {
      if (this.disposed) return;
      this.tick();
      this.tickTimer = requestAnimationFrame(render);
    };
    this.tickTimer = requestAnimationFrame(render);
    await this.play();
  }
  async selectAudio(i) {
    if (!(await this.audioInputTracks[i].canDecode())) throw Error('该音轨暂不支持软件解码');
    this.audioIndex = i;
    this.audioSink = new Mediabunny.AudioBufferSink(this.audioInputTracks[i]);
    this.p.audioGuid =
      this.p.streams.audio_streams.filter((a) => a.media_guid === this.p.v.media_guid)[i]?.guid ||
      this.p.audioGuid;
    await this.restart(this.currentTime, this.paused);
  }
  clearQueues() {
    this.generation++;
    this.tempoWorker?.dispose();
    this.tempoWorker = null;
    for (const source of this.sources) {
      try {
        source.stop();
      } catch (e) {}
    }
    this.sources.clear();
    this.frames.splice(0).forEach((frame) => frame.close());
    const vi = this.vi,
      ai = this.ai;
    this.vi = null;
    this.ai = null;
    vi?.return().catch(() => {});
    ai?.return().catch(() => {});
  }
  pause() {
    if (this.paused) return;
    this.position = this.currentTime;
    this.paused = true;
    this.clearQueues();
    this.wakeToken = null;
    this.event('pause');
  }
  async play() {
    if (this.disposed || !this.paused) return;
    await this.ctx.resume();
    if (this.disposed) return;
    this.ended = false;
    this.paused = false;
    this.anchor = this.ctx.currentTime + 0.2;
    this.playStarted = performance.now();
    this.lastPaintedTime = this.position;
    this.startPumps();
    this.event('play');
    this.event('playing');
  }
  async restart(position, paused) {
    if (this.disposed) return;
    this.clearQueues();
    this.position = position;
    this.paused = true;
    this.ended = false;
    this.seeking = true;
    this.event('seeking');
    if (paused) {
      const generation = this.generation;
      const frame = await this.videoSink.getSample(position);
      if (frame) {
        if (generation === this.generation && !this.disposed)
          frame.draw(this.paint, 0, 0, this.canvas.width, this.canvas.height);
        frame.close();
      }
    } else await this.play();
    this.seeking = false;
    this.event('seeked');
    this.event('timeupdate');
  }
  startPumps() {
    const generation = this.generation;
    this.vi = this.videoSink.samples(this.position);
    this.ai = this.audioSink.buffers(this.position);
    this.pumpVideo(generation, this.vi).catch((e) => this.onError(e, generation));
    this.pumpAudio(generation, this.ai).catch((e) => this.onError(e, generation));
  }
  alive(generation) {
    return !this.disposed && !this.paused && this.generation === generation;
  }
  async pumpVideo(generation, iterator) {
    while (this.alive(generation)) {
      while (this.frames.length >= this.frameLimit && this.alive(generation))
        await new Promise((r) => setTimeout(r, 15));
      if (!this.alive(generation)) break;
      const { value: frame, done } = await iterator.next();
      if (done) break;
      if (!this.alive(generation)) {
        frame.close();
        break;
      }
      this.frames.push(frame);
    }
  }
  async pumpAudio(generation, iterator) {
    let tempo = null,
      outputFrames = 0,
      sampleRate = 0,
      inputFrames = 0;
    const origin = this.position;
    const schedule = (buffer, offset = 0) => {
      const when = this.anchor + outputFrames / buffer.sampleRate;
      outputFrames += buffer.duration * buffer.sampleRate;
      const late = Math.max(0, this.ctx.currentTime - when),
        skip = offset + late;
      if (skip >= buffer.duration) return;
      const source = this.ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = 1;
      source.connect(this.ctx.destination);
      this.sources.add(source);
      source.onended = () => {
        this.sources.delete(source);
        source.disconnect();
      };
      source.start(Math.max(this.ctx.currentTime, when), skip);
    };
    const output = async (samples) => {
      if (!samples.length || !this.alive(generation)) return;
      const count = samples.length / 2,
        buffer = this.ctx.createBuffer(2, count, sampleRate),
        left = buffer.getChannelData(0),
        right = buffer.getChannelData(1);
      for (let i = 0; i < count; i++) {
        left[i] = samples[i * 2];
        right[i] = samples[i * 2 + 1];
      }
      schedule(buffer);
    };
    while (this.alive(generation)) {
      const { value, done } = await iterator.next();
      if (done) break;
      while (value.timestamp > this.currentTime + 0.9 && this.alive(generation))
        await new Promise((r) => setTimeout(r, 20));
      if (!this.alive(generation)) break;
      const buffer = value.buffer;
      sampleRate = buffer.sampleRate;
      const trim = Math.max(
          0,
          Math.min(buffer.length, Math.ceil((origin - value.timestamp) * sampleRate)),
        ),
        count = buffer.length - trim;
      if (!count) continue;
      inputFrames += count;
      if (this.rate === 1) {
        if (trim === 0) schedule(buffer);
        else {
          const sliced = this.ctx.createBuffer(buffer.numberOfChannels, count, sampleRate);
          for (let ch = 0; ch < buffer.numberOfChannels; ch++)
            sliced.copyToChannel(buffer.getChannelData(ch).subarray(trim), ch);
          schedule(sliced);
        }
        continue;
      }
      if (!tempo) {
        tempo = new AudioTempo();
        this.tempoWorker = tempo;
        await tempo.init(sampleRate, this.rate);
      }
      const stereo = new Float32Array(count * 2),
        left = buffer.getChannelData(0),
        right = buffer.getChannelData(Math.min(1, buffer.numberOfChannels - 1));
      for (let i = 0; i < count; i++) {
        stereo[i * 2] = left[trim + i];
        stereo[i * 2 + 1] = right[trim + i];
      }
      await output(await tempo.process(stereo));
    }
    if (tempo && this.alive(generation)) {
      const remainder = Math.max(0, Math.round(inputFrames / this.rate) - outputFrames);
      if (remainder) {
        const tail = await tempo.process(new Float32Array(Math.ceil(sampleRate * 0.4) * 2));
        await output(tail.subarray(0, remainder * 2));
      }
      tempo.dispose();
      if (this.tempoWorker === tempo) this.tempoWorker = null;
    }
  }
  tick() {
    if (this.paused || this.disposed) return;
    const time = this.currentTime;
    let frame = null;
    while (this.frames.length && this.frames[0].timestamp <= time) {
      frame?.close();
      frame = this.frames.shift();
    }
    if (frame) {
      try {
        frame.draw(this.paint, 0, 0, this.canvas.width, this.canvas.height);
        this.lastPaintedTime = frame.timestamp;
      } finally {
        frame.close();
      }
    }
    if (performance.now() - this.playStarted > 2000 && time - this.lastPaintedTime > 0.6) {
      this.onError(Error('当前电视软件解码跟不上播放速度'));
      return;
    }
    this.event('timeupdate');
    if (time >= this.duration - 0.05) {
      this.pause();
      this.position = this.duration;
      this.ended = true;
      this.event('ended');
    }
  }
  onError(error, generation = this.generation) {
    if (this.disposed || generation !== this.generation) return;
    log('softwareError', error.message);
    const position = this.currentTime,
      p = this.p;
    notify('软件解码不可用，已恢复硬件解码：' + error.message);
    p.decoder = 'hardware';
    playbackRate = 1;
    localStorage.setItem('fntv.speed', '1');
    loadPlayback(position).catch(fail);
  }
  dispose() {
    if (this.disposed) return;
    this.paused = true;
    this.disposed = true;
    this.wakeToken?.release().catch(() => {});
    this.wakeToken = null;
    cancelAnimationFrame(this.tickTimer);
    this.clearQueues();
    this.input?.dispose();
    this.ctx?.close().catch(() => {});
    this.canvas.remove();
  }
}
const cleanupBeforeSoftware = cleanupVideo;
cleanupVideo = function () {
  softwarePlayback?.dispose();
  softwarePlayback = null;
  video = nativeVideo;
  nativeVideo.style.visibility = '';
  cleanupBeforeSoftware();
};
const loadHardwarePlayback = loadPlayback;
loadPlayback = async function (resume) {
  const p = state.play;
  if (!p) return;
  if (p.decoder !== 'software') return loadHardwarePlayback(resume);
  const reason = softwareSupport(p);
  if (reason) throw Error(reason);
  cleanupVideo();
  const generation = state.generation;
  await configureRelay();
  if (generation !== state.generation || state.play !== p) return;
  p.subtitleGuid = preferredSubtitle(p);
  p.playLink = '/v/api/v1/media/range/' + p.v.media_guid;
  p.transport = 'direct';
  p.loaded = false;
  $('#playerMessage').textContent = '正在启动软件解码…';
  const engine = new SoftwarePlayback(p);
  softwarePlayback = engine;
  video = engine;
  nativeVideo.style.visibility = 'hidden';
  let startupTimer;
  try {
    await Promise.race([
      engine.open(resume),
      new Promise((resolve, reject) => {
        startupTimer = setTimeout(() => reject(Error('软件解码启动超时')), 4000);
      }),
    ]);
    if (state.play !== p || softwarePlayback !== engine) return;
    updatePlayingInfo();
    if (p.subtitleGuid !== '_no_display_') loadSubtitle(p.subtitleGuid, true).catch(fail);
    log('softwareStarted', { codec: p.v.codec_name, width: p.v.width, height: p.v.height });
  } catch (e) {
    if (engine.disposed || state.play !== p) return;
    cleanupVideo();
    p.decoder = 'hardware';
    notify('软件解码无法启动，已恢复硬件解码：' + e.message);
    await loadHardwarePlayback(resume);
  } finally {
    clearTimeout(startupTimer);
  }
};
modePanel = function () {
  const p = state.play,
    canRemux = typeof useHardwareRate === 'function' && playbackPlan(p, 1).canRemux,
    originalOnly = canRemux && directNeedsOriginalSpeed({ ...p, decoder: 'hardware' }),
    current =
      p.decoder === 'software'
        ? 'software'
        : canRemux && (p.disableHardwareRate || p.engineDecision?.engine === 'direct')
          ? 'direct'
          : 'hardware',
    reason = softwareSupport(p);
  panel(
    '解码方式',
    '<button class="choice" data-decoder="hardware" role="radio" aria-checked="' +
      (current === 'hardware') +
      '">' +
      (canRemux ? '硬件解码 · MSE 倍速' : '硬件解码 · LG 原生') +
      (current === 'hardware' ? ' ✓' : '') +
      '</button>' +
      (canRemux
        ? '<button class="choice" data-decoder="direct" role="radio" aria-checked="' +
          (current === 'direct') +
          '">硬件解码 · LG 原生直放' +
          (originalOnly ? ' · 仅 1×' : '') +
          (current === 'direct' ? ' ✓' : '') +
          '</button>'
        : '') +
      '<button class="choice" data-decoder="software" role="radio" aria-checked="' +
      (current === 'software') +
      '" ' +
      (reason ? 'disabled' : '') +
      '>软件解码' +
      (current === 'software' ? ' ✓' : '') +
      (reason ? ' · ' + esc(reason) : '') +
      '</button><p class="help">' +
      (canRemux
        ? originalOnly
          ? '此片原生直放仅使用 1×。选择其他倍速时自动切回 MSE，避免快放时画面跳帧、声音中断。'
          : '直放仅对本次播放生效。倍速、声音和音轨切换受电视支持限制。'
        : '') +
      (reason ? '' : '软件解码由电视 CPU 处理，性能和画质处理效果可能与硬件解码不同。') +
      '</p>',
  );
  dialog.querySelectorAll('[data-decoder]').forEach(
    (b) =>
      (b.onclick = async () => {
        if (decoderSwitchBusy) return;
        const decoder = b.dataset.decoder;
        if (decoder === current) {
          closePanel();
          return;
        }
        decoderSwitchBusy = true;
        const position = video.currentTime,
          paused = video.paused;
        clearTimeout(panelTimer);
        try {
          saveProgress().catch(fail);
          p.decoder = decoder === 'software' ? 'software' : 'hardware';
          p.engineChoice = decoder === 'hardware' ? 'mse' : decoder;
          p.directFailed = p.mseFailed = false;
          p.disableHardwareRate = decoder === 'direct';
          if (p.disableHardwareRate && originalOnly) playbackRate = 1;
          p.nativeRate = null;
          p.rateSerial = (p.rateSerial || 0) + 1;
          p.rateApplying = null;
          p.hardwareStats = null;
          p.audioStats = null;
          closePanel();
          await loadPlayback(position);
          if (state.play !== p) return;
          if (paused) video.pause();
          updatePlayingInfo();
        } catch (e) {
          fail(e);
        } finally {
          decoderSwitchBusy = false;
        }
      }),
  );
};
$('#mode').onclick = () => modePanel();
Object.assign(window.fntv, { modePanel, loadPlayback, softwareSupport });

document.addEventListener('visibilitychange', () => {
  if (document.hidden && state.play) {
    video.pause();
    saveProgress();
  }
});
