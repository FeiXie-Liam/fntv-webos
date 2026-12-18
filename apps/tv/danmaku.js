'use strict';
const danmakuDefaults = {
  enabled: false,
  base: 'https://danmaku-api.152468.xyz',
  fontSize: 34,
  area: 0.5,
  opacity: 0.8,
  speed: 1,
  density: 40,
  offset: 0,
  modes: [1, 4, 5],
  deduplicate: true,
  colorful: true,
  filters: [],
};
let danmakuSession = { appId: '', secret: '' },
  danmakuConfigured = '',
  danmakuConfiguration = null;
let danmakuRun = null,
  danmakuFrame = null,
  danmakuPanelRequest = 0,
  danmakuEpoch = 0,
  danmakuPanelController = null;
const danmakuControllers = new Set();
const danmakuCanvas = document.createElement('canvas');
danmakuCanvas.id = 'danmakuCanvas';
danmakuCanvas.setAttribute('aria-hidden', 'true');
danmakuCanvas.hidden = true;
$('#player').insertBefore(danmakuCanvas, $('#subtitles'));
function danmakuPreferences() {
  const saved = readViewing('danmaku', {});
  const p = { ...danmakuDefaults, ...saved };
  for (const [key, values] of Object.entries({
    fontSize: [26, 34, 42, 50],
    area: [0.25, 0.5, 0.75],
    opacity: [0.4, 0.6, 0.8, 1],
    speed: [0.75, 1, 1.25, 1.5],
    density: [20, 40, 60],
  }))
    if (!values.includes(p[key])) p[key] = danmakuDefaults[key];
  p.offset = Math.min(120, Math.max(-120, Number(p.offset) || 0));
  p.modes = Array.isArray(p.modes) ? p.modes.filter((m) => [1, 4, 5].includes(m)) : [1, 4, 5];
  p.filters = Array.isArray(p.filters)
    ? p.filters.filter((s) => typeof s === 'string' && s).slice(0, 30)
    : [];
  return p;
}
function danmakuIdentity() {
  return state.base + '|' + state.token + '|' + danmakuPreferences().base;
}
function cancelDanmakuPanel() {
  danmakuPanelController?.abort();
  danmakuPanelController = null;
  danmakuPanelRequest++;
}
function danmakuPanelSignal() {
  cancelDanmakuPanel();
  danmakuPanelController = new AbortController();
  return danmakuPanelController.signal;
}
function stopDanmaku() {
  danmakuEpoch++;
  danmakuConfiguration = null;
  cancelDanmakuPanel();
  if (danmakuFrame !== null) cancelAnimationFrame(danmakuFrame);
  danmakuFrame = null;
  danmakuRun?.renderer?.dispose();
  danmakuRun = null;
  danmakuCanvas.hidden = true;
  for (const controller of danmakuControllers) controller.abort();
  danmakuControllers.clear();
  danmakuPanelRequest++;
}
async function danmakuFetch(path, options = {}, signal) {
  const controller = new AbortController(),
    abort = () => controller.abort();
  danmakuControllers.add(controller);
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 15000);
  try {
    const response = await fetch(mediaUrl(path), {
      ...options,
      signal: controller.signal,
      cache: 'no-store',
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || '弹幕服务请求失败');
    return result;
  } finally {
    clearTimeout(timer);
    danmakuControllers.delete(controller);
    signal?.removeEventListener('abort', abort);
  }
}
async function configureDanmaku() {
  const identity = danmakuIdentity() + '|' + danmakuSession.appId + '|' + danmakuSession.secret;
  if (danmakuConfigured === identity && relaySubscription) return;
  if (danmakuConfiguration?.identity === identity) return danmakuConfiguration.promise;
  const epoch = danmakuEpoch,
    session = { ...danmakuSession },
    base = danmakuPreferences().base;
  const promise = (async () => {
    await configureRelay();
    if (
      epoch !== danmakuEpoch ||
      identity !== danmakuIdentity() + '|' + danmakuSession.appId + '|' + danmakuSession.secret
    )
      throw Error('弹幕配置已变化');
    await danmakuFetch('/local/danmaku/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base, ...session }),
    });
    if (epoch !== danmakuEpoch) throw Error('弹幕请求已取消');
    danmakuConfigured = identity;
  })();
  danmakuConfiguration = { identity, promise };
  try {
    await promise;
  } finally {
    if (danmakuConfiguration?.promise === promise) danmakuConfiguration = null;
  }
}
async function danmakuQuery(action, params, signal) {
  await configureDanmaku();
  if (signal?.aborted) throw Error('弹幕请求已取消');
  return danmakuFetch(
    '/local/danmaku?action=' + action + '&' + new URLSearchParams(params),
    {},
    signal,
  );
}
function danmakuMapKey(p) {
  return 'danmaku.map.' + p.info.guid + '.' + p.v.media_guid;
}
function danmakuSeasonKey(p) {
  // A server-provided season GUID is required; never infer a season from episode number alone.
  const guid = p.info.parent_guid || p.info.item?.parent_guid;
  return p.info.type === 'Episode' && guid ? 'danmaku.season.' + guid : null;
}
function danmakuExactEpisode(episodes, number) {
  if (!Number.isInteger(number) || number < 1) return null;
  const matches = episodes.filter(
    (ep) => /^\d+$/.test(String(ep.number)) && Number(ep.number) === number,
  );
  return matches.length === 1 ? matches[0] : null;
}
async function resolveDanmakuMapping(p, signal) {
  const preferences = danmakuPreferences(),
    saved = readViewing(danmakuMapKey(p), null);
  if (saved?.provider === preferences.base && saved.episodeId) return saved;
  const seasonKey = danmakuSeasonKey(p),
    season = seasonKey && readViewing(seasonKey, null);
  if (season?.provider !== preferences.base || !season.animeId) return null;
  const result = await danmakuQuery('episodes', { id: season.animeId }, signal);
  const episode = danmakuExactEpisode(result.episodes, Number(p.info.item.episode_number));
  return episode ? { ...season, episodeId: episode.id, episodeTitle: episode.title } : null;
}
function animateDanmaku() {
  const run = danmakuRun;
  if (!run?.renderer || state.play !== run.p || run.connection !== state.base + '|' + state.token)
    return;
  const now = performance.now();
  if (!document.hidden && (run.lastFrame === undefined || now - run.lastFrame >= 33)) {
    const time = video.currentTime - run.preferences.offset;
    if (run.lastTime !== time || run.dirty) {
      run.renderer.draw(time);
      run.lastTime = time;
      run.dirty = false;
    }
    run.lastFrame = now;
  }
  danmakuFrame = requestAnimationFrame(animateDanmaku);
}
async function startDanmaku(p, mapping) {
  stopDanmaku();
  if (!p || !danmakuPreferences().enabled || $('#player').hidden) return;
  const run = {
    p,
    connection: state.base + '|' + state.token,
    preferences: danmakuPreferences(),
    identity: danmakuIdentity(),
    status: '正在匹配弹幕…',
    controller: new AbortController(),
  };
  danmakuRun = run;
  danmakuControllers.add(run.controller);
  try {
    mapping = mapping || (await resolveDanmakuMapping(p, run.controller.signal));
    if (danmakuRun !== run || state.play !== p) return;
    if (!mapping) {
      run.status = '未匹配，请搜索作品并选择当前分集';
      return;
    }
    run.mapping = mapping;
    run.status = '正在加载弹幕…';
    const result = await danmakuQuery('comments', { id: mapping.episodeId }, run.controller.signal);
    if (danmakuRun !== run || state.play !== p || run.identity !== danmakuIdentity()) return;
    run.renderer = new DanmakuRenderer(danmakuCanvas, result.comments, run.preferences);
    run.status = result.comments.length
      ? '已加载 ' + result.comments.length + ' 条弹幕'
      : '当前分集暂无弹幕';
    danmakuCanvas.hidden = false;
    animateDanmaku();
  } catch (error) {
    if (danmakuRun === run && !run.controller.signal.aborted) {
      run.status = error.name === 'AbortError' ? '弹幕服务超时，可在弹幕设置中重试' : error.message;
      notify(run.status);
    }
  } finally {
    danmakuControllers.delete(run.controller);
  }
}
function danmakuSelect(name, title, options, value) {
  return (
    '<label class="viewingField"><span>' +
    esc(title) +
    '</span><select data-danmaku="' +
    name +
    '">' +
    options
      .map(
        ([v, label]) =>
          '<option value="' +
          esc(v) +
          '"' +
          (String(value) === String(v) ? ' selected' : '') +
          '>' +
          esc(label) +
          '</option>',
      )
      .join('') +
    '</select></label>'
  );
}
function syncDanmakuButtonState() {
  if (typeof danmakuButton !== 'undefined' && danmakuButton)
    danmakuButton.classList.toggle('isFeatureOn', !!danmakuPreferences().enabled);
}
function danmakuPanel() {
  const p = state.play;
  if (!p) return;
  const prefs = danmakuPreferences(),
    mapping = danmakuRun?.mapping;
  panel(
    '弹幕',
    '<div class="panelStatusCard"><p class="panelStatusTitle">' +
      esc(danmakuRun?.status || (prefs.enabled ? '弹幕已启用' : '弹幕已关闭')) +
      '</p>' +
      (mapping
        ? '<p class="panelStatusMeta">' + esc(mapping.title + ' · ' + mapping.episodeTitle) + '</p>'
        : '<p class="panelStatusMeta">不发送 NAS 令牌；首次请确认作品与分集匹配</p>') +
      '</div>' +
      '<button id="danmakuToggle" class="panelFullBtn' +
      (prefs.enabled ? '' : ' primary') +
      '">' +
      (prefs.enabled ? '关闭弹幕' : '启用弹幕') +
      '</button>' +
      '<div class="panelActionGrid">' +
      '<button id="danmakuSearch">搜索 / 更正分集</button><button id="danmakuProvider">服务与凭据</button>' +
      '<button id="danmakuRetry">重新加载</button><button id="danmakuForget">清除本季匹配</button></div>' +
      '<div class="panelSection"><p class="panelSectionTitle">显示样式</p><div class="viewingFieldGrid">' +
      danmakuSelect(
        'fontSize',
        '字号',
        [
          [26, '小'],
          [34, '标准'],
          [42, '大'],
          [50, '特大'],
        ],
        prefs.fontSize,
      ) +
      danmakuSelect(
        'opacity',
        '不透明度',
        [
          [0.4, '40%'],
          [0.6, '60%'],
          [0.8, '80%'],
          [1, '100%'],
        ],
        prefs.opacity,
      ) +
      danmakuSelect(
        'speed',
        '移动速度',
        [
          [0.75, '慢'],
          [1, '标准'],
          [1.25, '较快'],
          [1.5, '快'],
        ],
        prefs.speed,
      ) +
      danmakuSelect(
        'density',
        '同屏上限',
        [
          [20, '稀疏 · 20 条'],
          [40, '标准 · 40 条'],
          [60, '密集 · 60 条'],
        ],
        prefs.density,
      ) +
      danmakuSelect(
        'area',
        '显示区域',
        [
          [0.25, '上方 25%'],
          [0.5, '上方 50%'],
          [0.75, '上方 75%'],
        ],
        prefs.area,
      ) +
      danmakuSelect(
        'mode',
        '弹幕类型',
        [
          ['all', '滚动 / 顶 / 底'],
          ['scroll', '仅滚动'],
          ['fixed', '仅顶部 / 底部'],
        ],
        prefs.modes.length === 3 ? 'all' : prefs.modes.includes(1) ? 'scroll' : 'fixed',
      ) +
      danmakuSelect(
        'colorful',
        '弹幕颜色',
        [
          ['true', '保留原色'],
          ['false', '统一白色'],
        ],
        prefs.colorful,
      ) +
      danmakuSelect(
        'deduplicate',
        '重复内容',
        [
          ['true', '8 秒内去重'],
          ['false', '显示重复'],
        ],
        prefs.deduplicate,
      ) +
      '</div></div>' +
      '<div class="panelSection"><p class="panelSectionTitle">时间同步与屏蔽词</p>' +
      '<div class="row"><button data-danmaku-offset="-0.5">提前 0.5 秒</button><button data-danmaku-offset="0.5">延后 0.5 秒</button>' +
      '<button data-danmaku-offset="0">重置同步</button><span id="danmakuOffset" class="panelValueBadge">偏移 ' +
      prefs.offset +
      ' 秒</span></div>' +
      '<form id="danmakuFilters"><label class="viewingField"><span>屏蔽词（逗号分隔，最多 30 个）</span><input id="danmakuFilterWords" maxlength="600" value="' +
      esc(prefs.filters.join('，')) +
      '"></label><button class="panelFullBtn primary">保存屏蔽词</button></form></div>',
  );
  $('#danmakuToggle').onclick = () => {
    prefs.enabled = !prefs.enabled;
    storeViewing('danmaku', prefs);
    syncDanmakuButtonState();
    if (prefs.enabled) startDanmaku(p);
    else stopDanmaku();
    danmakuPanel();
  };
  $('#danmakuSearch').onclick = danmakuSearchPanel;
  $('#danmakuProvider').onclick = danmakuProviderPanel;
  $('#danmakuRetry').onclick = () => {
    if (!prefs.enabled) {
      notify('请先启用弹幕');
      return;
    }
    startDanmaku(p).then(() => {
      if (!dialog.hidden && $('#danmakuRetry')) danmakuPanel();
    });
  };
  $('#danmakuForget').onclick = () => {
    storeViewing(danmakuMapKey(p), null);
    if (danmakuSeasonKey(p)) storeViewing(danmakuSeasonKey(p), null);
    stopDanmaku();
    danmakuPanel();
  };
  const update = () => {
    storeViewing('danmaku', prefs);
    if (danmakuRun) {
      danmakuRun.preferences = prefs;
      danmakuRun.dirty = true;
      danmakuRun.renderer?.configure(prefs);
    }
  };
  dialog.querySelectorAll('[data-danmaku]').forEach((element) => {
    element.onchange = () => {
      const name = element.dataset.danmaku;
      if (name === 'mode')
        prefs.modes =
          element.value === 'all' ? [1, 4, 5] : element.value === 'scroll' ? [1] : [4, 5];
      else
        prefs[name] = ['colorful', 'deduplicate'].includes(name)
          ? element.value === 'true'
          : Number(element.value);
      update();
    };
  });
  dialog.querySelectorAll('[data-danmaku-offset]').forEach((button) => {
    button.onclick = () => {
      const delta = Number(button.dataset.danmakuOffset);
      prefs.offset = delta ? Math.max(-120, Math.min(120, prefs.offset + delta)) : 0;
      update();
      $('#danmakuOffset').textContent = '偏移 ' + prefs.offset + ' 秒';
    };
  });
  $('#danmakuFilters').onsubmit = (event) => {
    event.preventDefault();
    prefs.filters = $('#danmakuFilterWords')
      .value.split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 30);
    update();
    notify('弹幕屏蔽词已保存');
  };
}
function danmakuProviderPanel() {
  const prefs = danmakuPreferences();
  panel(
    '弹幕服务',
    '<p class="help">支持弹弹play v2 兼容服务。默认公共代理无需填写凭据；官方服务需自行申请 AppId / AppSecret。凭据仅当前账号会话使用，不保存在电视存储中。</p>' +
      '<form id="danmakuProviderForm"><label class="viewingField">服务根地址<input id="danmakuBase" type="url" required maxlength="1000" value="' +
      esc(prefs.base) +
      '"></label><label class="viewingField">AppId（可选）<input id="danmakuAppId" autocomplete="off" maxlength="120" value="' +
      esc(danmakuSession.appId) +
      '"></label><label class="viewingField">AppSecret（可选）<input id="danmakuSecret" type="password" autocomplete="off" maxlength="512" value="' +
      esc(danmakuSession.secret) +
      '"></label><button>保存配置</button></form><p class="help">保存地址后，已有匹配会按服务隔离；退出账号会清除会话凭据。</p>',
  );
  $('#danmakuProviderForm').onsubmit = async (event) => {
    event.preventDefault();
    const form = $('#danmakuProviderForm'),
      button = form.querySelector('button'),
      p = state.play;
    try {
      const url = new URL($('#danmakuBase').value.trim());
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        throw Error('请输入不含用户名、密码、查询或片段的 HTTP / HTTPS 服务地址');
      const appId = $('#danmakuAppId').value.trim(),
        secret = $('#danmakuSecret').value;
      if (!!appId !== !!secret) throw Error('请同时填写 AppId 和 AppSecret');
      stopDanmaku();
      danmakuSession = { appId, secret };
      danmakuConfigured = '';
      prefs.base = url.href.replace(/\/+$/, '');
      storeViewing('danmaku', prefs);
      button.disabled = true;
      await configureDanmaku();
      if (!form.isConnected || state.play !== p) return;
      $('#danmakuSecret').value = '';
      if (prefs.enabled) startDanmaku(p);
      danmakuPanel();
      notify('弹幕服务配置已保存；可搜索作品验证连接');
    } catch (error) {
      if (form.isConnected) notify(error.message);
    } finally {
      if (form.isConnected) button.disabled = false;
    }
  };
}
function danmakuSearchPanel() {
  const p = state.play;
  if (!p) return;
  const prefs = danmakuPreferences();
  if (!prefs.enabled) {
    notify('请先启用弹幕，再向所选服务搜索作品');
    return;
  }
  const query = p.info.item.tv_title || p.info.item.title || '';
  panel(
    '搜索弹幕作品',
    '<p class="help">选择正确作品与季，再确认当前分集。不会根据相似片名自动选错季。</p>' +
      '<form id="danmakuSearchForm" class="row"><input id="danmakuQuery" maxlength="120" required aria-label="弹幕作品名称" value="' +
      esc(query) +
      '"><button>搜索</button></form><div id="danmakuResults" role="status"></div>',
  );
  const host = $('#danmakuResults');
  $('#danmakuSearchForm').onsubmit = async (event) => {
    event.preventDefault();
    const signal = danmakuPanelSignal();
    const request = ++danmakuPanelRequest,
      identity = danmakuIdentity();
    host.textContent = '正在搜索…';
    try {
      const result = await danmakuQuery(
        'search',
        { keyword: $('#danmakuQuery').value.trim() },
        signal,
      );
      if (
        !host.isConnected ||
        state.play !== p ||
        request !== danmakuPanelRequest ||
        identity !== danmakuIdentity()
      )
        return;
      host.innerHTML = result.animes.length
        ? result.animes
            .map(
              (anime, i) =>
                '<button class="choice" data-danmaku-anime="' +
                i +
                '">' +
                esc(anime.title + ' · ' + anime.type + ' · ' + anime.count + ' 集') +
                '</button>',
            )
            .join('')
        : '<p>没有找到作品，请修改名称或切换服务后重试。</p>';
      host.querySelectorAll('[data-danmaku-anime]').forEach((button) => {
        button.onclick = () =>
          danmakuEpisodesPanel(result.animes[Number(button.dataset.danmakuAnime)]);
      });
      focusNoScroll(host.querySelector('button'));
      panelActivity();
    } catch (error) {
      if (host.isConnected && request === danmakuPanelRequest) host.textContent = error.message;
    }
  };
}
async function danmakuEpisodesPanel(anime) {
  const p = state.play,
    identity = danmakuIdentity();
  panel(anime.title, '<div id="danmakuEpisodes"><p>正在读取分集…</p></div>');
  const signal = danmakuPanelSignal(),
    request = danmakuPanelRequest;
  const host = $('#danmakuEpisodes');
  try {
    const result = await danmakuQuery('episodes', { id: anime.id }, signal);
    if (
      !host.isConnected ||
      state.play !== p ||
      request !== danmakuPanelRequest ||
      identity !== danmakuIdentity()
    )
      return;
    const seasonKey = danmakuSeasonKey(p);
    const selected = danmakuExactEpisode(result.episodes, Number(p.info.item.episode_number));
    host.innerHTML =
      (seasonKey
        ? '<label class="viewingField">本季后续分集<select id="danmakuRememberSeason"><option value="no">每集单独确认</option><option value="yes">沿用此作品，按明确集数匹配</option></select></label>'
        : '') +
      '<p class="help">当前影片：' +
      esc($('#playingTitle').textContent || p.info.item.title) +
      '</p>' +
      (result.episodes.length
        ? result.episodes
            .map(
              (ep, i) =>
                '<button class="choice" data-danmaku-episode="' +
                i +
                '"' +
                (selected === ep ? ' aria-current="true"' : '') +
                '>' +
                esc(ep.title || '第 ' + ep.number + ' 集') +
                '</button>',
            )
            .join('')
        : '<p>当前作品没有可用分集</p>');
    host.querySelectorAll('[data-danmaku-episode]').forEach((button) => {
      button.onclick = () => {
        if (state.play !== p) return;
        const ep = result.episodes[Number(button.dataset.danmakuEpisode)];
        const mapping = {
          provider: danmakuPreferences().base,
          animeId: anime.id,
          title: anime.title,
          episodeId: ep.id,
          episodeTitle: ep.title,
        };
        storeViewing(danmakuMapKey(p), mapping);
        if (seasonKey && $('#danmakuRememberSeason').value === 'yes')
          storeViewing(seasonKey, {
            provider: mapping.provider,
            animeId: anime.id,
            title: anime.title,
          });
        startDanmaku(p, mapping).then(() => {
          if (!dialog.hidden && $('#danmakuEpisodes')) danmakuPanel();
        });
        closePanel();
      };
    });
    focusPanelSelection();
    panelActivity();
  } catch (error) {
    if (host.isConnected && request === danmakuPanelRequest) host.textContent = error.message;
  }
}
const cleanupBeforeDanmaku = cleanupVideo;
cleanupVideo = function () {
  stopDanmaku();
  return cleanupBeforeDanmaku();
};
const panelBeforeDanmaku = panel;
panel = function (...args) {
  cancelDanmakuPanel();
  return panelBeforeDanmaku(...args);
};
const closeBeforeDanmaku = closePanel;
closePanel = function () {
  cancelDanmakuPanel();
  return closeBeforeDanmaku();
};
const loadBeforeDanmaku = loadPlayback;
loadPlayback = async function (resume) {
  const p = state.play;
  const result = await loadBeforeDanmaku(resume);
  if (state.play === p && danmakuPreferences().enabled) startDanmaku(p);
  return result;
};
const connectionBeforeDanmaku = connectionChanged;
connectionChanged = function (username) {
  stopDanmaku();
  danmakuSession = { appId: '', secret: '' };
  danmakuConfigured = '';
  return connectionBeforeDanmaku(username);
};
const forgetBeforeDanmaku = forgetConnection;
forgetConnection = function () {
  stopDanmaku();
  danmakuSession = { appId: '', secret: '' };
  danmakuConfigured = '';
  return forgetBeforeDanmaku();
};
const danmakuButton = document.createElement('button');
window.addEventListener('resize', () => {
  if (danmakuRun) {
    danmakuRun.dirty = true;
    danmakuRun.renderer?.configure(danmakuRun.preferences);
  }
});
danmakuButton.id = 'danmaku';
danmakuButton.className = 'iconControl';
danmakuButton.setAttribute('aria-label', '弹幕');
danmakuButton.title = '弹幕';
danmakuButton.innerHTML =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="14" rx="3"/><line x1="7" y1="9" x2="14" y2="9"/><line x1="10" y1="13" x2="17" y2="13"/><path d="M8 21h8"/></svg>';
danmakuButton.onclick = danmakuPanel;
$('#controls').insertBefore(danmakuButton, $('#viewing'));
syncDanmakuButtonState();
Object.assign(window.fntv, { danmakuPanel });
