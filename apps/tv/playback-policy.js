'use strict';
// Input 的并发和容量一旦打开就不能安全替换。为整次播放预算，运行时只调节生产者。
const playbackLimits = Object.freeze({
  maxRate: 2,
  minRate: 0.5,
  inputMiB: 8,
  // 交错轨在最高速度下至少要能同时覆盖约两秒的读取距离。
  sharedSeconds: 2.2,
  appendMiB: 8,
  maxAudioLead: 5,
  maxBatches: 3,
  sampleMs: 1500,
});
function sourceFrameRate(v) {
  for (const raw of [v.r_frame_rate, v.avg_frame_rate]) {
    const match = String(raw || '')
      .trim()
      .match(/^(\d+(?:\.\d+)?)(?:\/(\d+))?(?:\s*fps)?$/i);
    if (!match) continue;
    const fps = Number(match[1]) / Number(match[2] ?? 1);
    if (fps > 0 && fps <= 240) return fps;
  }
  return 0;
}
function playbackCapabilities(v) {
  const tag = { h264: 'avc1.42E01E', hevc: 'hvc1.1.6.L93.B0', h265: 'hvc1.1.6.L93.B0' }[
    String(v.codec_name).toLowerCase()
  ];
  const memory = Number(navigator.deviceMemory);
  return {
    mse:
      typeof MediaSource === 'function' &&
      typeof MediaSource.isTypeSupported === 'function' &&
      typeof AudioContext === 'function' &&
      typeof Worker === 'function',
    nativeMp4:
      !!tag &&
      nativeVideo.canPlayType?.('video/mp4; codecs="' + tag + ', mp4a.40.2"') === 'probably',
    constrained: memory > 0 && memory <= 1,
  };
}
function playbackPlan(p, rate, caps = playbackCapabilities(p.v || {})) {
  const v = p.v || {},
    file = p.file || {};
  const mkv = /mkv|matroska/i.test(v.wrapper || '') || /\.mkv$/i.test(file.file_name || '');
  const mp4 = !mkv && (/mp4/i.test(v.wrapper || '') || /\.mp4$/i.test(file.file_name || ''));
  const fps = sourceFrameRate(v);
  const estimated = (Number(file.size) * 8) / Number(v.duration || file.duration);
  const given = Number(v.bps);
  const bps =
    Number.isFinite(given) && given > 0
      ? given
      : Number.isFinite(estimated) && estimated > 0
        ? estimated
        : 14000000;
  const fastFrames = fps >= 50;
  const highDemand = (speed) =>
    (bps * speed * playbackLimits.sharedSeconds) / 8 > playbackLimits.inputMiB * 1048576;
  const sequential = mkv && (highDemand(playbackLimits.maxRate) || fastFrames);
  const originalOnly = highDemand(1) || fastFrames;
  const compact = !!(sequential || originalOnly || caps.constrained);
  const supported = /^(h264|hevc|h265|vp9|av1)$/i.test(v.codec_name || '');
  const canRemux = !!(
    supported &&
    caps.mse &&
    rate >= playbackLimits.minRate &&
    rate <= playbackLimits.maxRate
  );
  const audio = p.streams?.audio_streams?.filter((a) => a.media_guid === v.media_guid) || [];
  // 只有明确可直放且无需切轨的原速文件才绕过 MSE。真实解码配置在 open 中再核验。
  const simple =
    mp4 &&
    caps.nativeMp4 &&
    !isHdrVideo(v) &&
    !originalOnly &&
    audio.length === 1 &&
    /^(aac|mp4a)$/i.test(audio[0].codec_name) &&
    Number(audio[0].channels) > 0 &&
    Number(audio[0].channels) <= 2;
  let reason = 'shared',
    engine = 'mse';
  if (p.decoder === 'software' && !isHdrVideo(v)) {
    engine = 'software';
    reason = 'manual';
  } else if (!canRemux) {
    engine = 'direct';
    reason = 'capability';
  } else if (p.disableHardwareRate || p.mseFailed) {
    engine = 'direct';
    reason = p.mseFailed ? 'fallback' : 'manual';
  } else if (p.engineChoice === 'mse') {
    reason = 'manual';
  } else if (p.directFailed) {
    reason = 'fallback';
  } else if (rate !== 1) {
    reason = 'rate';
  } else if (simple) {
    engine = 'direct';
    reason = 'native-mp4';
  }
  return {
    engine,
    reason,
    canRemux,
    originalOnly: originalOnly && supported,
    mkv,
    fps,
    bps,
    sequential,
    readers: sequential ? 1 : 2,
    cacheMiB: sequential
      ? caps.constrained
        ? 32
        : 48
      : originalOnly
        ? caps.constrained
          ? 16
          : 32
        : playbackLimits.inputMiB,
    packetsMiB: caps.constrained ? 16 : compact ? 32 : 48,
    compact,
    constrained: !!caps.constrained,
  };
}
class PlaybackBudget {
  constructor(plan, stats) {
    this.plan = plan;
    this.stats = stats;
    this.reset();
  }
  reset() {
    this.previous = null;
    this.hold = 0;
    this.low = 0;
    this.rereads = 0;
    this.audioLow = false;
    Object.assign(this.stats, {
      supplyMbps: null,
      repeatRatio: null,
      pressure: 'initial',
      prefetch: !this.plan.compact,
    });
  }
  observe({ now, rate, playing, buffer, audio, waits }) {
    const s = this.stats;
    if (!playing) {
      this.previous = null;
      return;
    }
    const old = this.previous;
    if (old && old.rate === rate && now - old.now < playbackLimits.sampleMs) return;
    this.previous = {
      now,
      rate,
      bytes: s.containerBytes,
      repeated: s.repeatedBytes,
      waits,
      quota: s.quotaRetries,
    };
    if (!old || old.rate !== rate || now - old.now > playbackLimits.sampleMs * 4) return;
    const bytes = s.containerBytes - old.bytes;
    const repeat = Math.max(0, Math.min(bytes, s.repeatedBytes - old.repeated));
    // Observed unique bytes per wall second. A full buffer throttles input by design.
    const supply = ((bytes - repeat) * 8000) / (now - old.now);
    const demand = this.plan.bps * rate;
    const thin = buffer < Math.min(1, (playbackLimits.appendMiB * 8388608) / demand);
    this.audioLow = audio != null && audio < 0.25;
    const short = thin && supply < demand * 0.85;
    this.low = short ? this.low + 1 : 0;
    const reason =
      s.quotaRetries > old.quota
        ? 'quota'
        : waits > old.waits
          ? 'waiting'
          : bytes >= 1048576 && repeat > bytes / 5
            ? 'reread'
            : this.audioLow
              ? 'audio'
              : this.low >= 2
                ? 'supply'
                : null;
    if (reason) {
      if (reason === 'reread') this.rereads++;
      this.hold = 3;
      s.pressure = reason;
    } else if (this.hold > 0) this.hold--;
    if (!this.hold) s.pressure = 'normal';
    Object.assign(s, {
      supplyMbps: Math.round(supply / 100000) / 10,
      repeatRatio: bytes ? Math.round((1000 * repeat) / bytes) / 1000 : null,
      demandMbps: Math.round(demand / 100000) / 10,
      prefetch: !this.plan.compact && !this.hold && this.rereads < 2,
    });
  }
  warmSeconds() {
    const mib = Math.min(this.plan.packetsMiB * 0.8, this.plan.cacheMiB * 0.6);
    return Math.min(24, (mib * 8388608) / this.plan.bps);
  }
  keepBehind(pressure) {
    return pressure ? 0.15 : this.plan.compact || this.hold ? 0.5 : 10;
  }
  videoAhead(rate, bytes, audioLead) {
    const base = (bytes * 8) / (this.plan.bps * rate);
    // During pressure a larger reserve is safe only if audio is already decoded.
    const limit = this.hold && this.stats.pressure !== 'quota' ? 2.5 : 2;
    let ahead = base;
    if ((this.plan.sequential || this.hold) && rate > 1 && Number.isFinite(audioLead))
      ahead = Math.max(base, Math.min(limit * base, (audioLead - 0.5) / rate));
    return Math.max(0.5, Math.min(3, ahead));
  }
  audioAhead(rate, lead) {
    if (rate <= 1 && !this.hold) return 2;
    const reserve = this.hold ? 1.25 : 0.75;
    const target = this.plan.sequential || this.hold ? lead + reserve : rate;
    return Math.min(
      this.plan.constrained ? 3 : playbackLimits.maxAudioLead,
      Math.max(2, target, this.audioLow ? rate * 1.5 : 0),
    );
  }
  batchDepth(rate) {
    return this.plan.constrained
      ? 2
      : rate > 1 || this.plan.sequential || this.hold
        ? playbackLimits.maxBatches
        : 2;
  }
}
