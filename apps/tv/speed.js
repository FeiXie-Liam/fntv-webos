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
  // Measure only uninterrupted playback, excluding buffering and seeks.
  let elapsed = 0,
    advanced = 0,
    lastWall = performance.now(),
    lastTime = video.currentTime,
    previousGood = false,
    attempts = 0;
  function sample() {
    if (request !== speedRequest || state.play !== p) return;
    let now = performance.now(),
      time = video.currentTime,
      dt = (now - lastWall) / 1000,
      delta = time - lastTime;
    let good =
      !video.paused &&
      !video.seeking &&
      video.readyState >= 3 &&
      dt < 1.5 &&
      delta > 0 &&
      delta < dt * 4;
    if (good && previousGood) {
      elapsed += dt;
      advanced += delta;
    }
    previousGood = good;
    lastWall = now;
    lastTime = time;
    attempts++;
    if (elapsed >= 5) {
      const measured = advanced / elapsed;
      log('speedMeasured', { requested: rate, measured, seconds: elapsed });
      if (Math.abs(measured - rate) <= Math.max(0.12, rate * 0.12)) {
        p.rateStatus = 'confirmed';
        updatePlayingInfo();
        return;
      }
      p.rateStatus = 'unverified';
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
    '<div class="panelSection"><p class="panelHint muted">选择播放倍速（支持 HDR 原画同步）</p>' +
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
        b.disabled = true;
        clearTimeout(panelTimer);
        try {
          await applyPlaybackRate(Number(b.dataset.speed));
          localStorage.setItem('fntv.speed', playbackRate);
          closePanel();
        } catch (e) {
          fail(e);
          b.disabled = false;
          panelActivity();
        }
      }),
  );
};
$('#speed').onclick = () => speedPanel();
// A resumed native pipeline may need audioOutput again, but must not restart measurement repeatedly.
video.addEventListener('ratechange', updatePlayingInfo);
Object.assign(window.fntv, { applyPlaybackRate, speedPanel, updatePlayingInfo });
