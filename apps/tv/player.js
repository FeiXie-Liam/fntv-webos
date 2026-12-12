'use strict';
// webOS native playback. The local service only supplies authenticated bytes.
let relaySubscription = null,
  relayConfig = null,
  subtitleCues = [],
  subtitleOffset = 0,
  loadTimer = null;
let playerMode = 'direct'; // No NAS transcode requests are allowed in hardware-only builds.
let playbackRate = Number(localStorage.getItem('fntv.speed') || 1);
let subtitleSize = Number(localStorage.getItem('fntv.subtitleSize') || 42);
let autoNext = localStorage.getItem('fntv.autoNext') !== 'false';
let nativeRateTimer = null;
async function applyPlaybackRate(rate) {
  const p = state.play,
    target = video;
  if (!p || !Number.isFinite(rate) || rate < 0.5 || rate > 2) return;
  if (p.nativeRate?.mediaId === target.mediaId && p.nativeRate.rate === rate) return;
  if (p.rateApplying?.rate === rate && p.rateApplying.target === target)
    return p.rateApplying.promise;
  const serial = (p.rateSerial = (p.rateSerial || 0) + 1);
  playbackRate = rate;
  if (target.playbackRate !== rate) target.playbackRate = rate;
  if (p.decoder === 'software') return;
  const promise = (async () => {
    await new Promise((r) => setTimeout(r, 80));
    if (state.play !== p || video !== target || p.rateSerial !== serial || !target.mediaId) return;
    const mediaId = target.mediaId;
    const result = await new Promise((resolve) => {
      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => done({ returnValue: false, errorText: '倍速切换超时' }), 1200);
      try {
        webOS.service.request('luna://com.webos.media', {
          method: 'setPlayRate',
          parameters: { mediaId, playRate: rate, audioOutput: true },
          onSuccess: done,
          onFailure: done,
          onComplete: done,
        });
      } catch (error) {
        done({ returnValue: false, errorText: error.message });
      }
    });
    if (state.play !== p || video !== target || p.rateSerial !== serial) return;
    log('nativeRate', { rate, audioOutput: true, returnValue: result.returnValue });
    if (!result.returnValue) {
      if (target.playbackRate !== 1) target.playbackRate = 1;
      playbackRate = 1;
      p.nativeRate = null;
      throw Error('电视未接受带声音的倍速：' + (result.errorText || ''));
    }
    p.nativeRate = { mediaId, rate };
  })();
  p.rateApplying = { rate, promise, target };
  try {
    return await promise;
  } finally {
    if (p.rateApplying?.promise === promise) p.rateApplying = null;
  }
}
const dialog = document.createElement('div');
dialog.id = 'playerDialog';
dialog.hidden = true;
document.body.appendChild(dialog);
const seekOverlay = document.createElement('div');
seekOverlay.id = 'seekOverlay';
seekOverlay.hidden = true;
document.body.appendChild(seekOverlay);
let seekTimer = null,
  panelTimer = null,
  panelOpener = null,
  playerNavigator = null;
let lastClockText = '';
function updatePlayerClock() {
  const el = $('#playerClock');
  if (!el) return;
  const now = new Date(),
    t = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
  if (t !== lastClockText || el.textContent !== t) {
    lastClockText = t;
    el.textContent = t;
  }
}
let timeNodes = null,
  lastTimeKey = '',
  lastProgressPct = -1,
  seekNodes = null;
function ensureTimeNodes(timeEl) {
  if (timeNodes && timeNodes.root === timeEl && timeNodes.played.isConnected) return timeNodes;
  timeEl.innerHTML =
    '<span class="timePlayed"></span> <span class="timeSep">/</span> <span class="timeTotal"></span> <span class="timeRemain"></span>';
  timeNodes = {
    root: timeEl,
    played: timeEl.querySelector('.timePlayed'),
    total: timeEl.querySelector('.timeTotal'),
    remain: timeEl.querySelector('.timeRemain'),
  };
  return timeNodes;
}
function renderPlayerTime(current, duration, force = false) {
  const hudEl = $('#hud');
  if (!force && !state.seekPreview && hudEl?.classList.contains('hide')) return;
  const timeEl = $('#time'),
    progressEl = $('#progress'),
    validDuration = Number.isFinite(duration) && duration > 0,
    safeCurrent = Math.max(0, Number.isFinite(current) ? current : 0),
    curSec = Math.floor(safeCurrent),
    durSec = validDuration ? Math.floor(duration) : 0,
    timeKey = validDuration ? curSec + '|' + durSec : curSec + '|0';
  if (timeEl && (force || timeKey !== lastTimeKey)) {
    lastTimeKey = timeKey;
    if (validDuration) {
      const nodes = ensureTimeNodes(timeEl),
        remain = Math.max(0, duration - safeCurrent),
        playedStr = clock(safeCurrent),
        totalStr = clock(duration),
        remainStr = '剩余 ' + clock(remain);
      if (nodes.played.textContent !== playedStr) nodes.played.textContent = playedStr;
      if (nodes.total.textContent !== totalStr) nodes.total.textContent = totalStr;
      if (nodes.remain.textContent !== remainStr) nodes.remain.textContent = remainStr;
    } else {
      timeNodes = null;
      timeEl.textContent = clock(safeCurrent) + ' / 00:00';
    }
  }
  if (progressEl) {
    const pct = validDuration
      ? Math.round(Math.min(100, Math.max(0, (safeCurrent / duration) * 100)) * 20) / 20
      : 0;
    if (force || pct !== lastProgressPct) {
      lastProgressPct = pct;
      progressEl.style.width = pct + '%';
    }
  }
}
function hideControls() {
  clearTimeout(state.hudTimer);
  $('#hud').classList.add('hide');
}
hud = function () {
  if ($('#player').hidden) return;
  const hudEl = $('#hud'),
    wasHidden = hudEl.classList.contains('hide');
  if (wasHidden) {
    updatePlayerClock();
    hudEl.classList.remove('hide');
    renderPlayerTime(state.seekPreview?.target ?? video.currentTime, video.duration, true);
  }
  clearTimeout(state.hudTimer);
  state.hudTimer = setTimeout(hideControls, 5000);
};
function panelActivity() {
  clearTimeout(panelTimer);
  if (!dialog.hidden) panelTimer = setTimeout(closePanel, 5000);
}
function seekBy(delta) {
  const duration = video.duration;
  if (!Number.isFinite(duration) || duration <= 0) return;
  let preview = state.seekPreview;
  if (!preview) {
    const initial = state.seekOperation?.target ?? video.currentTime;
    preview = state.seekPreview = {
      target: initial,
      initial,
      wasPaused: state.seekOperation?.wasPaused ?? video.paused,
    };
    video.pause();
  }
  preview.target = Math.max(0, Math.min(duration - 0.2, preview.target + delta));
  hideControls();
  const distance = preview.target - preview.initial,
    offsetSeconds = Math.abs(Math.round(distance));
  if (!seekNodes || !seekNodes.badge.isConnected) {
    seekOverlay.innerHTML =
      '<span class="seekBadge"></span> <span class="seekTime"><span class="seekTarget"></span><span class="seekTotal"></span></span>';
    seekNodes = {
      badge: seekOverlay.querySelector('.seekBadge'),
      target: seekOverlay.querySelector('.seekTarget'),
      total: seekOverlay.querySelector('.seekTotal'),
    };
  }
  seekNodes.badge.textContent = (distance < 0 ? '◀ −' : '▶ ＋') + offsetSeconds + ' 秒';
  seekNodes.target.textContent = clock(preview.target);
  seekNodes.total.textContent = ' / ' + clock(duration);
  renderPlayerTime(preview.target, duration, true);
  seekOverlay.hidden = false;
  clearTimeout(seekTimer);
  seekTimer = setTimeout(commitSeekPreview, 300);
}
let seekSequence = 0;
async function commitSeekPreview() {
  const preview = state.seekPreview;
  if (!preview) return;
  state.seekPreview = null;
  clearTimeout(seekTimer);
  const sequence = ++seekSequence,
    targetVideo = video,
    p = state.play;
  state.seekOperation = { ...preview, sequence };
  try {
    if (typeof targetVideo.seekTo === 'function') await targetVideo.seekTo(preview.target);
    else targetVideo.currentTime = preview.target;
    if (sequence !== seekSequence || state.play !== p || video !== targetVideo) return;
    if (!preview.wasPaused && !state.seekPreview) await targetVideo.play();
    log('remoteSeek', { delta: preview.target - preview.initial, time: preview.target });
  } catch (error) {
    if (sequence === seekSequence) fail(error);
  } finally {
    if (sequence === seekSequence) {
      state.seekOperation = null;
      if (!state.seekPreview) seekTimer = setTimeout(() => (seekOverlay.hidden = true), 1200);
    }
  }
}
function cancelSeekPreview() {
  seekSequence++;
  clearTimeout(seekTimer);
  state.seekPreview = null;
  state.seekOperation = null;
}
function scrollPanelTarget(el, preRect) {
  if (!el) return;
  const panelEl = el.closest?.('.panel');
  if (!panelEl) {
    el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    return;
  }
  const pr = panelEl.getBoundingClientRect(),
    er = preRect || el.getBoundingClientRect();
  if (pr.height <= 0 || er.height <= 0) return;
  const pad = 28;
  if (er.top < pr.top + pad)
    panelEl.scrollTop = Math.max(0, panelEl.scrollTop + er.top - (pr.top + pad));
  else if (er.bottom > pr.bottom - pad)
    panelEl.scrollTop = Math.max(0, panelEl.scrollTop + er.bottom - (pr.bottom - pad));
}
function closePanel() {
  clearTimeout(panelTimer);
  clearTimeout(state.dialogImageTimer);
  playerNavigator?.dispose();
  playerNavigator = null;
  dialog.classList.remove('dialogTheater');
  dialog.hidden = true;
  dialog.innerHTML = '';
  if (!$('#player').hidden) {
    hud();
    focusNoScroll(panelOpener?.isConnected && !panelOpener.disabled ? panelOpener : $('#pause'));
  }
  panelOpener = null;
}
function focusPanelSelection() {
  const el =
    dialog.querySelector(
      '[aria-checked="true"]:not(:disabled),[aria-current="true"]:not(:disabled)',
    ) || dialog.querySelector('button:not(:disabled),input:not(:disabled),select:not(:disabled)');
  focusNoScroll(el);
  const runAfterPaint = () => {
    if (dialog.hidden) return;
    if (dialog.classList.contains('dialogTheater')) scrollPanelTarget(el);
    if (dialog.querySelector('[data-img]')) hydrateImages(dialog);
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(runAfterPaint);
  else setTimeout(runAfterPaint, 0);
}
function panel(title, html, footer = true) {
  if (dialog.hidden) panelOpener = document.activeElement;
  hideControls();
  dialog.classList.remove('dialogTheater');
  const footerHtml =
    footer === false
      ? ''
      : '<div class="panelFooter">' +
        (typeof footer === 'string' ? footer : '') +
        '<button id="closePanel">返回</button></div>';
  dialog.innerHTML =
    '<div class="panel"><div class="panelHeader"><h2>' +
    esc(title) +
    '</h2></div><div class="panelBody">' +
    html +
    '</div>' +
    footerHtml +
    '</div>';
  dialog.hidden = false;
  if ($('#closePanel')) $('#closePanel').onclick = closePanel;
  focusPanelSelection();
  panelActivity();
}
function serviceCall(method, parameters = {}, subscribe = false) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let call = webOS.service.request('luna://org.fntv.webos.service', {
      method,
      parameters,
      subscribe,
      onSuccess: (r) => {
        if (!settled) {
          settled = true;
          resolve(r);
        }
      },
      onFailure: (r) => reject(Error(r.errorText || '本地播放服务不可用')),
    });
    if (subscribe) relaySubscription = call;
  });
}
async function configureRelay() {
  if (relaySubscription) {
    relaySubscription.cancel();
    relaySubscription = null;
  }
  relayConfig = await serviceCall('configure', { base: state.base, token: state.token }, true);
  return relayConfig;
}
function mediaUrl(path) {
  return (
    relayConfig.url +
    path +
    (path.includes('?') ? '&' : '?') +
    'key=' +
    encodeURIComponent(relayConfig.key)
  );
}
function cleanupVideo() {
  cancelSeekPreview();
  clearTimeout(loadTimer);
  clearTimeout(state.hudTimer);
  clearTimeout(seekTimer);
  clearTimeout(panelTimer);
  seekOverlay.hidden = true;
  if (window.hls) {
    window.hls.destroy();
    window.hls = null;
  }
  video.pause();
  video.removeAttribute('src');
  video.innerHTML = '';
  video.load();
  subtitleCues = [];
  $('#subtitles').textContent = '';
}
function selectedStreams(p) {
  return {
    v: p.streams.video_streams.find((v) => v.guid === p.videoGuid) || p.v,
    a: p.streams.audio_streams.find((a) => a.guid === p.audioGuid),
  };
}
async function loadPlayback(resume) {
  const p = state.play;
  if (!p) return;
  cleanupVideo();
  const generation = state.generation;
  await configureRelay();
  const { v, a } = selectedStreams(p);
  p.v = v;
  p.mode = playerMode;
  p.start = resume;
  p.loaded = false;
  p.failed = false;
  let path = '/v/api/v1/media/range/' + v.media_guid,
    mime = 'video/mp4';
  const needsRemux = false;
  p.transport = 'direct';
  p.playLink = path;
  if (generation !== state.generation) return;
  if (typeof attachLocalAudio === 'function') attachLocalAudio(p, resume);
  const src = document.createElement('source');
  src.src = mediaUrl(path);
  src.type =
    mime +
    ';mediaOption=' +
    encodeURI(
      JSON.stringify({
        mediaTransportType: mime.includes('mpegurl') ? 'HLS' : 'URI',
        option: { transmission: { playTime: { start: Math.round(resume * 1000) } } },
      }),
    );
  video.appendChild(src);
  video.load();
  video.playbackRate = playbackRate;
  if (typeof updatePlayingInfo === 'function') {
    updatePlayingInfo();
  } else if ($('#playingInfo')) {
    $('#playingInfo').innerHTML = [
      v.width && v.height
        ? '<span class="specPill">' + esc(v.width + ' × ' + v.height) + '</span>'
        : '',
      v.codec_name ? '<span class="specPill">' + esc(v.codec_name.toUpperCase()) + '</span>' : '',
      '<span class="specPill' +
        (isHdrVideo(v) ? ' isHdr' : '') +
        '">' +
        esc(v.color_range_type || 'SDR') +
        '</span>',
      '<span class="specPill">' + esc(needsRemux ? '电视解码' : '硬件解码') + '</span>',
      '<span class="specPill' +
        (playbackRate !== 1 ? ' isAccent' : '') +
        '">' +
        esc(playbackRate + '×') +
        '</span>',
    ]
      .filter(Boolean)
      .join(' ');
  }
  $('#playerMessage').textContent = '正在缓冲…';
  loadTimer = setTimeout(() => {
    if (state.play && !state.play.loaded) {
      state.play.failed = true;
      $('#playerMessage').textContent = '加载超时，请检查网络后重试。';
      hud();
    }
  }, 30000);
  video.play().catch((e) => {
    if (e.name !== 'AbortError') fail(e);
  });
  if (p.subtitleGuid && p.subtitleGuid !== '_no_display_') await loadSubtitle(p.subtitleGuid, true);
  log('nativeLoad', {
    mode: p.mode,
    transport: p.transport,
    video: v,
    audioCodec: needsRemux ? 'aac' : a?.codec_name,
  });
}
play = async function (guid, start) {
  cancelImages();
  try {
    if (state.play) await saveProgress();
    cleanupVideo();
    const generation = ++state.generation;
    const [info, streams] = await Promise.all([
      api('play/info', {
        item_guid: guid,
        media_guid: '',
        video_guid: '',
        audio_guid: '',
        subtitle_guid: '',
      }),
      api('stream/list/' + guid),
    ]);
    if (generation !== state.generation) return;
    let v =
      streams.video_streams.find((x) => x.guid === info.video_guid) || streams.video_streams[0];
    if (!v) throw Error('此项目没有可播放的视频');
    let audio =
      streams.audio_streams.find(
        (x) => x.guid === info.audio_guid && x.media_guid === v.media_guid,
      ) || streams.audio_streams.find((x) => x.media_guid === v.media_guid);
    state.play = {
      info,
      streams,
      v,
      videoGuid: v.guid,
      audioGuid: audio?.guid || '',
      subtitleGuid: info.subtitle_guid || '_no_display_',
      file: streams.files.find((x) => x.guid === v.media_guid),
      start: start ?? info.ts ?? 0,
    };
    $('#shell').hidden = true;
    $('#player').hidden = false;
    $('#playingTitle').textContent = [
      info.item.tv_title,
      info.item.episode_number ? '第 ' + info.item.episode_number + ' 集' : '',
      info.item.title,
    ]
      .filter(Boolean)
      .join(' · ');
    renderPlayerTime(start ?? info.ts ?? 0, Number(info.item.duration || 0));
    closePanel();
    hud();
    updateEpisodeControls();
    await loadPlayback(start ?? info.ts ?? 0);
    $('#pause').focus();
  } catch (e) {
    fail(e);
    $('#playerMessage').textContent = e.message;
    hud();
  }
};
saveProgress = async function () {
  const p = state.play;
  if (!p || !p.loaded || p.failed || !Number.isFinite(video.duration) || video.currentTime < 1)
    return;
  rememberPlayback(p);
  try {
    await api('play/record', {
      item_guid: p.info.guid,
      media_guid: p.v.media_guid,
      video_guid: p.v.guid,
      audio_guid: p.audioGuid,
      subtitle_guid: p.subtitleGuid,
      ts: Math.floor(video.currentTime),
      resolution: p.v.resolution_type,
      bitrate: p.v.bps,
      play_link: p.playLink,
      watched: video.ended ? 1 : 0,
    });
  } catch (e) {
    log('progressError', e.message);
  }
};
stop = async function () {
  const stoppedAt = video.currentTime;
  await saveProgress();
  state.generation++;
  cleanupVideo();
  playerNavigator?.dispose();
  playerNavigator = null;
  dialog.hidden = true;
  dialog.innerHTML = '';
  $('#player').hidden = true;
  $('#shell').hidden = false;
  const last = state.play;
  state.play = null;
  if (last && state.detailNavigator) {
    state.resumeGuid = last.info.guid;
    if ($('#play'))
      $('#play').textContent = '继续播放 · 第 ' + last.info.item.episode_number + ' 集';
  }
  if (last && state.detailNavigator)
    await state.detailNavigator.select(last.info.guid, last.info.parent_guid);
  if (relaySubscription) {
    relaySubscription.cancel();
    relaySubscription = null;
  }
  if (typeof updateHistoryResume === 'function') updateHistoryResume(last, stoppedAt);
  if (!state.detailNavigator)
    (state.playReturnFocus?.isConnected ? state.playReturnFocus : $('#play'))?.focus();
  state.playReturnFocus = null;
};
async function loadSubtitle(guid) {
  subtitleCues = [];
  $('#subtitles').textContent = '';
  const p = state.play;
  if (!p) return;
  p.subtitleGuid = guid;
  if (guid === '_no_display_') return;
  let track = p.streams.subtitle_streams.find((s) => s.guid === guid);
  if (track?.is_bitmap) {
    notify('PGS/图形字幕暂不能叠加到原画；请选择 SRT/ASS 文本字幕。');
    return;
  }
  try {
    const r = await fetch(mediaUrl('/v/api/v1/subtitle/dl/' + guid));
    if (!r.ok) throw Error('字幕读取失败');
    const text = await r.text();
    subtitleCues = parseSubtitles(text);
    log('subtitleLoaded', { guid, count: subtitleCues.length });
    if (!subtitleCues.length) notify('未找到可显示的文本字幕');
  } catch (e) {
    fail(e);
  }
}
function timestamp(s) {
  let a = s.trim().replace(',', '.').split(':').map(Number);
  return a.reduce((x, y) => x * 60 + y, 0);
}
function parseSubtitles(text) {
  let cues = [];
  if (text.includes('[Events]')) {
    let format = [
      'layer',
      'start',
      'end',
      'style',
      'name',
      'marginl',
      'marginr',
      'marginv',
      'effect',
      'text',
    ];
    for (let line of text.split(/\r?\n/)) {
      if (line.startsWith('Format:'))
        format = line
          .slice(7)
          .trim()
          .toLowerCase()
          .split(',')
          .map((x) => x.trim());
      if (line.startsWith('Dialogue:')) {
        let cells = line.slice(9).trim().split(','),
          ti = format.indexOf('text'),
          s = cells
            .slice(ti)
            .join(',')
            .replace(/\{[^}]*\}/g, '')
            .replace(/\\[Nn]/g, '\n')
            .replace(/\\h/g, ' ');
        cues.push({
          start: timestamp(cells[format.indexOf('start')]),
          end: timestamp(cells[format.indexOf('end')]),
          text: s,
        });
      }
    }
  } else {
    for (let block of text.replace(/\r/g, '').split(/\n\s*\n/)) {
      let lines = block.split('\n'),
        at = lines.findIndex((x) => x.includes('-->'));
      if (at < 0) continue;
      let parts = lines[at].split('-->');
      cues.push({
        start: timestamp(parts[0]),
        end: timestamp(parts[1].trim().split(/\s+/)[0]),
        text: lines
          .slice(at + 1)
          .join('\n')
          .replace(/<[^>]*>/g, ''),
      });
    }
  }
  return cues
    .filter((x) => Number.isFinite(x.start) && Number.isFinite(x.end))
    .sort((a, b) => a.start - b.start);
}
let lastSubtitleText = null,
  lastSubtitleSize = 0,
  lastSubtitleCueIdx = 0,
  lastSubtitleCuesRef = null;
function renderSubtitles() {
  const el = $('#subtitles');
  if (!el) return;
  let text = '';
  if (subtitleCues.length) {
    if (lastSubtitleCuesRef !== subtitleCues) {
      lastSubtitleCuesRef = subtitleCues;
      lastSubtitleCueIdx = 0;
    }
    const t = video.currentTime - subtitleOffset;
    let i = Math.min(lastSubtitleCueIdx, subtitleCues.length - 1);
    while (i > 0 && subtitleCues[i].start > t) i--;
    while (i < subtitleCues.length && subtitleCues[i].end <= t) i++;
    lastSubtitleCueIdx = i;
    const active = [];
    for (let j = i; j < subtitleCues.length && subtitleCues[j].start <= t; j++) {
      if (t < subtitleCues[j].end) active.push(subtitleCues[j].text);
    }
    text = active.join('\n');
  }
  if (text !== lastSubtitleText) {
    lastSubtitleText = text;
    el.textContent = text;
  }
  if (subtitleSize !== lastSubtitleSize) {
    lastSubtitleSize = subtitleSize;
    el.style.fontSize = subtitleSize + 'px';
  }
}
function speedPanel() {
  panel(
    '播放速度',
    [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]
      .map(
        (s) =>
          '<button class="choice" data-speed="' +
          s +
          '">' +
          (playbackRate === s ? '✓ ' : '') +
          s +
          '×</button>',
      )
      .join(''),
  );
  dialog.querySelectorAll('[data-speed]').forEach(
    (b) =>
      (b.onclick = async () => {
        try {
          await applyPlaybackRate(Number(b.dataset.speed));
          localStorage.setItem('fntv.speed', playbackRate);
          notify('播放速度 ' + playbackRate + '×');
          closePanel();
        } catch (e) {
          fail(e);
        }
      }),
  );
}
function audioPanel() {
  const tracks = Array.from(video.audioTracks || []);
  panel(
    '音轨',
    tracks.length
      ? tracks
          .map(
            (t, i) =>
              '<button class="choice" data-native-audio="' +
              i +
              '" role="radio" aria-checked="' +
              t.enabled +
              '">' +
              (t.enabled ? '✓ ' : '') +
              esc(t.label || t.language || '音轨 ' + (i + 1)) +
              '</button>',
          )
          .join('')
      : '<p>电视未提供可切换的音轨。</p><p class="help">此版本禁止 NAS 转码。DTS / TrueHD 等音轨可能无法出声，需电视或外接音响支持。</p>',
  );
  dialog.querySelectorAll('[data-native-audio]').forEach(
    (b) =>
      (b.onclick = () => {
        tracks.forEach((t, i) => (t.enabled = i === Number(b.dataset.nativeAudio)));
        closePanel();
      }),
  );
}
function subtitlePanel() {
  const p = state.play;
  let list = p.streams.subtitle_streams.filter(
    (s) => s.media_guid === p.v.media_guid || s.is_external,
  );
  panel(
    '字幕',
    '<div class="panelSection"><p class="panelSectionTitle muted">字幕轨道</p><button class="choice" data-sub="_no_display_" role="radio" aria-checked="' +
      (p.subtitleGuid === '_no_display_') +
      '">' +
      (p.subtitleGuid === '_no_display_' ? '✓ ' : '') +
      '关闭字幕</button>' +
      list
        .map(
          (s) =>
            '<button class="choice" data-sub="' +
            s.guid +
            '" role="radio" aria-checked="' +
            (s.guid === p.subtitleGuid) +
            '" ' +
            (s.is_bitmap ? 'disabled' : '') +
            '>' +
            (s.guid === p.subtitleGuid ? '✓ ' : '') +
            esc(
              [
                s.title,
                s.language,
                s.format,
                s.is_external ? '外挂' : '内嵌',
                s.is_bitmap ? '图形字幕' : '',
              ]
                .filter(Boolean)
                .join(' · '),
            ) +
            '</button>',
        )
        .join('') +
      '</div><div class="panelSection"><p class="panelSectionTitle muted">字号调节</p><div class="row"><button id="subSmall">字幕缩小</button><button id="subLarge">字幕放大</button><span id="subSizeValue" class="muted">' +
      subtitleSize +
      ' px</span></div></div><div class="panelSection"><p class="panelSectionTitle muted">时间轴微调</p><div class="row"><button id="subEarlier">提前 0.5 秒</button><button id="subLater">延后 0.5 秒</button><span id="subOffset" class="muted">偏移 ' +
      subtitleOffset +
      ' 秒</span></div></div>',
  );
  dialog.querySelectorAll('[data-sub]').forEach(
    (b) =>
      (b.onclick = async () => {
        if (await loadSubtitle(b.dataset.sub)) closePanel();
      }),
  );
  $('#subSmall').onclick = () => {
    subtitleSize = Math.max(24, subtitleSize - 4);
    localStorage.setItem('fntv.subtitleSize', subtitleSize);
    if ($('#subSizeValue')) $('#subSizeValue').textContent = subtitleSize + ' px';
    renderSubtitles();
  };
  $('#subLarge').onclick = () => {
    subtitleSize = Math.min(80, subtitleSize + 4);
    localStorage.setItem('fntv.subtitleSize', subtitleSize);
    if ($('#subSizeValue')) $('#subSizeValue').textContent = subtitleSize + ' px';
    renderSubtitles();
  };
  $('#subEarlier').onclick = () => {
    subtitleOffset -= 0.5;
    $('#subOffset').textContent = '偏移 ' + subtitleOffset + ' 秒';
    renderSubtitles();
  };
  $('#subLater').onclick = () => {
    subtitleOffset += 0.5;
    $('#subOffset').textContent = '偏移 ' + subtitleOffset + ' 秒';
    renderSubtitles();
  };
}
async function episodeList() {
  const p = state.play;
  if (!p || p.info.type !== 'Episode') return [];
  return seasonEpisodes(p.info.parent_guid || p.info.item.parent_guid);
}
async function playerSeasons(p) {
  const parent = p.info.parent_guid || p.info.item.parent_guid;
  if (!parent || p.info.type !== 'Episode') return [];
  const season = await api('item/' + parent);
  return season.parent_guid ? asList(await api('season/list/' + season.parent_guid)) : [season];
}
async function episodesPanel() {
  const p = state.play;
  if (!p) return;
  try {
    const seasons = await playerSeasons(p);
    if (state.play !== p) return;
    panel(
      '选集',
      '<div id="playerEpisodes"></div>',
      '<button id="autoNext" class="' +
        (autoNext ? 'selected' : '') +
        '">自动下一集：' +
        (autoNext ? '开' : '关') +
        '</button>',
    );
    dialog.classList.add('dialogTheater');
    playerNavigator = createEpisodeNavigator($('#playerEpisodes'), {
      seasons,
      seasonGuid: p.info.parent_guid,
      selectedGuid: p.info.guid,
      current: true,
      focus: true,
      onPlay: (ep) => {
        closePanel();
        play(ep.guid);
      },
    });
    dialog.querySelector('.panel').classList.add('episodePanel');
    $('#autoNext').onclick = () => {
      autoNext = !autoNext;
      localStorage.setItem('fntv.autoNext', autoNext);
      $('#autoNext').classList.toggle('selected', autoNext);
      $('#autoNext').textContent = '自动下一集：' + (autoNext ? '开' : '关');
    };
    await playerNavigator.ready;
    panelActivity();
  } catch (e) {
    fail(e);
  }
}
function isHdrVideo(v) {
  return /HDR|Dolby|HLG|DV/i.test(v?.color_range_type || '');
}
function rememberPlayback(p) {
  const record = {
    guid: p.info.guid,
    parent_guid: p.info.parent_guid,
    ts: Math.floor(video.currentTime),
    item: p.info.item,
  };
  try {
    localStorage.setItem(historyKey(p.info.guid), JSON.stringify(record));
    if (p.info.parent_guid)
      localStorage.setItem(historyKey(p.info.parent_guid), JSON.stringify(record));
    if (
      state.detail?.type === 'TV' &&
      state.detailNavigator?.episodes.some((e) => e.guid === p.info.guid)
    )
      localStorage.setItem(historyKey(state.detail.guid), JSON.stringify(record));
  } catch (e) {}
}
let episodeNavigationBusy = false;
async function adjacentEpisode(delta) {
  const p = state.play;
  if (!p) return null;
  const list = await episodeList(),
    i = list.findIndex((x) => x.guid === p.info.guid);
  if (i < 0) return null;
  if (list[i + delta]) return list[i + delta];
  const seasons = await playerSeasons(p),
    si = seasons.findIndex((x) => x.guid === p.info.parent_guid);
  if (si < 0) return null;
  for (let j = si + delta; j >= 0 && j < seasons.length; j += delta) {
    const eps = await seasonEpisodes(seasons[j].guid);
    if (eps.length) return delta > 0 ? eps[0] : eps[eps.length - 1];
  }
  return null;
}
async function changeEpisode(delta) {
  if (episodeNavigationBusy) return;
  episodeNavigationBusy = true;
  try {
    const p = state.play,
      target = await adjacentEpisode(delta);
    if (state.play !== p) return;
    if (target) {
      await play(target.guid, 0);
      hud();
    } else notify(delta > 0 ? '已经是最后一集' : '已经是第一集');
  } catch (e) {
    fail(e);
  } finally {
    episodeNavigationBusy = false;
  }
}
async function updateEpisodeControls() {
  const p = state.play;
  $('#previousEpisode').disabled = true;
  $('#nextEpisode').disabled = true;
  $('#episodes').disabled = p?.info.type !== 'Episode';
  if (p?.info.type !== 'Episode') return;
  try {
    const [prev, next] = await Promise.all([adjacentEpisode(-1), adjacentEpisode(1)]);
    if (state.play !== p) return;
    $('#previousEpisode').disabled = !prev;
    $('#nextEpisode').disabled = !next;
  } catch (e) {
    log('episodeControls', e.message);
  }
}
function modePanel() {
  panel(
    '解码方式',
    '<div class="panelSection"><button class="choice" role="radio" aria-checked="true">✓ 硬件解码</button><button class="choice" disabled>软件解码 · 正在核验电视支持</button><p class="help">播放由电视处理，无需安装额外服务。</p></div>',
  );
}
function seekPanel() {
  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  panel(
    '跳转时间',
    '<div class="panelSection"><p class="panelHint muted">当前 ' +
      esc(clock(video.currentTime)) +
      ' / 总时长 ' +
      esc(clock(duration)) +
      '</p><form id="seekForm" class="row"><label><span>分</span> <input id="seekMinutes" type="number" min="0" max="' +
      Math.floor(duration / 60) +
      '" value="' +
      Math.floor(video.currentTime / 60) +
      '"></label><label><span>秒</span> <input id="seekSeconds" type="number" min="0" max="59" value="' +
      Math.floor(video.currentTime % 60) +
      '"></label><button class="primary" type="submit">跳转</button></form></div><div class="panelSection"><p class="panelSectionTitle muted">快捷步进</p><div class="row"><button type="button" data-quick-seek="-300">−5 分钟</button><button type="button" data-quick-seek="-60">−1 分钟</button><button type="button" data-quick-seek="60">＋1 分钟</button><button type="button" data-quick-seek="300">＋5 分钟</button></div></div>',
  );
  $('#seekForm').onsubmit = (e) => {
    e.preventDefault();
    let t = Number($('#seekMinutes').value) * 60 + Number($('#seekSeconds').value);
    video.currentTime = Math.min(duration || Infinity, Math.max(0, t));
    closePanel();
  };
  dialog.querySelectorAll('[data-quick-seek]').forEach(
    (b) =>
      (b.onclick = () => {
        const delta = Number(b.dataset.quickSeek);
        video.currentTime = Math.min(duration || Infinity, Math.max(0, video.currentTime + delta));
        closePanel();
      }),
  );
}
function controlIcon(name) {
  const paths = {
    previous:
      '<path d="M5 5h2.5v14H5V5zm4.2 7l9.8-6.6c.6-.4 1.5 0 1.5.8v11.6c0 .8-.9 1.2-1.5.8L9.2 12z"/>',
    next: '<path d="M16.5 5H19v14h-2.5V5zM4 6.2c0-.8.9-1.2 1.5-.8L15.3 12l-9.8 6.6c-.6.4-1.5 0-1.5-.8V6.2z"/>',
    play: '<path d="M7.5 4.8c0-.8.9-1.3 1.6-.9l11.4 7.2c.6.4.6 1.4 0 1.8L9.1 20.1c-.7.4-1.6-.1-1.6-.9V4.8z"/>',
    pause:
      '<path d="M6.5 5h3.8c.4 0 .7.3.7.7v12.6c0 .4-.3.7-.7.7H6.5c-.4 0-.7-.3-.7-.7V5.7c0-.4.3-.7.7-.7zm7.2 0h3.8c.4 0 .7.3.7.7v12.6c0 .4-.3.7-.7.7h-3.8c-.4 0-.7-.3-.7-.7V5.7c0-.4.3-.7.7-.7z"/>',
    speed:
      '<path d="M12 4.5C6.8 4.5 2.5 8.8 2.5 14c0 1.8.5 3.5 1.4 5h2.7c-.9-1.4-1.6-3.1-1.6-5 0-3.9 3.1-7 7-7s7 3.1 7 7c0 1.9-.7 3.6-1.6 5h2.7c.9-1.5 1.4-3.2 1.4-5 0-5.2-4.3-9.5-9.5-9.5zm5.2 5.3l-5.7 3.7a2 2 0 1 0 1.5 1.8l4.2-5.5z"/>',
    episodes:
      '<path d="M4.5 4h5.8c.7 0 1.2.5 1.2 1.2v5.8c0 .7-.5 1.2-1.2 1.2H4.5c-.7 0-1.2-.5-1.2-1.2V5.2c0-.7.5-1.2 1.2-1.2zm9.2 0h5.8c.7 0 1.2.5 1.2 1.2v5.8c0 .7-.5 1.2-1.2 1.2h-5.8c-.7 0-1.2-.5-1.2-1.2V5.2c0-.7.5-1.2 1.2-1.2zM4.5 12.8h5.8c.7 0 1.2.5 1.2 1.2v5.8c0 .7-.5 1.2-1.2 1.2H4.5c-.7 0-1.2-.5-1.2-1.2V14c0-.7.5-1.2 1.2-1.2zm9.2 0h5.8c.7 0 1.2.5 1.2 1.2v5.8c0 .7-.5 1.2-1.2 1.2h-5.8c-.7 0-1.2-.5-1.2-1.2V14c0-.7.5-1.2 1.2-1.2z"/>',
    audio:
      '<path d="M3 9.5v5h4l5 4.5V5L7 9.5H3zm13.5 2.5c0-1.8-1-3.3-2.5-4v8c1.5-.7 2.5-2.2 2.5-4zm-2.5-8.8v2.1c2.9.9 5 3.6 5 6.7s-2.1 5.8-5 6.7v2.1c4-.9 7-4.5 7-8.8s-3-7.9-7-8.8z"/>',
    subtitle:
      '<path fill-rule="evenodd" d="M4 5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2H4zm2 8.5h4v2H6v-2zm6 0h6v2h-6v-2zm-6-4h8v2H6v-2zm10 0h2v2h-2v-2z"/>',
    mode: '<path fill-rule="evenodd" d="M9 2h2v3h2V2h2v3h1a3 3 0 0 1 3 3v1h3v2h-3v2h3v2h-3v1a3 3 0 0 1-3 3h-1v3h-2v-3h-2v3H9v-3H8a3 3 0 0 1-3-3v-1H2v-2h3v-2H2V9h3V8a3 3 0 0 1 3-3h1V2zm-1 6v8h8V8H8zm2 2h4v4h-4v-4z"/>',
    seek: '<path fill-rule="evenodd" d="M12 3a9 9 0 1 0 8.5 11.9 1 1 0 1 0-1.9-.6A7 7 0 1 1 12 5c2.2 0 4.2 1 5.5 2.6L15 10h6V4l-2.1 2.1A9 9 0 0 0 12 3zm-.8 4.5a1 1 0 0 1 1 1v3.7l2.8 1.6a1 1 0 1 1-1 1.7l-3.3-1.9a1 1 0 0 1-.5-.9V8.5a1 1 0 0 1 1-1z"/>',
    stop: '<path d="M5 3h9a2 2 0 0 1 2 2v3h-2V5H5v14h9v-3h2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm11.6 5.4l4.4 3.6-4.4 3.6V13H9v-2h7.6V8.4z"/>',
  };
  return (
    '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
    (paths[name] || '') +
    '</svg>'
  );
}
$('#controls').innerHTML = [
  ['previousEpisode', 'previous', '上一集', ''],
  ['pause', 'pause', '暂停', ' isPrimaryControl'],
  ['nextEpisode', 'next', '下一集', ''],
  ['speed', 'speed', '倍速', ''],
  ['episodes', 'episodes', '选集', ''],
  ['audio', 'audio', '音轨', ''],
  ['subtitle', 'subtitle', '字幕', ''],
  ['mode', 'mode', '解码', ''],
  ['seek', 'seek', '跳转', ''],
  ['stop', 'stop', '退出播放', ' isDangerControl'],
]
  .map(
    ([id, icon, label, extra]) =>
      '<button id="' +
      id +
      '" class="iconControl' +
      extra +
      '" aria-label="' +
      label +
      '" title="' +
      label +
      '">' +
      controlIcon(icon) +
      '</button>',
  )
  .join('');
function updatePauseIcon() {
  const label = video.paused ? '播放' : '暂停';
  $('#pause').innerHTML = controlIcon(video.paused ? 'play' : 'pause');
  $('#pause').setAttribute('aria-label', label);
  $('#pause').title = label;
}
video.addEventListener('play', updatePauseIcon);
video.addEventListener('pause', updatePauseIcon);
$('#previousEpisode').onclick = () => changeEpisode(-1);
$('#nextEpisode').onclick = () => changeEpisode(1);
$('#pause').onclick = () => {
  video.paused ? video.play().catch(fail) : video.pause();
  hud();
};
$('#speed').onclick = speedPanel;
$('#episodes').onclick = episodesPanel;
$('#audio').onclick = audioPanel;
$('#subtitle').onclick = subtitlePanel;
$('#mode').onclick = modePanel;
$('#seek').onclick = seekPanel;
$('#stop').onclick = stop;
video.addEventListener('loadedmetadata', () => {
  if (state.play) {
    state.play.loaded = true;
    clearTimeout(loadTimer);
  }
  video.playbackRate = playbackRate;
});
video.addEventListener('error', () => {
  if (state.play) state.play.failed = true;
});
video.addEventListener('timeupdate', () => {
  renderSubtitles();
  renderPlayerTime(state.seekPreview?.target ?? video.currentTime, video.duration);
  if (!$('#hud').classList.contains('hide')) updatePlayerClock();
});
video.addEventListener('playing', () => {
  if (state.play && playbackRate !== 1) {
    if (typeof requestNativeRate === 'function') requestNativeRate(playbackRate).catch(fail);
    else applyPlaybackRate(playbackRate).catch(fail);
  }
});
video.addEventListener('ended', () => {
  if (autoNext) changeEpisode(1);
});
function moveFocus(root, k) {
  let active = document.activeElement;
  if (root.id === 'hud' && (k === 37 || k === 39)) {
    const controls = $('#controls');
    if (controls && active?.parentElement === controls) {
      const next = nextSiblingFocusable(active, k === 39 ? 1 : -1);
      if (next) focusNoScroll(next);
      return;
    }
  }
  if (root === dialog && !dialog.classList.contains('dialogTheater') && (k === 38 || k === 40)) {
    const items = [
      ...dialog.querySelectorAll(
        'button:not(:disabled),input:not(:disabled),select:not(:disabled)',
      ),
    ];
    const idx = items.indexOf(active);
    if (idx >= 0) {
      const target = items[idx + (k === 40 ? 1 : -1)];
      if (target) {
        focusNoScroll(target);
        if (items.length > 8) scrollPanelTarget(target);
      }
      return;
    }
  }
  if (
    root === dialog &&
    dialog.classList.contains('dialogTheater') &&
    active?.parentElement?.classList.contains('episodes')
  ) {
    const grid = active.parentElement;
    const target = typeof gridFastTarget === 'function' ? gridFastTarget(grid, active, k) : null;
    if (target) {
      focusNoScroll(target);
      scrollPanelTarget(target);
      return;
    }
  }
  if (!active || !root.contains(active)) {
    const first = root.querySelector(
      'button:not(:disabled),input:not(:disabled),select:not(:disabled)',
    );
    if (first) {
      focusNoScroll(first);
      scrollPanelTarget(first);
    }
    return;
  }
  let r = active.getBoundingClientRect(),
    cx = r.x + r.width / 2,
    cy = r.y + r.height / 2,
    best = null,
    bestRect = null,
    score = Infinity,
    horizontal = k === 37 || k === 39;
  const list = root.querySelectorAll(
    'button:not(:disabled),input:not(:disabled),select:not(:disabled)',
  );
  for (let i = 0; i < list.length; i++) {
    const el = list[i];
    if (el === active) continue;
    const b = el.getBoundingClientRect();
    if (b.width <= 0 && el.offsetWidth <= 0) continue;
    const dx = b.x + b.width / 2 - cx,
      dy = b.y + b.height / 2 - cy;
    if (
      (k === 37 && dx >= -5) ||
      (k === 39 && dx <= 5) ||
      (k === 38 && dy >= -5) ||
      (k === 40 && dy <= 5)
    )
      continue;
    const overlap = horizontal
        ? Math.min(r.bottom, b.bottom) > Math.max(r.top, b.top)
        : Math.min(r.right, b.right) > Math.max(r.left, b.left),
      s =
        (horizontal ? Math.abs(dx) : Math.abs(dy)) +
        (horizontal ? Math.abs(dy) : Math.abs(dx)) * (overlap ? 1.5 : 3.2) +
        (overlap ? 0 : 120);
    if (s < score) {
      score = s;
      best = el;
      bestRect = b;
    }
  }
  if (best) {
    focusNoScroll(best);
    scrollPanelTarget(best, bestRect);
  }
}
window.addEventListener(
  'keydown',
  (e) => {
    if ($('#player').hidden && dialog.hidden) return;
    const k = e.keyCode,
      handled = [13, 27, 32, 37, 38, 39, 40, 19, 412, 413, 415, 417, 461].includes(k);
    if (!handled) return;
    e.stopImmediatePropagation();
    if (state.seekPreview && [13, 32, 415].includes(k)) {
      e.preventDefault();
      commitSeekPreview();
      return;
    }
    if (!dialog.hidden) {
      panelActivity();
      if (k === 27 || k === 461) {
        e.preventDefault();
        closePanel();
        return;
      }
      if ([37, 38, 39, 40].includes(k)) {
        if (document.activeElement.tagName === 'INPUT' && [37, 39].includes(k)) return;
        e.preventDefault();
        moveFocus(dialog, k);
      } else if (k === 13 && !['INPUT', 'SELECT'].includes(document.activeElement.tagName)) {
        e.preventDefault();
        document.activeElement.click();
      }
      return;
    }
    e.preventDefault();
    const hidden = $('#hud').classList.contains('hide');
    if (k === 27 || k === 461) {
      if (!hidden) {
        hideControls();
        return;
      }
      panel(
        '退出播放？',
        '<p class="help">将自动保存当前播放进度并返回上一页。</p><div class="panelActions row"><button id="confirmStop" class="primary">退出播放</button><button id="continuePlay">继续观看</button></div>',
        false,
      );
      $('#confirmStop').onclick = stop;
      $('#continuePlay').onclick = closePanel;
      return;
    }
    if ([412, 417].includes(k) || (hidden && [37, 39].includes(k))) {
      seekBy([39, 417].includes(k) ? 15 : -15);
      return;
    }
    if (k === 413) {
      stop();
      return;
    }
    if (k === 415) {
      video.play().catch(fail);
      hud();
      return;
    }
    if (k === 19) {
      video.pause();
      hud();
      return;
    }
    if (k === 13 || k === 32) {
      if (hidden) {
        hud();
        $('#pause').focus();
      } else {
        document.activeElement.click();
        if (dialog.hidden) hud();
      }
      return;
    }
    hud();
    if (hidden) {
      $('#pause').focus();
      return;
    }
    if ([37, 38, 39, 40].includes(k)) moveFocus($('#hud'), k);
  },
  true,
);
dialog.addEventListener(
  'scroll',
  () => {
    clearTimeout(state.dialogImageTimer);
    state.dialogImageTimer = setTimeout(() => hydrateImages(dialog), 120);
  },
  true,
);
dialog.addEventListener('focusin', () => {
  panelActivity();
  clearTimeout(state.dialogImageTimer);
  state.dialogImageTimer = setTimeout(() => hydrateImages(dialog), 120);
});
dialog.addEventListener('click', panelActivity);
dialog.addEventListener('input', () => clearTimeout(panelTimer));
video.addEventListener('click', () => {
  hud();
  $('#pause').focus();
});
$('#controls').addEventListener('click', () => {
  if (dialog.hidden) hud();
});
Object.assign(window.fntv, {
  play,
  stop,
  loadPlayback,
  parseSubtitles,
  loadSubtitle,
  speedPanel,
  subtitlePanel,
  audioPanel,
  episodesPanel,
  modePanel,
  applyPlaybackRate,
});
window.addEventListener(
  'keyup',
  (event) => {
    if (state.seekPreview && [37, 39, 412, 417].includes(event.keyCode)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      commitSeekPreview();
    }
  },
  true,
);
