'use strict';
let speedRequest = 0,
  speedCheckTimer = null;
function updatePlayingInfo() {
  const p = state.play;
  if (!p) return;
  const v = p.v,
    rate =
      p.rateStatus === 'checking'
        ? playbackRate + '×（验证中）'
        : p.rateStatus === 'unsupported'
          ? '1×（目标倍速未生效）'
          : playbackRate + '×';
  $('#playingInfo').textContent = [
    v.width + ' × ' + v.height,
    v.codec_name.toUpperCase(),
    v.color_range_type || 'SDR',
    p.decoder === 'software' ? '软件解码' : '硬件解码',
    rate,
  ].join(' · ');
}
const requestNativeRate = applyPlaybackRate;
applyPlaybackRate = async function (rate) {
  const p = state.play;
  if (!p) return;
  if (isHdrVideo(p.v) && rate !== 1) {
    notify('HDR 视频暂以 1× 播放，以保证流畅度');
    return;
  }
  const request = ++speedRequest;
  clearTimeout(speedCheckTimer);
  await requestNativeRate(rate);
  if (state.play !== p || request !== speedRequest) return;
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
      delta >= 0 &&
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
      p.rateStatus = 'unsupported';
      requestNativeRate(1)
        .then(() => {
          if (state.play === p && request === speedRequest) {
            localStorage.setItem('fntv.speed', '1');
            updatePlayingInfo();
            notify('此播放路径未达到 ' + rate + '×，已恢复 1×');
          }
        })
        .catch(fail);
      return;
    }
    if (attempts >= 45) {
      p.rateStatus = 'unverified';
      updatePlayingInfo();
      notify('缓冲或暂停中，暂无法验证倍速');
      return;
    }
    speedCheckTimer = setTimeout(sample, 500);
  }
  speedCheckTimer = setTimeout(sample, 500);
};
speedPanel = function () {
  const hdr = isHdrVideo(state.play?.v);
  panel(
    '播放速度',
    (hdr ? '<p class="help">HDR 视频暂以 1× 播放</p>' : '') +
      [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]
        .map(
          (s) =>
            '<button class="choice" data-speed="' +
            s +
            '" role="radio" aria-checked="' +
            (playbackRate === s) +
            '" ' +
            (hdr && s !== 1 ? 'disabled' : '') +
            '>' +
            (playbackRate === s ? '✓ ' : '') +
            s +
            '×</button>',
        )
        .join(''),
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
