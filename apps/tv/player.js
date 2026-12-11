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
function hideControls() {
  clearTimeout(state.hudTimer);
  $('#hud').classList.add('hide');
}
hud = function () {
  if ($('#player').hidden) return;
  $('#hud').classList.remove('hide');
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
  const distance = preview.target - preview.initial;
  seekOverlay.textContent =
    (distance < 0 ? '◀ −' : '＋ ▶ ') +
    Math.abs(Math.round(distance)) +
    ' 秒   ' +
    clock(preview.target) +
    ' / ' +
    clock(duration);
  $('#time').textContent = clock(preview.target) + ' / ' + clock(duration);
  $('#progress').style.width = (preview.target / duration) * 100 + '%';
  seekOverlay.hidden = false;
  clearTimeout(seekTimer);
  seekTimer = setTimeout(commitSeekPreview, 650);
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
function closePanel() {
  clearTimeout(panelTimer);
  playerNavigator?.dispose();
  playerNavigator = null;
  dialog.hidden = true;
  dialog.innerHTML = '';
  if (!$('#player').hidden) {
    hud();
    (panelOpener?.isConnected && !panelOpener.disabled ? panelOpener : $('#pause')).focus();
  }
  panelOpener = null;
}
function focusPanelSelection() {
  const el =
    dialog.querySelector(
      '[aria-checked="true"]:not(:disabled),[aria-current="true"]:not(:disabled)',
    ) || dialog.querySelector('button:not(:disabled),input,select');
  el?.focus();
  el?.scrollIntoView({ block: 'nearest' });
  hydrateImages();
}
function panel(title, html, footer = true) {
  if (dialog.hidden) panelOpener = document.activeElement;
  hideControls();
  dialog.innerHTML =
    '<div class="panel"><h2>' +
    esc(title) +
    '</h2>' +
    html +
    (footer ? '<div class="row"><button id="closePanel">返回</button></div>' : '') +
    '</div>';
  dialog.hidden = false;
  if ($('#closePanel')) $('#closePanel').onclick = closePanel;
  focusPanelSelection();
  panelActivity();
}
function serviceCall(method, parameters = {}, subscribe = false) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let call = webOS.service.request('luna://com.local.fntv.service', {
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
  $('#playingInfo').textContent = [
    v.width + ' × ' + v.height,
    v.codec_name.toUpperCase(),
    v.color_range_type || 'SDR',
    needsRemux ? '电视解码' : '硬件解码',
    playbackRate + '×',
  ].join(' · ');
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
    $('#playingTitle').textContent = [info.item.tv_title, info.item.title]
      .filter(Boolean)
      .join(' · ');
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
function renderSubtitles() {
  let t = video.currentTime - subtitleOffset;
  $('#subtitles').textContent = subtitleCues
    .filter((x) => x.start <= t && t < x.end)
    .map((x) => x.text)
    .join('\n');
  $('#subtitles').style.fontSize = subtitleSize + 'px';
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
    '<button class="choice" data-sub="_no_display_" role="radio" aria-checked="' +
      (p.subtitleGuid === '_no_display_') +
      '">关闭字幕</button>' +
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
      '<div class="row"><button id="subSmall">字幕缩小</button><button id="subLarge">字幕放大</button></div><div class="row"><button id="subEarlier">提前 0.5 秒</button><button id="subLater">延后 0.5 秒</button><span id="subOffset">偏移 ' +
      subtitleOffset +
      ' 秒</span></div>',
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
    renderSubtitles();
  };
  $('#subLarge').onclick = () => {
    subtitleSize = Math.min(80, subtitleSize + 4);
    localStorage.setItem('fntv.subtitleSize', subtitleSize);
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
      '<div id="playerEpisodes"></div><div class="row"><button id="autoNext">自动下一集：' +
        (autoNext ? '开' : '关') +
        '</button></div>',
    );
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
    '<button class="choice" role="radio" aria-checked="true">硬件解码</button><button class="choice" disabled>软件解码 · 正在核验电视支持</button><p class="help">播放由电视处理，无需安装额外服务。</p>',
  );
}
function seekPanel() {
  panel(
    '跳转时间',
    '<p>总时长 ' +
      clock(video.duration) +
      '</p><form id="seekForm"><input id="seekMinutes" type="number" min="0" max="' +
      Math.floor(video.duration / 60) +
      '" value="' +
      Math.floor(video.currentTime / 60) +
      '"><span> 分 </span><input id="seekSeconds" type="number" min="0" max="59" value="' +
      Math.floor(video.currentTime % 60) +
      '"><span> 秒 </span><button>跳转</button></form>',
  );
  $('#seekForm').onsubmit = (e) => {
    e.preventDefault();
    let t = Number($('#seekMinutes').value) * 60 + Number($('#seekSeconds').value);
    video.currentTime = Math.min(video.duration, Math.max(0, t));
    closePanel();
  };
}
function controlIcon(name) {
  const paths = {
    previous: '<path d="M6 5h3v22H6zM26 5v22L10 16z"/>',
    next: '<path d="M23 5h3v22h-3zM6 5l16 11L6 27z"/>',
    play: '<path d="M8 4l20 12L8 28z"/>',
    pause: '<path d="M7 5h6v22H7zM19 5h6v22h-6z"/>',
  };
  return '<svg viewBox="0 0 32 32" aria-hidden="true">' + paths[name] + '</svg>';
}
$('#controls').innerHTML =
  '<button id="previousEpisode" class="iconControl" aria-label="上一集" title="上一集">' +
  controlIcon('previous') +
  '</button><button id="pause" class="iconControl" aria-label="暂停" title="暂停">' +
  controlIcon('pause') +
  '</button><button id="nextEpisode" class="iconControl" aria-label="下一集" title="下一集">' +
  controlIcon('next') +
  '</button><button id="speed">倍速</button><button id="episodes">选集</button><button id="audio">音轨</button><button id="subtitle">字幕</button><button id="mode">解码</button><button id="seek">跳转</button><button id="stop">退出播放</button>';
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
video.addEventListener('timeupdate', renderSubtitles);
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
  let active = document.activeElement,
    r = active.getBoundingClientRect(),
    cx = r.x + r.width / 2,
    cy = r.y + r.height / 2,
    best = null,
    score = Infinity;
  root.querySelectorAll('button:not(:disabled),input,select').forEach((el) => {
    if (el === active || !el.offsetWidth) return;
    let b = el.getBoundingClientRect(),
      dx = b.x + b.width / 2 - cx,
      dy = b.y + b.height / 2 - cy;
    if (
      (k === 37 && dx >= -5) ||
      (k === 39 && dx <= 5) ||
      (k === 38 && dy >= -5) ||
      (k === 40 && dy <= 5)
    )
      return;
    let horizontal = k === 37 || k === 39,
      s =
        (horizontal ? Math.abs(dx) : Math.abs(dy)) + (horizontal ? Math.abs(dy) : Math.abs(dx)) * 3;
    if (s < score) {
      score = s;
      best = el;
    }
  });
  if (best) {
    best.focus();
    best.scrollIntoView({ block: 'nearest' });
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
        if (['INPUT', 'SELECT'].includes(document.activeElement.tagName)) return;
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
        '<button id="confirmStop">退出播放</button><button id="continuePlay">继续观看</button>',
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
    state.dialogImageTimer = setTimeout(hydrateImages, 100);
  },
  true,
);
dialog.addEventListener('focusin', () => {
  panelActivity();
  hydrateImages();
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
