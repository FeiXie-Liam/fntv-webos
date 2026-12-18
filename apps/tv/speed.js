'use strict';
let speedRequest = 0,
  speedCheckTimer = null;
function updatePlayingInfo() {
  const p = state.play,
    el = $('#playingInfo');
  if (!p || !el) return;
  const v = p.v || {},
    rate = playbackRate + '×',
    pills = [];
  if (v.width && v.height)
    pills.push('<span class="specPill">' + esc(v.width + ' × ' + v.height) + '</span>');
  if (v.codec_name)
    pills.push('<span class="specPill">' + esc(v.codec_name.toUpperCase()) + '</span>');
  pills.push(
    '<span class="specPill' +
      (typeof isHdrVideo === 'function' && isHdrVideo(v) ? ' isHdr' : '') +
      '">' +
      esc(v.color_range_type || 'SDR') +
      '</span>',
  );
  pills.push(
    '<span class="specPill">' + esc(p.decoder === 'software' ? '软件解码' : '硬件解码') + '</span>',
  );
  pills.push(
    '<span class="specPill' +
      (playbackRate !== 1 ? ' isAccent' : '') +
      '">' +
      esc(rate) +
      '</span>',
  );
  el.innerHTML = pills.join(' ');
}
let requestNativeRate = applyPlaybackRate;
applyPlaybackRate = async function (rate) {
  const p = state.play;
  if (!p) return;
  const request = ++speedRequest;
  clearTimeout(speedCheckTimer);
  await requestNativeRate(rate);
  if (state.play !== p || request !== speedRequest) return;
  if (playbackRate !== rate) {
    updatePlayingInfo();
    return;
  }
  p.rateStatus = rate === 1 ? 'confirmed' : 'checking';
  updatePlayingInfo();
  if (rate === 1) return;
  // Count stalls in elapsed time. A clock advancing alone cannot prove audio or video output.
  const target = video,
    element = $('#video');
  const sampleQuality = () => element?.getVideoPlaybackQuality?.();
  let firstQuality = sampleQuality(),
    firstAudio = p.audioStats?.scheduledSeconds;
  const stats = p.audioStats;
  let elapsed = 0,
    advanced = 0,
    lastWall = performance.now(),
    lastTime = video.currentTime,
    previousGood = false,
    attempts = 0;
  function sample() {
    if (request !== speedRequest || state.play !== p || video !== target || playbackRate !== rate)
      return;
    const now = performance.now(),
      time = video.currentTime,
      dt = (now - lastWall) / 1000,
      delta = time - lastTime;
    const good =
      !video.paused && !video.seeking && dt > 0 && dt < 1.5 && delta >= 0 && delta < dt * 4;
    if (good && previousGood) {
      elapsed += dt;
      advanced += delta;
    } else {
      elapsed = advanced = 0;
      firstQuality = sampleQuality();
      firstAudio = p.audioStats?.scheduledSeconds;
    }
    previousGood = good;
    lastWall = now;
    lastTime = time;
    attempts++;
    if (elapsed >= 5) {
      const measured = advanced / elapsed;
      log('speedMeasured', { requested: rate, measured, seconds: elapsed });
      const quality = sampleQuality(),
        frames = quality?.totalVideoFrames - firstQuality?.totalVideoFrames;
      const dropped = quality?.droppedVideoFrames - firstQuality?.droppedVideoFrames;
      const scheduled = p.audioStats?.scheduledSeconds - firstAudio;
      const clockOk = Math.abs(measured - rate) <= Math.max(0.12, rate * 0.12);
      const audioOk = p.localAudio && p.audioStats === stats && scheduled >= elapsed * 0.75;
      const frameOk = frames > 0 && dropped < frames * 0.05;
      p.rateEvidence = { requested: rate, measured, frames, dropped, scheduled };
      if (clockOk && audioOk && frameOk) {
        p.rateStatus = 'confirmed';
        updatePlayingInfo();
        return;
      }
      p.rateStatus = clockOk && !p.localAudio ? 'clock-only' : 'unverified';
      return;
    }
    if (attempts >= 45) {
      p.rateStatus = 'unverified';
      return;
    }
    speedCheckTimer = setTimeout(sample, 500);
  }
  speedCheckTimer = setTimeout(sample, 500);
};
speedPanel = function () {
  panel(
    '播放速度',
    '<div class="panelSection"><p class="panelHint muted">' +
      (typeof directNeedsOriginalSpeed === 'function' && directNeedsOriginalSpeed(state.play)
        ? '此片倍速使用 MSE 硬解。若频繁缓冲，可降低倍速或恢复 1×。'
        : '实际倍速和声音取决于片源与电视支持。') +
      '</p>' +
      [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]
        .map(
          (s) =>
            '<button class="choice" data-speed="' +
            s +
            '" role="radio" aria-checked="' +
            (playbackRate === s) +
            '">' +
            (playbackRate === s ? '✓ ' : '') +
            (s === 1 ? '1× · 原速' : s + '×') +
            '</button>',
        )
        .join('') +
      '</div>',
  );
  dialog.querySelectorAll('[data-speed]').forEach(
    (b) =>
      (b.onclick = async () => {
        const p = state.play,
          request = speedRequest + 1;
        b.disabled = true;
        clearTimeout(panelTimer);
        try {
          await applyPlaybackRate(Number(b.dataset.speed));
          if (state.play !== p || request !== speedRequest) return;
          localStorage.setItem('fntv.speed', playbackRate);
          if (b.isConnected && !dialog.hidden) closePanel();
        } catch (e) {
          if (state.play !== p || request !== speedRequest || !b.isConnected || dialog.hidden)
            return;
          fail(e);
          panelActivity();
        } finally {
          b.disabled = false;
        }
      }),
  );
};
$('#speed').onclick = () => speedPanel();
// A resumed native pipeline may need audioOutput again, but must not restart measurement repeatedly.
video.addEventListener('ratechange', updatePlayingInfo);
Object.assign(window.fntv, { applyPlaybackRate, speedPanel, updatePlayingInfo });
