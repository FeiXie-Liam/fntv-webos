'use strict';

// Preferences describe the viewer's choices; source HDR metadata is never an output claim.
function viewingKey(name) {
  return (
    'fntv.viewer.' + state.base + '.' + (localStorage.getItem('fntv.account') || '') + '.' + name
  );
}
function readViewing(name, fallback) {
  try {
    return JSON.parse(localStorage.getItem(viewingKey(name)) || 'null') ?? fallback;
  } catch (e) {
    return fallback;
  }
}
function storeViewing(name, value) {
  try {
    localStorage.setItem(viewingKey(name), JSON.stringify(value));
  } catch (e) {
    notify('电视存储空间不足，本次设置仅在当前会话生效');
  }
}
function savedConnections() {
  try {
    const profiles = JSON.parse(localStorage.getItem('fntv.connections') || '[]');
    return Array.isArray(profiles)
      ? profiles
          .filter((p) => {
            try {
              return (
                ['http:', 'https:'].includes(new URL(p.base).protocol) &&
                typeof p.username === 'string' &&
                typeof p.token === 'string'
              );
            } catch (e) {
              return false;
            }
          })
          .slice(0, 8)
      : [];
  } catch (e) {
    return [];
  }
}
function forgetConnection() {
  detailStreams = null;
  const username = localStorage.getItem('fntv.account') || '';
  localStorage.setItem(
    'fntv.connections',
    JSON.stringify(
      savedConnections().filter((p) => p.base !== state.base || p.username !== username),
    ),
  );
  serviceCall('clear').catch(() => {});
  relaySubscription?.cancel();
  relaySubscription = null;
  relayConfig = null;
}
function connectionChanged(username) {
  detailStreams = null;
  const current = { base: state.base, token: state.token, username };
  try {
    localStorage.setItem(
      'fntv.connections',
      JSON.stringify(
        [
          current,
          ...savedConnections().filter((p) => p.base !== current.base || p.username !== username),
        ].slice(0, 8),
      ),
    );
  } catch (e) {
    notify('电视存储空间不足，无法保存账号快捷入口');
  }
  state.generation++;
  state.stack = [];
  state.query = '';
  state.detail = null;
  state.resumeGuid = '';
  episodeCache.clear();
  if (typeof mediaItemCache !== 'undefined') mediaItemCache.clear();
  if (typeof resetPendingImages === 'function') resetPendingImages();
  for (const cache of [
    typeof thumbnailCache !== 'undefined' ? thumbnailCache : null,
    typeof backdropCache !== 'undefined' ? backdropCache : null,
  ]) {
    cache?.forEach((entry) => {
      const url = typeof entry === 'string' ? entry : entry.url;
      if (url) URL.revokeObjectURL(url);
    });
    cache?.clear();
  }
  viewingPrefs = { ...viewingDefaults, ...readViewing('preferences', {}) };
  applyViewingStyle();
}
const loginBeforeViewing = login;
login = function () {
  loginBeforeViewing();
  const profiles = savedConnections();
  if (!profiles.length) return;
  const host = document.createElement('section');
  host.innerHTML =
    '<h2>已保存账号</h2><p class="help">仅保存登录令牌，不保存密码。退出登录会移除当前快捷入口。</p>' +
    profiles
      .map(
        (p, i) =>
          '<div class="row"><button data-connection="' +
          i +
          '">' +
          esc(p.username + ' · ' + p.base) +
          '</button><button data-forget-connection="' +
          i +
          '" aria-label="移除 ' +
          esc(p.username) +
          '">移除</button></div>',
      )
      .join('');
  $('#main .login').appendChild(host);
  host.querySelectorAll('[data-connection]').forEach((button) => {
    button.onclick = async () => {
      const p = profiles[Number(button.dataset.connection)];
      state.base = p.base;
      state.token = p.token;
      localStorage.setItem('fntv.server', p.base);
      localStorage.setItem('fntv.token', p.token);
      localStorage.setItem('fntv.account', p.username);
      connectionChanged(p.username);
      await route('home');
    };
  });
  host.querySelectorAll('[data-forget-connection]').forEach((button) => {
    button.onclick = () => {
      const removed = profiles[Number(button.dataset.forgetConnection)];
      localStorage.setItem(
        'fntv.connections',
        JSON.stringify(profiles.filter((p) => p !== removed)),
      );
      login();
    };
  });
};
const viewingDefaults = {
  assStyle: 'original',
  audioLanguage: 'auto',
  subtitleLanguage: 'auto',
  subtitleColor: '#ffffff',
  subtitleBottom: 11,
  subtitleBackground: false,
  fit: 'contain',
  seekStep: 15,
  keyframes: 'auto',
};
let viewingPrefs = { ...viewingDefaults, ...readViewing('preferences', {}) };
function languageMatches(track, language) {
  const aliases = {
    zh: /^(zh|zho|chi|cmn|yue)([-_]|$)/i,
    en: /^(en|eng)([-_]|$)/i,
    ja: /^(ja|jpn)([-_]|$)/i,
  };
  return !!aliases[language]?.test(track.language || '');
}
function chooseSubtitle(p) {
  const tracks = (p.streams.subtitle_streams || []).filter(
    (s) =>
      (typeof supportsSubtitleTrack === 'function' ? supportsSubtitleTrack(s) : !s.is_bitmap) &&
      subtitleBelongsToMedia(s, p),
  );
  const saved = localStorage.getItem(subtitleStorageKey(p));
  if (saved === '_no_display_' || tracks.some((s) => s.guid === saved)) return saved;
  if (viewingPrefs.subtitleLanguage === 'off') return '_no_display_';
  const language = viewingPrefs.subtitleLanguage === 'auto' ? 'zh' : viewingPrefs.subtitleLanguage;
  const matches = tracks.filter((s) => subtitleMatchesMedia(s, p) && languageMatches(s, language));
  return (
    matches.find((s) => s.is_external)?.guid ||
    matches[0]?.guid ||
    (tracks.some((s) => s.guid === p.subtitleGuid) ? p.subtitleGuid : '_no_display_')
  );
}
function decodeSubtitle(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (e) {
    return new TextDecoder('gb18030').decode(bytes);
  }
}
function skipKey(p) {
  return (
    'skip.' +
    (p.info.item?.tv_guid || p.info.parent_guid || p.info.item?.parent_guid || p.info.guid)
  );
}
function prepareViewing(p) {
  clearTimeout(sleepTimer);
  sleepDeadline = 0;
  const tracks = p.streams.audio_streams.filter((a) => a.media_guid === p.v.media_guid);
  const saved = readViewing('audio.' + p.v.media_guid, '');
  const preferred =
    tracks.find((a) => a.guid === saved) ||
    tracks.find((a) => languageMatches(a, viewingPrefs.audioLanguage));
  if (preferred) p.audioGuid = preferred.guid;
  p.skip = readViewing(skipKey(p), { intro: 0, outro: 0, enabled: false });
  p.introHandled = false;
  p.outroHandled = false;
  p.metrics = {
    at: p.requestedAt ?? performance.now(),
    firstFrameMs: null,
    playingEventMs: null,
    waits: 0,
    waitingMs: 0,
    waitingAt: null,
  };
  subtitleOffset = Number(readViewing('offset.' + p.info.guid, 0)) || 0;
  p.audioDelay = Math.min(
    0.5,
    Math.max(-0.5, Number(readViewing('audioDelay.' + p.v.media_guid, 0)) || 0),
  );
  applyViewingStyle();
}
function applyViewingStyle() {
  const el = $('#subtitles');
  el.style.color = ['#ffffff', '#ffe68a', '#a9e9ff'].includes(viewingPrefs.subtitleColor)
    ? viewingPrefs.subtitleColor
    : '#ffffff';
  el.style.bottom = Math.min(30, Math.max(2, Number(viewingPrefs.subtitleBottom) || 11)) + '%';
  el.classList.toggle('subtitleBackground', !!viewingPrefs.subtitleBackground);
  const fit = ['contain', 'cover', 'fill'].includes(viewingPrefs.fit)
    ? viewingPrefs.fit
    : 'contain';
  $('#video').style.objectFit = fit;
  const canvas = $('#softwareCanvas');
  if (canvas) canvas.style.objectFit = fit;
}
function setViewing(name, value) {
  viewingPrefs[name] = value;
  storeViewing('preferences', viewingPrefs);
  applyViewingStyle();
}
function viewingSelect(name, title, options) {
  return (
    '<label class="viewingField"><span>' +
    esc(title) +
    '</span><select data-viewing="' +
    name +
    '">' +
    options
      .map(
        ([value, label]) =>
          '<option value="' +
          esc(value) +
          '"' +
          (String(viewingPrefs[name]) === String(value) ? ' selected' : '') +
          '>' +
          esc(label) +
          '</option>',
      )
      .join('') +
    '</select></label>'
  );
}
function viewingOptions() {
  const languages = [
    ['auto', '跟随影片'],
    ['zh', '中文'],
    ['en', '英语'],
    ['ja', '日语'],
  ];
  return (
    viewingSelect('audioLanguage', '首选音轨（下次起播生效）', languages) +
    viewingSelect('subtitleLanguage', '首选字幕（下次起播生效）', [
      ['auto', '优先中文字幕'],
      ...languages.slice(1),
      ['off', '默认关闭'],
    ]) +
    viewingSelect('fit', '画面适配', [
      ['contain', '完整画面'],
      ['cover', '铺满屏幕（裁切）'],
      ['fill', '拉伸至屏幕'],
    ]) +
    viewingSelect('keyframes', '快进画面预览', [
      ['auto', '按电视能力显示关键帧'],
      ['off', '仅显示时间'],
    ]) +
    viewingSelect('seekStep', '遥控器快进 / 快退步长', [
      [10, '10 秒'],
      [15, '15 秒'],
      [30, '30 秒'],
      [60, '60 秒'],
    ])
  );
}
function wireViewingOptions(root) {
  root.querySelectorAll('[data-viewing]').forEach((el) => {
    el.onchange = () => {
      setViewing(
        el.dataset.viewing,
        ['seekStep', 'subtitleBottom'].includes(el.dataset.viewing) ? Number(el.value) : el.value,
      );
      if (el.dataset.viewing === 'assStyle' && state.play)
        loadSubtitle(state.play.subtitleGuid).catch(fail);
    };
  });
}
const subtitlePanelBeforeViewing = subtitlePanel;
subtitlePanel = function () {
  subtitlePanelBeforeViewing();
  const host = dialog.querySelector('.panelBody');
  host.insertAdjacentHTML(
    'beforeend',
    '<div class="panelSection"><p class="panelSectionTitle">字幕外观</p>' +
      viewingSelect('assStyle', 'ASS / SSA 排版', [
        ['original', '保留原片样式与特效'],
        ['text', '文本兼容模式'],
      ]) +
      '<p class="help">原样 ASS 与 PGS 保留作者排版，下面的文字外观设置仅用于普通文本或兼容模式。</p>' +
      viewingSelect('subtitleColor', '文字颜色', [
        ['#ffffff', '白色'],
        ['#ffe68a', '柔和黄色'],
        ['#a9e9ff', '浅蓝色'],
      ]) +
      viewingSelect('subtitleBottom', '距离屏幕底部', [
        [5, '5%'],
        [11, '11%'],
        [18, '18%'],
        [25, '25%'],
      ]) +
      '<button id="subtitleBackground">半透明底色：' +
      (viewingPrefs.subtitleBackground ? '开' : '关') +
      '</button><button id="subtitleReset">重置时间偏移</button></div>',
  );
  wireViewingOptions(host);
  $('#subtitleBackground').onclick = () => {
    setViewing('subtitleBackground', !viewingPrefs.subtitleBackground);
    $('#subtitleBackground').textContent =
      '半透明底色：' + (viewingPrefs.subtitleBackground ? '开' : '关');
  };
  for (const id of ['subEarlier', 'subLater']) {
    const previous = $('#' + id).onclick;
    $('#' + id).onclick = () => {
      previous();
      storeViewing('offset.' + state.play.info.guid, subtitleOffset);
    };
  }
  $('#subtitleReset').onclick = () => {
    subtitleOffset = 0;
    storeViewing('offset.' + state.play.info.guid, 0);
    $('#subOffset').textContent = '偏移 0 秒';
    renderSubtitles();
  };
};
$('#subtitle').onclick = () => subtitlePanel();
const saveBeforeViewing = saveProgress;
saveProgress = async function () {
  const p = state.play;
  if (p?.v?.media_guid && p.audioGuid) storeViewing('audio.' + p.v.media_guid, p.audioGuid);
  return saveBeforeViewing();
};
function viewingPanel() {
  const p = state.play;
  if (!p) return;
  panel(
    '观影设置',
    '<div class="panelSection"><p class="panelSectionTitle">画面与控制</p>' +
      viewingOptions() +
      '</div><div class="panelSection"><p class="panelSectionTitle">快捷工具</p><div class="panelActionGrid" id="viewingActions">' +
      '<button id="skipSettings">片头 / 片尾</button><button id="sleepSettings">睡眠定时</button>' +
      '<button id="playbackDiagnostics">播放诊断</button></div></div>',
  );
  wireViewingOptions(dialog);
  $('#skipSettings').onclick = skipPanel;
  $('#playbackDiagnostics').onclick = diagnosticsPanel;
  $('#sleepSettings').onclick = sleepPanel;
  if (p.localAudio && typeof nativeAudioBridge !== 'undefined' && nativeAudioBridge) {
    const section = document.createElement('div');
    section.className = 'panelSection';
    section.innerHTML =
      '<p class="panelSectionTitle">音画同步微调</p><p class="help">本地 PCM 同步微调；正值让声音延后，负值让声音提前。</p>' +
      '<div class="row"><button data-audio-delay="-0.05">提前 50 ms</button><button data-audio-delay="0.05">延后 50 ms</button>' +
      '<button data-audio-delay="0">重置</button><span id="audioDelayValue" class="panelValueBadge">' +
      Math.round((p.audioDelay || 0) * 1000) +
      ' ms</span></div>';
    dialog.querySelector('.panelBody').appendChild(section);
    section.querySelectorAll('[data-audio-delay]').forEach((button) => {
      button.onclick = () => {
        if (state.play !== p || !nativeAudioBridge) return;
        p.audioDelay = Number(button.dataset.audioDelay)
          ? Math.min(
              0.5,
              Math.max(
                -0.5,
                Math.round(((p.audioDelay || 0) + Number(button.dataset.audioDelay)) * 100) / 100,
              ),
            )
          : 0;
        nativeAudioBridge.setDelay(p.audioDelay);
        storeViewing('audioDelay.' + p.v.media_guid, p.audioDelay);
        $('#audioDelayValue').textContent = Math.round(p.audioDelay * 1000) + ' ms';
      };
    });
  }
}
function skipPanel() {
  const p = state.play;
  if (!p) return;
  const rule = p.skip || { intro: 0, outro: 0, enabled: false };
  panel(
    '片头 / 片尾',
    '<p class="help">设置保存在当前剧季或影片中。手动回看不会再次自动跳过片头；自动跳片尾仅用于开启自动下一集的剧集。</p>' +
      '<form id="skipForm"><div class="panelSection"><label class="viewingField"><span>片头结束（秒）</span><input id="introSeconds" type="number" min="0" max="1800" value="' +
      (Number(rule.intro) || 0) +
      '"></label><label class="viewingField"><span>片尾长度（秒）</span><input id="outroSeconds" type="number" min="0" max="1800" value="' +
      (Number(rule.outro) || 0) +
      '"></label><label class="viewingField"><span>自动跳过</span><select id="skipEnabled"><option value="false">关闭</option><option value="true"' +
      (rule.enabled ? ' selected' : '') +
      '>开启</option></select></label></div><button type="submit" class="panelFullBtn primary">保存设置</button>' +
      '<div class="panelActionGrid"><button type="button" id="markIntro">设为片头结束</button><button type="button" id="skipIntroNow">立即跳过片头</button></div></form>',
  );
  $('#markIntro').onclick = () => {
    $('#introSeconds').value = Math.min(1800, Math.floor(video.currentTime));
  };
  $('#skipIntroNow').onclick = () => {
    const target = Number($('#introSeconds').value);
    if (target > video.currentTime && target < video.duration) {
      p.introHandled = true;
      seekViewing(target).catch(fail);
      closePanel();
    } else notify('请设置大于当前进度且小于影片时长的片头结束时间');
  };
  $('#skipForm').onsubmit = (event) => {
    event.preventDefault();
    const intro = Number($('#introSeconds').value),
      outro = Number($('#outroSeconds').value);
    if (
      ![intro, outro].every((n) => Number.isFinite(n) && n >= 0 && n <= 1800) ||
      (Number.isFinite(video.duration) && intro + outro >= video.duration)
    ) {
      notify('片头与片尾应为 0–1800 秒，且合计小于影片时长');
      return;
    }
    p.skip = { ...p.skip, intro, outro, enabled: $('#skipEnabled').value === 'true' };
    storeViewing(skipKey(p), p.skip);
    closePanel();
  };
}
async function seekViewing(target) {
  const currentVideo = video,
    p = state.play,
    paused = video.paused;
  if (typeof currentVideo.seekTo === 'function') await currentVideo.seekTo(target);
  else currentVideo.currentTime = target;
  if (state.play === p && video === currentVideo && !paused) await currentVideo.play();
}
function tickViewing() {
  const p = state.play;
  if (!p || !p.loaded || video.paused || video.seeking || state.seekPreview || state.seekOperation)
    return;
  const m = p.metrics;
  if (m && p.decoder !== 'software') {
    // 以真实经过时间计入卡顿。暂停、跳转、切速或换源后重新采样。
    const now = performance.now(),
      position = video.currentTime;
    if (
      !m.pace ||
      m.pace.rate !== playbackRate ||
      position < m.pace.position ||
      position - m.pace.position > ((now - m.pace.at) / 1000) * playbackRate + 1
    ) {
      m.pace = { at: now, position, rate: playbackRate };
      m.effectiveRate = null;
    } else if (now - m.pace.at >= 10000) {
      m.effectiveRate =
        Math.round(((position - m.pace.position) * 100000) / (now - m.pace.at)) / 100;
      m.pace = { at: now, position, rate: playbackRate };
    }
  }
  const rule = p.skip;
  if (!rule?.enabled) return;
  const time = video.currentTime,
    duration = video.duration;
  if (!p.introHandled) {
    p.introHandled = true;
    if (time < rule.intro && rule.intro < duration) {
      seekViewing(rule.intro).catch(fail);
      notify('已跳过片头 · ' + clock(rule.intro));
      return;
    }
  }
  if (
    !p.outroHandled &&
    autoNext &&
    p.info.type === 'Episode' &&
    rule.outro > 0 &&
    duration > rule.intro + rule.outro &&
    time >= duration - rule.outro &&
    time < duration - 1
  ) {
    p.outroHandled = true;
    // Resolve a successor before marking watched; the last episode keeps playing its credits.
    adjacentEpisode(1)
      .then((next) => {
        if (state.play !== p || !next || !autoNext) return;
        p.completed = true;
        changeEpisode(1);
      })
      .catch(fail);
  }
}
let sleepTimer = null,
  sleepDeadline = 0;
function sleepPanel() {
  panel(
    '睡眠定时',
    '<p class="help">到时暂停播放；退出当前影片后取消定时。</p>' +
      (sleepDeadline
        ? '<p>剩余约 ' + Math.max(1, Math.ceil((sleepDeadline - Date.now()) / 60000)) + ' 分钟</p>'
        : '') +
      [0, 30, 60, 90, 120]
        .map(
          (minutes) =>
            '<button class="choice" data-sleep="' +
            minutes +
            '">' +
            (minutes ? minutes + ' 分钟后暂停' : '关闭定时') +
            '</button>',
        )
        .join(''),
  );
  dialog.querySelectorAll('[data-sleep]').forEach((button) => {
    button.onclick = () => {
      clearTimeout(sleepTimer);
      const minutes = Number(button.dataset.sleep),
        p = state.play;
      sleepDeadline = minutes ? Date.now() + minutes * 60000 : 0;
      if (minutes)
        sleepTimer = setTimeout(() => {
          sleepDeadline = 0;
          if (state.play !== p) return;
          video.pause();
          saveProgress();
          hud();
          notify('睡眠定时已暂停播放');
        }, minutes * 60000);
      closePanel();
    };
  });
}
function playbackSnapshot() {
  const p = state.play;
  if (!p) return {};
  const element = $('#video'),
    m = p.metrics,
    audio = selectedStreams(p).a;
  const ranges = Array.from({ length: element.buffered?.length || 0 }, (_, i) => [
    element.buffered.start(i),
    element.buffered.end(i),
  ]);
  const quality = element.getVideoPlaybackQuality?.();
  const active = ranges.find(
    ([start, end]) => start <= element.currentTime && element.currentTime < end,
  );
  const mse = p.transport === 'local-hardware-rate';
  return {
    source: {
      codec: p.v.codec_name,
      resolution: [p.v.width, p.v.height].join(' × '),
      dynamicRange: p.v.color_range_type || 'SDR',
      bitrateMbps: Math.round(Number(p.v.bps || 0) / 100000) / 10,
    },
    output:
      p.decoder === 'software'
        ? '软件视频解码'
        : 'LG 原生硬解（实际 HDR 输出请以电视信号信息为准）',
    audio: {
      codec: audio?.codec_name,
      channels: audio?.channels,
      path: p.localAudio ? '电视本地 PCM 立体声' : '电视原生音频',
    },
    playback: {
      speed: playbackRate,
      speedStatus: p.rateStatus,
      speedEvidence: p.rateEvidence?.requested === playbackRate ? p.rateEvidence : null,
      path: p.decoder === 'software' ? '软件解码' : mse ? 'MSE 硬解' : 'LG 原生直放',
      effectiveRate: m?.pace?.rate === playbackRate ? m.effectiveRate : null,
      bufferSeconds:
        p.decoder === 'software'
          ? null
          : active
            ? Math.round(((active[1] - element.currentTime) * 100) / (mse ? 1 : playbackRate)) / 100
            : 0,
      position: Math.round(video.currentTime),
      firstFrameMs: m?.firstFrameMs,
      playingEventMs: m?.playingEventMs,
      bufferWaits: m?.waits,
      waitingMs: m
        ? Math.round(m.waitingMs + (m.waitingAt === null ? 0 : performance.now() - m.waitingAt))
        : 0,
      droppedFrames: quality?.droppedVideoFrames,
      totalFrames: quality?.totalVideoFrames,
      bufferedNativeTimeline: ranges,
    },
    audioStats: p.audioStats ? { ...p.audioStats } : null,
    engineDecision: p.engineDecision ? { ...p.engineDecision } : null,
    hardwareStats: p.hardwareStats ? { ...p.hardwareStats } : null,
  };
}
function diagnosticsPanel() {
  panel(
    '播放信息',
    '<div id="playbackSummary" class="panelSection"></div><p class="help">实测倍速包含缓冲停顿，每约 10 秒更新。HDR 输出请以电视信号信息为准。</p>' +
      '<div class="panelActionGrid"><button id="refreshPlayback">刷新数据</button><button id="changePipeline">解码方式</button><button id="toggleDetails" aria-expanded="false">技术详情</button></div>' +
      '<pre id="playbackSnapshot" class="diag" hidden></pre><button id="retryPlayback" class="panelFullBtn primary">从当前位置重新加载</button>',
  );
  const refresh = () => {
    const snapshot = playbackSnapshot(),
      { source, audio, playback: s } = snapshot;
    if (!s) return;
    const lines = [
      [s.path, source.resolution, source.codec, source.dynamicRange].filter(Boolean).join(' · '),
      [audio.codec, audio.path].filter(Boolean).join(' · '),
      '设置 ' +
        s.speed +
        '× · 实测 ' +
        (s.effectiveRate == null ? '暂无数据' : s.effectiveRate + '×'),
      '缓冲余量 ' +
        (s.bufferSeconds == null ? '未知' : s.bufferSeconds + ' 秒') +
        ' · 累计等待 ' +
        s.bufferWaits +
        ' 次 / ' +
        (s.waitingMs / 1000).toFixed(1) +
        ' 秒',
      '掉帧 ' + (s.totalFrames ? s.droppedFrames + ' / ' + s.totalFrames : '电视未提供帧统计'),
    ];
    const scheduledAudio = snapshot.audioStats;
    if (scheduledAudio && Number.isFinite(scheduledAudio.scheduledSeconds))
      lines.push(
        '本地音频已排程 ' +
          scheduledAudio.scheduledSeconds.toFixed(1) +
          ' 秒 · 断流重试 ' +
          (scheduledAudio.recoveries || 0) +
          ' 次',
      );
    const stats = snapshot.hardwareStats;
    if (stats?.supplyMbps != null)
      lines.push(
        '近期有效读取 ' +
          stats.supplyMbps +
          ' Mbps · 预计消耗 ' +
          stats.demandMbps +
          ' Mbps' +
          (stats.prefetch ? ' · 允许远端预读' : ' · 优先当前片段'),
      );
    if (stats?.containerBytes && Number.isFinite(stats.repeatedBytes))
      lines.push(
        '读取 ' +
          (stats.containerBytes / 1048576).toFixed(1) +
          ' MiB · 区间内重复读取 ' +
          ((100 * stats.repeatedBytes) / stats.containerBytes).toFixed(1) +
          '%',
      );
    $('#playbackSummary').innerHTML = lines.map((line) => '<p>' + esc(line) + '</p>').join('');
    $('#playbackSnapshot').textContent = JSON.stringify(snapshot, null, 2);
  };
  refresh();
  $('#refreshPlayback').onclick = refresh;
  $('#changePipeline').onclick = () => modePanel();
  $('#toggleDetails').onclick = () => {
    const details = $('#playbackSnapshot');
    details.hidden = !details.hidden;
    $('#toggleDetails').setAttribute('aria-expanded', String(!details.hidden));
    $('#toggleDetails').textContent = details.hidden ? '技术详情' : '收起详情';
  };
  $('#retryPlayback').onclick = async () => {
    const p = state.play,
      position = video.currentTime,
      paused = video.paused;
    closePanel();
    try {
      await loadPlayback(position);
      if (state.play === p && paused) video.pause();
    } catch (error) {
      fail(error);
    }
  };
}
const viewingButton = document.createElement('button');
viewingButton.id = 'viewing';
viewingButton.className = 'iconControl';
viewingButton.setAttribute('aria-label', '观影设置');
viewingButton.title = '观影设置';
viewingButton.innerHTML = controlIcon('settings');
viewingButton.onclick = viewingPanel;
$('#controls').insertBefore(viewingButton, $('#stop'));
const viewingVideo = $('#video');
viewingVideo.addEventListener('timeupdate', tickViewing);
viewingVideo.addEventListener('loadedmetadata', () => {
  const p = state.play;
  if (!p || p.localAudio) return;
  const tracks = p.streams.audio_streams.filter((a) => a.media_guid === p.v.media_guid);
  const index = tracks.findIndex((a) => a.guid === p.audioGuid);
  if (viewingVideo.audioTracks?.[index])
    Array.from(viewingVideo.audioTracks).forEach((t, i) => {
      t.enabled = i === index;
    });
});
function finishBufferWait(metrics = state.play?.metrics) {
  if (!metrics) return;
  clearTimeout(metrics.waitingTimer);
  metrics.waitingTimer = null;
  if (metrics.waitingAt !== null) {
    metrics.waitingMs += performance.now() - metrics.waitingAt;
    metrics.waitingAt = null;
  }
}
viewingVideo.addEventListener('playing', () => {
  const m = state.play?.metrics;
  if (!m) return;
  if (m.playingEventMs === null) {
    m.playingEventMs = Math.round(performance.now() - m.at);
    log('startupPlaying', { milliseconds: m.playingEventMs });
    if (
      state.play.decoder !== 'software' &&
      typeof viewingVideo.requestVideoFrameCallback === 'function'
    ) {
      viewingVideo.requestVideoFrameCallback(() => {
        if (state.play?.metrics !== m) return;
        m.firstFrameMs = Math.round(performance.now() - m.at);
        log('startupFramePresented', { milliseconds: m.firstFrameMs });
      });
    }
  }
  finishBufferWait(m);
  applyViewingStyle();
});
viewingVideo.addEventListener('waiting', () => {
  const m = state.play?.metrics;
  if (
    !m ||
    m.playingEventMs === null ||
    m.waitingAt !== null ||
    m.waitingTimer ||
    video.paused ||
    video.seeking
  )
    return;
  const position = video.currentTime,
    at = performance.now();
  // 追加/移除 MSE 数据也可能触发 waiting；确认时钟停滞后再计入真实等待。
  m.waitingTimer = setTimeout(() => {
    m.waitingTimer = null;
    if (
      state.play?.metrics !== m ||
      video.paused ||
      video.seeking ||
      video.readyState >= 3 ||
      video.currentTime > position + 0.005
    )
      return;
    m.waits++;
    m.waitingAt = at;
  }, 300);
});
viewingVideo.addEventListener('pause', () => {
  finishBufferWait();
  if (state.play?.loaded) saveProgress();
});
for (const event of ['pause', 'seeking', 'ended', 'emptied', 'ratechange'])
  viewingVideo.addEventListener(event, () => {
    const m = state.play?.metrics;
    if (m) m.pace = null;
    if (event !== 'ratechange' && event !== 'pause') finishBufferWait();
  });
document.addEventListener('visibilitychange', () => {
  if (document.hidden && state.play) {
    video.pause();
    saveProgress();
  }
});
window.addEventListener('pagehide', () => {
  if (state.play) {
    video.pause();
    saveProgress();
  }
});
const stopBeforeViewing = stop;
stop = async function () {
  clearTimeout(sleepTimer);
  sleepDeadline = 0;
  return stopBeforeViewing();
};
$('#stop').onclick = () => stop();
const settingsBeforeViewing = settings;
settings = function () {
  settingsBeforeViewing();
  const card = document.createElement('section');
  card.className = 'settingsCard';
  card.innerHTML = '<h2>观影偏好</h2>' + viewingOptions();
  ($('#main .settingsGrid') || $('#main')).appendChild(card);
  wireViewingOptions(card);
};
applyViewingStyle();
if (!state.token) login();
Object.assign(window.fntv, {
  viewingPanel,
  playbackSnapshot,
  settings,
  stop,
  subtitlePanel,
  saveProgress,
});
