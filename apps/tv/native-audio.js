'use strict';
let nativeAudioBridge = null;
function needsLocalAudio(p) {
  const audio = p?.streams.audio_streams.find((a) => a.guid === p.audioGuid);
  return /^(dts|truehd)$/i.test(audio?.codec_name || '');
}
class NativeAudioBridge {
  constructor(p) {
    this.p = p;
    this.ctx = new AudioContext();
    this.sources = new Set();
    this.input = null;
    this.iterator = null;
    this.tempo = null;
    this.generation = 0;
    this.running = false;
    this.disposed = false;
    this.anchor = 0;
    this.rate = 1;
    this.driftStreak = 0;
    this.stats = { frames: 0, samples: 0, peak: 0, restarts: 0, errors: 0, maxDrift: 0 };
    p.localAudio = true;
    p.audioStats = this.stats;
    this.monitor = setInterval(() => this.checkClock(), 250);
  }
  alive(generation) {
    return (
      !this.disposed && this.generation === generation && this.running && state.play === this.p
    );
  }
  suspend() {
    this.running = false;
    this.anchor = 0;
    this.driftStreak = 0;
    this.generation++;
    this.input?.dispose();
    this.input = null;
    const iterator = this.iterator;
    this.iterator = null;
    iterator?.return().catch(() => {});
    this.tempo?.dispose();
    this.tempo = null;
    for (const source of this.sources) {
      try {
        source.stop();
      } catch (e) {}
    }
    this.sources.clear();
  }
  resume() {
    if (
      this.running ||
      this.disposed ||
      nativeVideo.paused ||
      nativeVideo.seeking ||
      nativeVideo.readyState < 3
    )
      return;
    this.running = true;
    const generation = ++this.generation;
    this.stats.restarts++;
    this.pump(generation).catch((e) => {
      if (!this.alive(generation)) return;
      this.stats.errors++;
      log('localAudioError', e.message);
      this.suspend();
      nativeVideo.muted = false;
      notify('音轨解码失败，请选择其他音轨：' + e.message);
    });
  }
  restart() {
    this.suspend();
    this.resume();
  }
  checkClock() {
    if (!this.running || nativeVideo.paused || nativeVideo.seeking) return;
    const media = (this.ctx.currentTime - this.anchor) * this.rate,
      delta = media - nativeVideo.currentTime;
    if (!Number.isFinite(delta) || !this.anchor) return;
    this.stats.maxDrift = Math.max(this.stats.maxDrift, Math.abs(delta));
    this.driftStreak = Math.abs(delta) > 0.18 ? this.driftStreak + 1 : 0;
    if (this.driftStreak >= 3) {
      log('localAudioResync', { delta });
      this.restart();
    }
  }
  schedule(samples, timestamp, generation) {
    if (!samples.length || !this.alive(generation)) return;
    const count = samples.length / 2,
      when = this.anchor + timestamp / this.rate,
      late = Math.max(0, this.ctx.currentTime - when),
      skip = Math.ceil(late * 48000);
    if (skip >= count) return;
    const buffer = this.ctx.createBuffer(2, count, 48000),
      left = buffer.getChannelData(0),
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
  }
  async pump(generation) {
    await this.ctx.resume();
    if (!this.alive(generation)) return;
    this.rate = playbackRate;
    const initialTime = nativeVideo.currentTime;
    for (
      let i = 0;
      i < 150 && nativeVideo.currentTime <= initialTime + 0.01 && this.alive(generation);
      i++
    )
      await new Promise((r) => setTimeout(r, 20));
    if (!this.alive(generation)) return;
    const start = nativeVideo.currentTime;
    this.anchor = this.ctx.currentTime - start / this.rate;
    const B = Mediabunny,
      input = new B.Input({
        source: new B.UrlSource(mediaUrl('/v/api/v1/media/range/' + this.p.v.media_guid), {
          maxCacheSize: 8 * 1024 * 1024,
          parallelism: 1,
          getRetryDelay: (n) => (n < 2 ? 1 : null),
        }),
        formats: B.ALL_FORMATS,
      });
    this.input = input;
    const tracks = await input.getAudioTracks();
    if (!this.alive(generation)) return;
    const list = this.p.streams.audio_streams.filter((a) => a.media_guid === this.p.v.media_guid),
      index = list.findIndex((a) => a.guid === this.p.audioGuid),
      track = tracks[Math.max(0, index)];
    if (!track) throw Error('未找到所选音轨');
    const sink = new B.AudioSampleSink(track),
      iterator = sink.samples(Math.max(0, start - 0.3));
    this.iterator = iterator;
    let outputFrames = 0,
      origin = null;
    for await (const sample of iterator) {
      if (!this.alive(generation)) {
        sample.close();
        break;
      }
      try {
        while (sample.timestamp > nativeVideo.currentTime + 1.2 && this.alive(generation))
          await new Promise((r) => setTimeout(r, 20));
        if (!this.alive(generation)) break;
        const count = sample.numberOfFrames,
          pcm = new Float32Array(count * 2);
        sample.copyTo(pcm, { planeIndex: 0, format: 'f32' });
        if (this.rate === 1) {
          this.schedule(pcm, sample.timestamp, generation);
          continue;
        }
        if (!this.tempo) {
          this.tempo = new AudioTempo();
          await this.tempo.init(48000, this.rate);
          origin = sample.timestamp;
        }
        const output = await this.tempo.process(pcm);
        this.schedule(output, origin + (outputFrames * this.rate) / 48000, generation);
        outputFrames += output.length / 2;
      } finally {
        sample.close();
      }
    }
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.monitor);
    this.suspend();
    this.ctx.close().catch(() => {});
    this.p.localAudio = false;
  }
}
function attachLocalAudio(p) {
  if (!needsLocalAudio(p)) return;
  nativeAudioBridge?.dispose();
  nativeAudioBridge = new NativeAudioBridge(p);
  nativeVideo.muted = true;
  log('localAudioAttached', { codec: selectedStreams(p).a?.codec_name });
  nativeAudioBridge.resume();
}
const cleanupBeforeNativeAudio = cleanupVideo;
cleanupVideo = function () {
  nativeAudioBridge?.dispose();
  nativeAudioBridge = null;
  nativeVideo.muted = false;
  cleanupBeforeNativeAudio();
};
for (const name of ['pause', 'waiting', 'seeking', 'ended'])
  nativeVideo.addEventListener(name, () => nativeAudioBridge?.suspend());
for (const name of ['playing', 'seeked'])
  nativeVideo.addEventListener(name, () => nativeAudioBridge?.resume());
nativeVideo.addEventListener('ratechange', () => nativeAudioBridge?.restart());
const audioPanelBeforeLocal = audioPanel;
audioPanel = function () {
  const p = state.play;
  if (!p || p.decoder === 'software') return audioPanelBeforeLocal();
  const tracks = p.streams.audio_streams.filter((a) => a.media_guid === p.v.media_guid);
  panel(
    '音轨',
    tracks
      .map(
        (a, i) =>
          '<button class="choice" data-audio-guid="' +
          esc(a.guid) +
          '" role="radio" aria-checked="' +
          (a.guid === p.audioGuid) +
          '">' +
          esc(
            [
              a.title,
              a.language,
              a.codec_name?.toUpperCase(),
              a.channels ? a.channels + ' 声道' : '',
            ]
              .filter(Boolean)
              .join(' · ') || '音轨 ' + (i + 1),
          ) +
          (a.guid === p.audioGuid ? ' ✓' : '') +
          '</button>',
      )
      .join('') || '<p>没有可用音轨</p>',
  );
  dialog.querySelectorAll('[data-audio-guid]').forEach(
    (b) =>
      (b.onclick = () => {
        const guid = b.dataset.audioGuid;
        if (guid === p.audioGuid) {
          closePanel();
          return;
        }
        const audio = tracks.find((a) => a.guid === guid),
          local = /^(dts|truehd)$/i.test(audio.codec_name || ''),
          index = tracks.findIndex((a) => a.guid === guid);
        if (!local && !nativeVideo.audioTracks?.[index]) {
          notify('电视未提供该音轨的切换接口');
          return;
        }
        nativeAudioBridge?.dispose();
        nativeAudioBridge = null;
        p.audioGuid = guid;
        if (local) attachLocalAudio(p);
        else {
          nativeVideo.muted = false;
          Array.from(nativeVideo.audioTracks).forEach((t, i) => (t.enabled = i === index));
        }
        closePanel();
        saveProgress();
      }),
  );
};
$('#audio').onclick = () => audioPanel();
Object.assign(window.fntv, { audioPanel, needsLocalAudio });
