'use strict';
const $ = (s) => document.querySelector(s),
  C = CryptoJS;
const state = {
  base: localStorage.getItem('fntv.server') || '',
  token: localStorage.getItem('fntv.token') || '',
  stack: [],
  page: 1,
  route: 'home',
  device: {},
  play: null,
  events: [],
  generation: 0,
};
const imageControllers = new Set();
let imageGeneration = 0;
function cancelImages() {
  imageGeneration++;
  imageControllers.forEach((c) => c.abort());
  imageControllers.clear();
}
async function hydrateImages() {
  cancelImages();
  let gen = imageGeneration;
  let queue = [...document.querySelectorAll('[data-img]')].filter((el) => {
    let r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    return r.bottom >= -100 && r.top <= 1250 && r.right >= -350 && r.left <= 2300;
  });
  async function worker() {
    while (queue.length && gen === imageGeneration) {
      let el = queue.shift();
      let width = el.dataset.imgWidth || '400';
      let ctl = new AbortController();
      imageControllers.add(ctl);
      let timer = setTimeout(() => ctl.abort(), 8000);
      try {
        let r = await fetch(
          state.base + '/v/api/v1/sys/img' + el.dataset.img + '?w=' + encodeURIComponent(width),
          {
            headers: { Authorization: state.token },
            signal: ctl.signal,
          },
        );
        let b = await r.blob();
        if (b.type.startsWith('image/') && el.isConnected) {
          let u = URL.createObjectURL(b);
          el.onload = () => {
            el.dataset.loaded = '1';
            URL.revokeObjectURL(u);
          };
          el.src = u;
        }
      } catch (e) {
      } finally {
        clearTimeout(timer);
        imageControllers.delete(ctl);
      }
    }
  }
  worker();
  worker();
}
const apiKey = String.fromCharCode(
  ...[
    152, 159, 234, 234, 236, 235, 154, 237, 132, 232, 235, 157, 155, 132, 153, 158, 158, 237, 132,
    154, 159, 232, 152, 132, 239, 154, 156, 156, 154, 155, 157, 236, 157, 155, 154, 158,
  ].map((x) => x ^ 169),
);
function signature(path, body = '') {
  let n = String(Math.floor(Math.random() * 900000) + 100000),
    t = String(Date.now());
  return (
    'nonce=' +
    n +
    '&timestamp=' +
    t +
    '&sign=' +
    C.MD5(
      ['NDzZTVxnRKP8Z0jXg1VAMonaG8akvh', path, n, t, C.MD5(body).toString(), apiKey].join('_'),
    ).toString()
  );
}
async function api(path, data, method) {
  let url = new URL('/v/api/' + (path.startsWith('v2/') ? path : 'v1/' + path), state.base),
    body = data === undefined ? '' : JSON.stringify(data),
    query = [...url.searchParams]
      .sort()
      .map(([k, v]) => k + '=' + v)
      .join('&');
  let r = await fetch(url.href, {
    method: method || (data === undefined ? 'GET' : 'POST'),
    headers: {
      'Content-Type': 'application/json',
      Authorization: state.token,
      authx: signature(url.pathname, data === undefined ? query : body),
    },
    body: body || undefined,
  });
  if (!r.ok) throw Error('HTTP ' + r.status);
  let j = await r.json();
  if (j.code !== 0) throw Error(j.msg || '服务器错误 ' + j.code);
  return j.data;
}
function esc(v) {
  return String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}
function notify(m) {
  $('#toast').textContent = m;
  $('#toast').hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => ($('#toast').hidden = true), 5000);
}
function log(name, data) {
  state.events.push({ at: new Date().toISOString(), name, data });
  if (state.events.length > 100) state.events.shift();
}
function fail(e) {
  console.error(e);
  notify(e.message || String(e));
  $('#status').textContent = e.message || String(e);
}
function focusNoScroll(el) {
  if (!el) return;
  try {
    el.focus({ preventScroll: true });
  } catch (e) {
    el.focus();
  }
}
function focusFirst() {
  requestAnimationFrame(() => {
    if (state.restoringFocus) return;
    let el = $(
      '#main button:not(:disabled),#main input:not(:disabled),#main select:not(:disabled)',
    );
    focusNoScroll(el);
  });
}
function setMain(html) {
  let main = $('#main');
  main.innerHTML = html;
  main.scrollTop = 0;
  focusFirst();
  hydrateImages();
}
function updateClocks() {
  let d = new Date(),
    t = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  let hc = $('#headerClock');
  if (hc) hc.textContent = t;
  let pc = $('#playerClock');
  if (pc) pc.textContent = t;
}
function captureFocusTarget() {
  let el = document.activeElement;
  if (!el || el === document.body) return null;
  if (el.id) return { id: el.id };
  let group = el.closest?.('[data-group]')?.dataset.group;
  if (group && el.dataset?.item !== undefined) return { group, item: el.dataset.item };
  if (el.dataset?.item !== undefined) return { item: el.dataset.item };
  if (el.dataset?.lib !== undefined) return { lib: el.dataset.lib };
  if (el.dataset?.episodeGuid) return { episodeGuid: el.dataset.episodeGuid };
  if (el.dataset?.route) return { route: el.dataset.route };
  return null;
}
function restoreFocusTarget(desc) {
  if (!desc) return false;
  let target = null;
  if (desc.id) target = document.getElementById(desc.id);
  else if (desc.group && desc.item !== undefined)
    target = $('[data-group="' + desc.group + '"] [data-item="' + desc.item + '"]');
  else if (desc.item !== undefined) target = $('#main [data-item="' + desc.item + '"]');
  else if (desc.lib !== undefined) target = $('#main [data-lib="' + desc.lib + '"]');
  else if (desc.episodeGuid) target = $('#main [data-episode-guid="' + desc.episodeGuid + '"]');
  else if (desc.route) target = $('[data-route="' + desc.route + '"]');
  if (target && !target.disabled) {
    focusNoScroll(target);
    scrollFocusIntoView(target);
    return true;
  }
  return false;
}
async function oldHydrateImages() {
  document.querySelectorAll('[data-img]').forEach(async (el) => {
    try {
      let r = await fetch(state.base + '/v/api/v1/sys/img' + el.dataset.img, {
        headers: { Authorization: state.token },
      });
      if (!r.ok) return;
      let blob = await r.blob();
      if (!blob.type.startsWith('image/')) return;
      let url = URL.createObjectURL(blob);
      el.src = url;
      el.onload = () => URL.revokeObjectURL(url);
    } catch (e) {}
  });
}
function image(path, width) {
  if (!path) return '▶';
  return (
    '<img decoding="async" data-img="' +
    esc(path) +
    '"' +
    (width ? ' data-img-width="' + esc(width) + '"' : '') +
    ' alt="">'
  );
}
function cards(items) {
  return (
    '<div class="grid">' +
    items
      .map(
        (x, i) =>
          '<button class="card" data-item="' +
          i +
          '"><div class="poster">' +
          image(x.poster || (x.poster_list || [])[0]) +
          '</div><div class="title">' +
          esc((x.tv_title ? x.tv_title + ' · ' : '') + x.title) +
          '</div><div class="meta">' +
          esc(x.release_date?.slice(0, 4) || x.type) +
          ' ' +
          esc((x.media_stream?.resolutions || []).join(' / ')) +
          (x.ts ? ' · 看到 ' + clock(x.ts) : '') +
          '</div></button>',
      )
      .join('') +
    '</div>'
  );
}
function wireCards(items) {
  document
    .querySelectorAll('[data-item]')
    .forEach((b) => (b.onclick = () => openItem(items[Number(b.dataset.item)])));
}
function navbar() {
  let items = [
    ['home', '首页'],
    ['library', '媒体库'],
    ['search', '搜索'],
    ['history', '继续观看'],
    ['settings', '设置'],
  ];
  $('#nav').innerHTML = items
    .map(
      ([r, t]) =>
        '<button data-route="' +
        r +
        '" class="' +
        (state.route === r ? 'active' : '') +
        '">' +
        t +
        '</button>',
    )
    .join('');
  document
    .querySelectorAll('[data-route]')
    .forEach((b) => (b.onclick = () => route(b.dataset.route)));
}
function remember() {
  state.stack.push({
    route: state.route,
    container: state.container,
    page: state.page,
    item: state.item,
    query: state.query,
    scroll: $('#main')?.scrollTop || 0,
    focus: captureFocusTarget(),
  });
  if (state.stack.length > 30) state.stack.shift();
}
async function route(r, opts = {}) {
  state.route = r;
  navbar();
  $('#status').textContent = '';
  try {
    if (r === 'settings') return settings();
    if (!state.token) return login();
    if (r === 'search') return search();
    if (r === 'detail') return detail(opts.item || state.item);
    if (r === 'history') {
      setMain('<h1>继续观看</h1><p>正在加载…</p>');
      let items = await api('play/list');
      setMain('<h1>继续观看</h1>' + cards(items));
      wireCards(items);
      return;
    }
    if (r === 'library' && !opts.container) {
      let libs = await api('mediadb/list');
      setMain(
        '<h1>媒体库</h1><div class="row">' +
          libs
            .map((x, i) => '<button data-lib="' + i + '">' + esc(x.title) + '</button>')
            .join('') +
          '</div>',
      );
      document.querySelectorAll('[data-lib]').forEach(
        (b) =>
          (b.onclick = () => {
            remember();
            route('library', {
              container: {
                guid: libs[b.dataset.lib].guid,
                title: libs[b.dataset.lib].title,
                library: true,
              },
            });
          }),
      );
      return;
    }
    state.container = opts.container || null;
    state.page = opts.page || 1;
    let body = { page: state.page, page_size: 24, sort_column: 'create_time', sort_type: 'DESC' };
    if (state.container)
      body[state.container.library ? 'ancestor_guid' : 'parent_guid'] = state.container.guid;
    setMain('<h1>' + esc(state.container?.title || '最近入库') + '</h1><p>正在加载…</p>');
    let data = await api('item/list', body),
      items = data.list || [];
    setMain(
      '<h1>' +
        esc(state.container?.title || '最近入库') +
        '</h1>' +
        cards(items) +
        '<div class="row"><button id="prevPage">上一页</button><span>' +
        state.page +
        ' / ' +
        Math.max(1, Math.ceil(data.total / 24)) +
        '</span><button id="nextPage">下一页</button></div>',
    );
    wireCards(items);
    $('#prevPage').onclick = () => {
      if (state.page > 1) route(r, { container: state.container, page: state.page - 1 });
    };
    $('#nextPage').onclick = () => {
      if (state.page * 24 < data.total)
        route(r, { container: state.container, page: state.page + 1 });
    };
  } catch (e) {
    fail(e);
  }
}
function login() {
  setMain(
    '<div class="login"><h1>连接飞牛影视</h1><p class="help">连接你的 NAS，使用 LG 原生媒体播放器播放原始视频。</p><form id="login"><label>服务器地址</label><input id="server" type="url" value="' +
      esc(state.base) +
      '" required><label>用户名</label><input id="username" autocomplete="username" required><label>密码</label><input id="password" type="password" autocomplete="current-password" required><div class="row"><button class="primary" type="submit">连接并登录</button></div><p class="help">密码不会保存。登录令牌仅保存在此电视。</p></form></div>',
  );
  $('#login').onsubmit = async (e) => {
    e.preventDefault();
    try {
      let url = new URL($('#server').value);
      if (!['http:', 'https:'].includes(url.protocol)) throw Error('请输入 http 或 https 地址');
      state.base = url.origin;
      let d = await api('v2/user/loginByPassword', {
        username: $('#username').value,
        password: C.SHA256($('#password').value).toString(),
      });
      state.token = d.token;
      localStorage.setItem('fntv.server', state.base);
      localStorage.setItem('fntv.token', state.token);
      await route('home');
    } catch (err) {
      fail(err);
    }
  };
}
function settings() {
  setMain(
    '<h1>设置与播放诊断</h1><p>服务器：' +
      esc(state.base) +
      '</p><p class="help">硬件解码：由 LG 原生播放器处理视频。软件解码可在播放菜单中按片源支持情况选择，全部在电视内运行。<br>具体 HDR / Dolby Vision 与音轨兼容性由电视、封装及片源共同决定。</p><div class="row"><button id="connection">更换服务器 / 登录</button><button id="logout">退出登录</button></div><pre class="diag">' +
      esc(
        JSON.stringify(
          {
            device: state.device,
            player: state.play ? { video: state.play.v, mode: '硬件解码' } : null,
          },
          null,
          2,
        ),
      ) +
      '</pre>',
  );
  $('#connection').onclick = login;
  $('#logout').onclick = () => {
    state.token = '';
    localStorage.removeItem('fntv.token');
    login();
  };
}
function search() {
  setMain(
    '<h1>搜索</h1><form id="searchForm" class="row"><input id="query" placeholder="输入影片名称" style="padding:18px;width:700px"><button>搜索</button></form><div id="results"></div>',
  );
  $('#searchForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      let d = await api('search/list?keyword=' + encodeURIComponent($('#query').value));
      let list = Array.isArray(d) ? d : d.list || [];
      $('#results').innerHTML = cards(list);
      wireCards(list);
      hydrateImages();
      $('#results button')?.focus();
    } catch (err) {
      fail(err);
    }
  };
}
async function openItem(item) {
  remember();
  if (item.type === 'Directory') return route('library', { container: item });
  state.item = item;
  return route('detail', { item });
}
async function detail(item) {
  state.item = item;
  setMain('<p>正在加载影片…</p>');
  let d = await api('item/' + item.guid);
  state.detail = d;
  let isSeries = ['TV', 'Season'].includes(d.type);
  setMain(
    '<div class="detail"><div class="poster">' +
      image(d.posters || d.poster) +
      '</div><article><h1>' +
      esc(d.title) +
      '</h1><div>' +
      [
        d.release_date,
        d.type,
        ...(d.media_stream?.resolutions || []),
        ...(d.media_stream?.color_range_type || []),
        ...(d.media_stream?.audio_type || []),
      ]
        .filter(Boolean)
        .map((t) => '<span class="badge">' + esc(t) + '</span>')
        .join('') +
      '</div><p>' +
      esc(d.overview || '') +
      '</p><div class="row">' +
      (!isSeries
        ? '<button id="play" class="primary">播放' +
          (d.watched_ts ? ' · 继续 ' + clock(d.watched_ts) : '') +
          '</button><button id="start">从头播放</button>'
        : '') +
      '<button id="favorite">' +
      (d.is_favorite ? '取消收藏' : '收藏') +
      '</button><button id="back">返回</button></div><p class="help">硬件解码 · LG 原生解码 · 保留视频 HDR 元数据<br>若片源音轨不受支持，可在播放菜单中选择其他音轨。</p></article></div><div id="children"></div>',
  );
  $('#back').onclick = back;
  $('#favorite').onclick = async () => {
    try {
      await api('item/favorite', { item_guid: [d.guid] }, d.is_favorite ? 'DELETE' : 'PUT');
      await detail(item);
    } catch (e) {
      fail(e);
    }
  };
  if ($('#play')) {
    $('#play').onclick = () => play(d.guid);
    $('#start').onclick = () => play(d.guid, 0);
  }
  if (isSeries) {
    let kids = await api((d.type === 'TV' ? 'season' : 'episode') + '/list/' + d.guid);
    let list = Array.isArray(kids) ? kids : kids.list || [];
    $('#children').innerHTML =
      '<h2>' +
      (d.type === 'TV' ? '季' : '剧集') +
      '</h2><div class="episodes">' +
      list
        .map(
          (x, i) =>
            '<button data-child="' +
            i +
            '">' +
            esc((x.episode_number ? '第 ' + x.episode_number + ' 集 · ' : '') + x.title) +
            '</button>',
        )
        .join('') +
      '</div>';
    document
      .querySelectorAll('[data-child]')
      .forEach((b) => (b.onclick = () => openItem(list[b.dataset.child])));
  }
}
function back() {
  if (!$('#player').hidden) return stop();
  let p = state.stack.pop();
  if (p) {
    route(p.route, { container: p.container, page: p.page, item: p.item });
  } else if (state.route !== 'home') route('home');
  else if (window.webOS) webOS.platformBack();
}
function clock(n) {
  n = Math.max(0, Math.floor(n || 0));
  return (
    (n >= 3600 ? Math.floor(n / 3600) + ':' : '') +
    String(Math.floor(n / 60) % 60).padStart(2, '0') +
    ':' +
    String(n % 60).padStart(2, '0')
  );
}
function hud() {
  $('#hud').classList.remove('hide');
  clearTimeout(state.hudTimer);
  state.hudTimer = setTimeout(() => {
    if (!$('#video').paused) $('#hud').classList.add('hide');
  }, 6500);
}
async function play(guid, start) {
  cancelImages();
  try {
    let generation = ++state.generation;
    let [info, streams] = await Promise.all([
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
    if (!v) throw Error('找不到视频流');
    let file = streams.files.find((x) => x.guid === v.media_guid);
    state.play = { info, streams, v, file, start: start ?? info.ts ?? 0 };
    $('#shell').hidden = true;
    $('#player').hidden = false;
    $('#playingTitle').textContent = info.item.title;
    $('#playingInfo').textContent = [
      v.width + ' × ' + v.height,
      v.codec_name,
      v.profile,
      v.color_range_type || 'SDR',
      '硬件解码 · LG 原生媒体管线',
    ].join(' · ');
    $('#playerMessage').textContent = '正在打开原始视频…';
    let video = $('#video');
    video.pause();
    video.removeAttribute('src');
    video.innerHTML = '';
    let source = document.createElement('source');
    let mime = /\.mkv$/i.test(file.file_name)
      ? 'video/mp4'
      : /\.ts$/i.test(file.file_name)
        ? 'video/mp2t'
        : 'video/mp4';
    let mediaOption = {
      transportType: 'URI',
      option: { transmission: { httpHeader: { headers: { Authorization: state.token } } } },
    };
    source.type = mime + ';mediaOption=' + encodeURIComponent(JSON.stringify(mediaOption));
    source.src = state.base + '/v/api/v1/media/range/' + v.media_guid;
    video.appendChild(source);
    video.load();
    hud();
    $('#pause').focus();
    log('load', { guid, video: v, mediaOption: { transportType: 'URI' }, mime });
    video.play().catch(fail);
  } catch (e) {
    fail(e);
  }
}
async function saveProgress() {
  if (!state.play) return;
  let p = state.play;
  try {
    await api('play/record', {
      item_guid: p.info.guid,
      media_guid: p.v.media_guid,
      video_guid: p.v.guid,
      audio_guid: p.info.audio_guid,
      subtitle_guid: p.info.subtitle_guid,
      ts: Math.floor($('#video').currentTime),
      duration: Math.floor($('#video').duration || 0),
      resolution: 'original',
      bitrate: 0,
      play_link: '/v/api/v1/media/range/' + p.v.media_guid,
    });
  } catch (e) {
    log('progressError', e.message);
  }
}
async function stop() {
  clearTimeout(state.hudTimer);
  state.generation++;
  await saveProgress();
  $('#video').pause();
  $('#video').removeAttribute('src');
  $('#video').innerHTML = '';
  $('#video').load();
  $('#player').hidden = true;
  $('#shell').hidden = false;
  $('#subtitles').textContent = '';
  state.play = null;
  $('#play')?.focus();
}
let video = $('#video');
[
  'loadstart',
  'loadedmetadata',
  'canplay',
  'playing',
  'pause',
  'error',
  'stalled',
  'waiting',
  'ended',
].forEach((name) =>
  video.addEventListener(name, () => {
    log(name, {
      time: video.currentTime,
      width: video.videoWidth,
      height: video.videoHeight,
      error: video.error ? { code: video.error.code, message: video.error.message } : null,
    });
    if (name === 'loadedmetadata' && state.play?.start) {
      video.currentTime = state.play.start;
      state.play.start = 0;
    }
    if (name === 'playing') $('#playerMessage').textContent = '';
    if (name === 'error') {
      $('#playerMessage').textContent =
        '电视未能播放此原始文件（' + video.error?.code + '）。请查看音轨、封装或网络兼容性。';
      hud();
    }
    if (name === 'ended') {
      saveProgress();
      hud();
    }
  }),
);
setInterval(() => {
  if (state.play && !video.paused) saveProgress();
}, 30000);
$('#pause').onclick = () => {
  video.paused ? video.play().catch(fail) : video.pause();
  hud();
};
$('#rewind').onclick = () => {
  video.currentTime = Math.max(0, video.currentTime - 30);
  hud();
};
$('#forward').onclick = () => {
  video.currentTime = Math.min(video.duration || Infinity, video.currentTime + 30);
  hud();
};
$('#stop').onclick = stop;
$('#tracks').onclick = () => {
  hud();
  let a = video.audioTracks;
  if (!a || !a.length) return notify('此封装未向网页提供可切换音轨。当前使用视频文件默认音轨。');
  let current = Array.from(a).findIndex((t) => t.enabled),
    next = (current + 1) % a.length;
  for (let i = 0; i < a.length; i++) a[i].enabled = i === next;
  notify('音轨 ' + (next + 1) + ' / ' + a.length + ' ' + (a[next].language || ''));
};
let lastNavAt = 0,
  rapidNavTimer = null;
function markRapidNav(rapid) {
  if (!rapid) return;
  document.body?.classList.add('isRapidNav');
  clearTimeout(rapidNavTimer);
  rapidNavTimer = setTimeout(() => {
    document.body?.classList.remove('isRapidNav');
    if (typeof flushPendingThumbnails === 'function') flushPendingThumbnails();
  }, 180);
}
function scrollFocusIntoView(el, preRect) {
  let er = preRect || el.getBoundingClientRect(),
    scrolled = false;
  let shelf = el.closest?.('.shelfRow');
  if (shelf) {
    let sr = shelf.getBoundingClientRect();
    if (sr.width > 0 && er.width > 0) {
      let pad = 72;
      if (er.left < sr.left + pad || er.right > sr.right - pad) {
        let targetLeft = Math.max(
          0,
          shelf.scrollLeft + (er.left - sr.left) - (sr.width - er.width) / 2,
        );
        if (Math.abs(targetLeft - shelf.scrollLeft) > 1) {
          scrolled = true;
          shelf.scrollLeft = targetLeft;
        }
      }
    }
  }
  let main = $('#main');
  if (main && main.contains(el)) {
    let mr = main.getBoundingClientRect();
    if (mr.height > 0 && er.height > 0) {
      let topMargin = 112,
        bottomMargin = 64,
        nextTop = null;
      if (er.top < mr.top + topMargin) nextTop = main.scrollTop + (er.top - (mr.top + topMargin));
      else if (er.bottom > mr.bottom - bottomMargin)
        nextTop = main.scrollTop + (er.bottom - (mr.bottom - bottomMargin));
      if (nextTop !== null) {
        nextTop = Math.max(0, nextTop);
        if (Math.abs(nextTop - main.scrollTop) > 1) {
          scrolled = true;
          main.scrollTop = nextTop;
        }
      }
    }
    return scrolled;
  }
  el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  return scrolled;
}
function nextSiblingFocusable(el, dir) {
  let cur = dir > 0 ? el.nextElementSibling : el.previousElementSibling;
  while (cur) {
    if (
      (cur.tagName === 'BUTTON' || cur.tagName === 'INPUT' || cur.tagName === 'SELECT') &&
      !cur.disabled
    ) {
      return cur;
    }
    cur = dir > 0 ? cur.nextElementSibling : cur.previousElementSibling;
  }
  return null;
}
function gridColumns(grid) {
  if (!grid) return 0;
  let count = grid.children.length;
  if (count < 2) return count;
  if (grid._cachedCols && grid._cachedCount === count) return grid._cachedCols;
  let cols = 0;
  if (typeof getComputedStyle === 'function') {
    let tpl = getComputedStyle(grid).gridTemplateColumns || '';
    let tracks = tpl
      .trim()
      .split(/\s+/)
      .filter((t) => /^\d+(\.\d+)?px$/.test(t));
    if (tracks.length >= 2) cols = tracks.length;
  }
  if (!cols) {
    let r0 = grid.children[0].getBoundingClientRect(),
      cy0 = (r0.top + r0.bottom) / 2,
      tol = Math.max(24, (r0.height || 0) * 0.45);
    cols = 1;
    while (cols < count) {
      let ri = grid.children[cols].getBoundingClientRect(),
        cyi = (ri.top + ri.bottom) / 2;
      if (Math.abs(cyi - cy0) >= tol) break;
      cols++;
    }
  }
  grid._cachedCols = cols;
  grid._cachedCount = count;
  return cols;
}
function gridFastTarget(grid, active, k) {
  let children = grid.children,
    idx = Array.prototype.indexOf.call(children, active);
  if (idx < 0) return null;
  if (k === 37 || k === 39) {
    let nextIdx = idx + (k === 39 ? 1 : -1);
    if (nextIdx < 0 || nextIdx >= children.length) return null;
    let cols = gridColumns(grid);
    if (cols > 1 && Math.floor(nextIdx / cols) !== Math.floor(idx / cols)) return null;
    let cand = children[nextIdx];
    return cand && !cand.disabled ? cand : null;
  }
  let cols = gridColumns(grid);
  if (cols <= 0) return null;
  let targetIdx = idx + (k === 40 ? cols : -cols);
  if (targetIdx < 0) return null;
  if (targetIdx >= children.length) {
    if (k === 40 && Math.floor(idx / cols) < Math.floor((children.length - 1) / cols)) {
      let last = children[children.length - 1];
      return last && !last.disabled ? last : null;
    }
    return null;
  }
  let cand = children[targetIdx];
  return cand && !cand.disabled ? cand : null;
}
function findBestSpatialCandidate(candidates, active, rect, k, horizontal, activeShelf, activeNav) {
  let cx = rect.x + rect.width / 2,
    cy = rect.y + rect.height / 2,
    best = null,
    bestRect = null,
    bestScore = Infinity;
  for (let i = 0; i < candidates.length; i++) {
    let el = candidates[i];
    if (el === active) continue;
    if (activeShelf && el.closest?.('.shelfRow') !== activeShelf) continue;
    if (activeNav && !el.closest?.('#nav, header')) continue;
    let r = el.getBoundingClientRect();
    if (r.width <= 0 && el.offsetWidth <= 0) continue;
    let rcx = r.x + r.width / 2,
      rcy = r.y + r.height / 2,
      dx = rcx - cx,
      dy = rcy - cy;
    if (
      (k === 37 && (dx >= -2 || r.left >= rect.left - 1)) ||
      (k === 39 && (dx <= 2 || r.right <= rect.right + 1)) ||
      (k === 38 && (dy >= -2 || r.top >= rect.top - 1)) ||
      (k === 40 && (dy <= 2 || r.bottom <= rect.bottom + 1))
    )
      continue;
    let s;
    if (horizontal) {
      let overlapY = Math.max(0, Math.min(rect.bottom, r.bottom) - Math.max(rect.top, r.top)),
        minH = Math.max(1, Math.min(rect.height, r.height)),
        overlapRatio = overlapY / minH,
        primaryGap = Math.max(0, k === 39 ? r.left - rect.right : rect.left - r.right),
        primaryCenter = Math.abs(dx),
        secondaryGap =
          overlapY > 0 ? 0 : Math.min(Math.abs(r.top - rect.bottom), Math.abs(rect.top - r.bottom)),
        secondaryCenter = Math.abs(dy);
      s =
        primaryGap * 2 +
        primaryCenter * 0.4 +
        secondaryGap * 3 +
        secondaryCenter * 0.4 -
        overlapRatio * 140 +
        (overlapY > 0 ? 0 : 10000);
    } else {
      let overlapX = Math.max(0, Math.min(rect.right, r.right) - Math.max(rect.left, r.left)),
        minW = Math.max(1, Math.min(rect.width, r.width)),
        overlapRatio = overlapX / minW,
        primaryGap = Math.max(0, k === 40 ? r.top - rect.bottom : rect.top - r.bottom),
        primaryCenter = Math.abs(dy),
        secondaryGap =
          overlapX > 0 ? 0 : Math.min(Math.abs(r.left - rect.right), Math.abs(rect.left - r.right)),
        secondaryCenter = Math.abs(dx);
      s =
        primaryGap * 5 +
        primaryCenter * 0.6 +
        secondaryGap * 1.4 +
        secondaryCenter * 0.25 -
        overlapRatio * 160;
    }
    if (s < bestScore) {
      bestScore = s;
      best = el;
      bestRect = r;
    }
  }
  return best ? { best, bestRect } : null;
}
function spatialNavigate(root, active, k, rapid = false) {
  markRapidNav(rapid);
  let horizontal = k === 37 || k === 39;
  if (active && root.contains(active)) {
    if (horizontal) {
      let row = active.closest?.('.shelfRow, #nav, .episodeGroups');
      if (row && active.parentElement === row) {
        let next = nextSiblingFocusable(active, k === 39 ? 1 : -1);
        if (next) {
          focusNoScroll(next);
          if (scrollFocusIntoView(next, null, rapid)) {
            clearTimeout(state.navImageTimer);
            state.navImageTimer = setTimeout(hydrateImages, 200);
          }
        }
        return;
      }
    }
    let grid = active.parentElement;
    if (grid && (grid.classList.contains('grid') || grid.classList.contains('episodes'))) {
      let target = gridFastTarget(grid, active, k);
      if (target) {
        focusNoScroll(target);
        if (scrollFocusIntoView(target, null, rapid)) {
          clearTimeout(state.navImageTimer);
          state.navImageTimer = setTimeout(hydrateImages, 200);
        }
        return;
      }
    }
  }
  let selector = 'button:not(:disabled),input:not(:disabled),select:not(:disabled)';
  let candidates = root.querySelectorAll(selector);
  if (!candidates.length) return;
  let rect = active?.getBoundingClientRect?.();
  if (!active || !root.contains(active) || (!active.offsetWidth && !rect?.width)) {
    let fallback =
      $('#main button:not(:disabled),#main input:not(:disabled),#main select:not(:disabled)') ||
      candidates[0];
    focusNoScroll(fallback);
    scrollFocusIntoView(fallback, null, rapid);
    return;
  }
  let activeShelf = horizontal ? active.closest?.('.shelfRow') : null,
    activeNav = horizontal ? active.closest?.('#nav, header') : null,
    main = $('#main'),
    found;
  // 在 #main 内导航时优先留在 #main 内容区：下/左/右绝不误跳固定顶栏，向上仅在已达顶部无更上元素时才切到顶栏。
  if (main && main.contains(active)) {
    found = findBestSpatialCandidate(
      main.querySelectorAll(selector),
      active,
      rect,
      k,
      horizontal,
      activeShelf,
      activeNav,
    );
    if (!found && k === 38) {
      found = findBestSpatialCandidate(
        candidates,
        active,
        rect,
        k,
        horizontal,
        activeShelf,
        activeNav,
      );
    }
  } else {
    found = findBestSpatialCandidate(
      candidates,
      active,
      rect,
      k,
      horizontal,
      activeShelf,
      activeNav,
    );
  }
  if (found) {
    focusNoScroll(found.best);
    if (scrollFocusIntoView(found.best, found.bestRect, rapid)) {
      clearTimeout(state.navImageTimer);
      state.navImageTimer = setTimeout(hydrateImages, 200);
    }
  }
}
document.addEventListener('keydown', (e) => {
  let k = e.keyCode;
  if (k === 461 || k === 27) {
    e.preventDefault();
    back();
    return;
  }
  if (!$('#player').hidden) {
    hud();
    if (k === 415) {
      video.play().catch(fail);
      e.preventDefault();
      return;
    }
    if (k === 19) {
      video.pause();
      e.preventDefault();
      return;
    }
    if (k === 413) {
      stop();
      e.preventDefault();
      return;
    }
    if (k === 417 || k === 412) {
      video.currentTime = Math.max(0, video.currentTime + (k === 417 ? 30 : -30));
      e.preventDefault();
      return;
    }
  }
  if (![37, 38, 39, 40].includes(k)) return;
  let active = document.activeElement;
  if (active?.tagName === 'INPUT' && [37, 39].includes(k)) return;
  e.preventDefault();
  let now = performance.now(),
    rapid = e.repeat || now - lastNavAt < 220;
  lastNavAt = now;
  let root = $('#player').hidden ? $('#shell') : $('#hud');
  spatialNavigate(root, active, k, rapid);
});
updateClocks();
setInterval(updateClocks, 15000);
window.addEventListener('error', (e) => log('jsError', e.message));
window.fntv = { state, api, play, stop, route, log };
if (window.webOS)
  webOS.deviceInfo((d) => {
    state.device = d;
    $('#device').textContent = d.modelName + ' · webOS ' + (d.sdkVersion || '');
    log('device', d);
  });
