'use strict';
const typeLabels = {
  Movie: '电影',
  TV: '剧集',
  Season: '季',
  Episode: '单集',
  Video: '视频',
  Directory: '文件夹',
};
let routeGeneration = 0,
  selectedSort = 'create_time',
  selectedOrder = 'DESC',
  selectedType = '';
const coreApi = api;
api = async function (path, data, method) {
  let timeout = new AbortController(),
    timer = setTimeout(() => timeout.abort(), 20000);
  try {
    let u = new URL('/v/api/' + (path.startsWith('v2/') ? path : 'v1/' + path), state.base),
      body = data === undefined ? '' : JSON.stringify(data),
      q = [...u.searchParams]
        .sort()
        .map(([k, v]) => k + '=' + v)
        .join('&');
    let r = await fetch(u.href, {
      method: method || (data === undefined ? 'GET' : 'POST'),
      headers: {
        'Content-Type': 'application/json',
        Authorization: state.token,
        authx: signature(u.pathname, data === undefined ? q : body),
      },
      body: body || undefined,
      signal: timeout.signal,
    });
    if (!r.ok) throw Error('HTTP ' + r.status);
    let j = await r.json();
    if (j.code !== 0) {
      if (j.code === 401 || j.code === 1001) throw Error('登录已失效，请重新登录');
      throw Error(j.msg || '服务器错误 ' + j.code);
    }
    return j.data;
  } catch (e) {
    if (e.name === 'AbortError') throw Error('服务器响应超时，请检查连接');
    throw e;
  } finally {
    clearTimeout(timer);
  }
};
navbar = function () {
  const items = [
    ['home', '首页'],
    ['library', '媒体库'],
    ['search', '搜索'],
    ['history', '播放记录'],
    ['favorites', '收藏'],
    ['settings', '设置'],
  ];
  $('#nav').innerHTML = items
    .map(
      ([r, t]) =>
        '<button data-route="' +
        r +
        '" class="' +
        (state.route === r ? 'active' : '') +
        '"' +
        (state.route === r ? ' aria-current="page"' : '') +
        '>' +
        t +
        '</button>',
    )
    .join('');
  document.querySelectorAll('[data-route]').forEach(
    (b) =>
      (b.onclick = () => {
        if (state.route !== b.dataset.route || state.container || state.item) {
          remember();
          route(b.dataset.route);
        }
      }),
  );
};
function itemBackdropPath(item, fallbackItem) {
  return (
    item?.backdrop ||
    item?.backdrop_path ||
    item?.fanart ||
    item?.still_path ||
    item?.posters ||
    item?.poster ||
    (item?.poster_list || [])[0] ||
    fallbackItem?.backdrop ||
    fallbackItem?.poster ||
    ''
  );
}
function setBackdropImage(path, mode = 'home') {
  const bd = $('#backdrop');
  if (!bd) return;
  bd.classList.toggle('detailBackdrop', mode === 'detail');
  const width = mode === 'detail' ? '1280' : '960';
  let img = bd.querySelector('img');
  if (!path) {
    bd.classList.remove('active');
    bd.dataset.imgPath = '';
    if (img) img.remove();
    return;
  }
  if (bd.dataset.imgPath === path && img && img.dataset.imgWidth === width) {
    bd.classList.add('active');
    return;
  }
  bd.dataset.imgPath = path;
  bd.classList.add('active');
  if (!img) {
    img = document.createElement('img');
    img.className = 'backdropImg';
    img.decoding = 'async';
    img.alt = '';
    bd.appendChild(img);
  }
  delete img.dataset.loaded;
  delete img.dataset.loading;
  img.dataset.img = path;
  img.dataset.imgWidth = width;
}
function clearBackdrop() {
  setBackdropImage('', 'home');
}
function cardProgressPct(x) {
  const ts = Number(x.ts ?? x.resumeTs ?? x.watched_ts ?? 0);
  if (!(ts > 0)) return 0;
  const dur = Number(x.duration ?? x.runtime ?? 0);
  return dur > 0 ? Math.min(100, Math.max(4, Math.round((ts / dur) * 100))) : 35;
}
cards = function (items, opts = {}) {
  const wrapClass = opts.shelf
    ? 'shelfRow' + (opts.wide ? '' : ' posterShelf')
    : opts.wide
      ? 'grid wideGrid'
      : 'grid';
  const imgWidth = opts.wide ? 560 : 400;
  return (
    '<div class="' +
    wrapClass +
    '">' +
    items
      .map((x, i) => {
        const pct = cardProgressPct(x);
        const imgPath = opts.wide
          ? x.backdrop || x.backdrop_path || x.still_path || x.poster || (x.poster_list || [])[0]
          : x.poster || (x.poster_list || [])[0];
        const titleHtml =
          '<div class="title">' + esc((x.tv_title ? x.tv_title + ' · ' : '') + x.title) + '</div>';
        const metaHtml =
          '<div class="meta">' +
          esc(
            x.resumeLabel ||
              [
                x.release_date?.slice(0, 4) || typeLabels[x.type] || x.type,
                (x.media_stream?.resolutions || []).join(' / '),
              ]
                .filter(Boolean)
                .join(' '),
          ) +
          (x.ts ? ' · ' + clock(x.ts) : '') +
          '</div>';
        const progressHtml =
          pct > 0
            ? '<div class="cardProgress"><div class="cardProgressBar" style="width:' +
              pct +
              '%"></div></div>'
            : '';
        if (opts.wide) {
          return (
            '<button class="card cardWide" data-item="' +
            i +
            '"><div class="poster">' +
            image(imgPath, imgWidth) +
            (x.watched ? '<span class="watched">已看</span>' : '') +
            '</div><div class="cardOverlay">' +
            titleHtml +
            metaHtml +
            progressHtml +
            '</div></button>'
          );
        }
        return (
          '<button class="card" data-item="' +
          i +
          '"><div class="poster">' +
          image(imgPath, imgWidth) +
          (x.watched ? '<span class="watched">已看</span>' : '') +
          progressHtml +
          '</div><div class="cardCaption">' +
          titleHtml +
          metaHtml +
          '</div></button>'
        );
      })
      .join('') +
    '</div>'
  );
};
function groupCards(items, name, opts = {}) {
  return '<section data-group="' + name + '">' + cards(items, opts) + '</section>';
}
function groupWire(items, name) {
  document
    .querySelectorAll('[data-group="' + name + '"] [data-item]')
    .forEach((b) => (b.onclick = () => openItem(items[Number(b.dataset.item)])));
}
function empty(text) {
  return '<div class="empty">' + esc(text) + '</div>';
}
function homeSkeletonHtml() {
  return (
    '<div class="homeSkeleton" aria-hidden="true">' +
    '<div class="skeleton skeletonHero"></div>' +
    '<div class="skeletonShelf">' +
    '<div class="skeleton skeletonCard"></div>'.repeat(6) +
    '</div>' +
    '<div class="skeletonShelf">' +
    '<div class="skeleton skeletonCard"></div>'.repeat(6) +
    '</div></div>'
  );
}
function gridSkeletonHtml() {
  return (
    '<div aria-hidden="true">' +
    '<div class="skeletonShelf">' +
    '<div class="skeleton skeletonCard"></div>'.repeat(6) +
    '</div>' +
    '<div class="skeletonShelf">' +
    '<div class="skeleton skeletonCard"></div>'.repeat(6) +
    '</div></div>'
  );
}
function detailSkeletonHtml() {
  return (
    '<div class="detail" aria-hidden="true">' +
    '<div class="poster skeleton"></div>' +
    '<article>' +
    '<div class="skeleton" style="height:48px;width:420px;margin-bottom:18px"></div>' +
    '<div class="skeleton" style="height:28px;width:620px;margin-bottom:16px"></div>' +
    '<div class="skeleton" style="height:110px;width:720px"></div>' +
    '</article></div>'
  );
}
function spotlightData(item, sourceTag) {
  if (!item) {
    return {
      tag: '家庭影音库',
      source: 'LG 原生硬件解码',
      title: '飞牛影视',
      badges: ['直通原画', '杜比与 HDR'],
      overview: '连接你的飞牛 NAS，尽享大屏影院级原画播放与遥控器流畅操控体验。',
      backdrop: '',
      playLabel: '',
      item: null,
    };
  }
  const resumeTs = Number(item.resumeTs ?? item.ts ?? item.watched_ts ?? 0);
  const title = (item.tv_title ? item.tv_title + ' · ' : '') + (item.title || '');
  const badges = [
    item.release_date?.slice(0, 4),
    item.vote_average ? '评分 ' + Number(item.vote_average).toFixed(1) : '',
    typeLabels[item.type] || item.type,
    ...(item.media_stream?.resolutions || []),
    ...(item.media_stream?.color_range_type || []),
  ].filter(Boolean);
  return {
    tag: sourceTag || (resumeTs > 0 ? '继续观看' : '最近添加'),
    source: item.resumeLabel && item.resumeLabel !== '继续观看' ? item.resumeLabel : '',
    title,
    badges,
    overview: item.overview || '按下确认键即可直接播放或浏览完整影片规格与分集列表。',
    backdrop: itemBackdropPath(item),
    playLabel: resumeTs > 0 ? '继续播放 · ' + clock(resumeTs) : '立即播放',
    item,
  };
}
function renderHeroHtml(info) {
  return (
    '<section id="heroBanner" class="heroBanner">' +
    (info.backdrop
      ? '<img class="heroBackdropImg" data-img="' +
        esc(info.backdrop) +
        '" data-img-width="960" alt="">'
      : '') +
    '<div class="heroContent">' +
    '<div class="heroEyebrow"><span class="heroTag">' +
    esc(info.tag) +
    '</span>' +
    (info.source ? '<span class="heroSource"> · ' + esc(info.source) + '</span>' : '') +
    '</div>' +
    '<h1 class="heroTitle">' +
    esc(info.title) +
    '</h1>' +
    '<div class="heroMeta">' +
    info.badges.map((b) => '<span class="badge">' + esc(b) + '</span>').join('') +
    '</div>' +
    '<p class="heroOverview">' +
    esc(info.overview) +
    '</p>' +
    (info.item
      ? '<div class="heroActions"><button id="heroPlay" class="primary">' +
        esc(info.playLabel) +
        '</button><button id="heroDetail">查看详情</button></div>'
      : '') +
    '</div></section>'
  );
}
function bindHeroActions(item) {
  const playBtn = $('#heroPlay'),
    detailBtn = $('#heroDetail');
  if (!item || !playBtn || !detailBtn) return;
  playBtn.onclick = async () => {
    state.playReturnFocus = playBtn;
    try {
      let guid = item.resumeGuid || (item.type === 'TV' ? '' : item.guid);
      let ts = item.resumeTs ?? item.ts ?? item.watched_ts;
      if (!guid && (item.type === 'TV' || item.type === 'Season')) {
        const resume = await seriesResume(item.guid);
        guid = resume.guid;
        ts = resume.ts;
      }
      if (guid) await play(guid, ts);
      else openItem(item);
    } catch (e) {
      fail(e);
    }
  };
  detailBtn.onclick = () => openItem(item);
}
async function home(gen) {
  let [recent, history, libs] = await Promise.all([
    api('item/list', {
      page: 1,
      page_size: 12,
      exclude_folder: 1,
      tags: { type: ['Movie', 'TV', 'Video'] },
      sort_column: 'create_time',
      sort_type: 'DESC',
    }),
    api('play/list'),
    api('mediadb/list'),
  ]);
  if (gen !== routeGeneration) return;
  const items = recent.list || [],
    continueList = (await historyCards(history, () => gen === routeGeneration)).slice(0, 6);
  if (gen !== routeGeneration) return;
  const recentByGuid = new Map(items.map((x) => [x.guid, x]));
  continueList.forEach((c) => {
    const rich = recentByGuid.get(c.guid);
    if (!rich) return;
    if (!c.overview && rich.overview) c.overview = rich.overview;
    if (!c.vote_average && rich.vote_average) c.vote_average = rich.vote_average;
    if (!c.media_stream && rich.media_stream) c.media_stream = rich.media_stream;
    if (!c.backdrop && rich.backdrop) c.backdrop = rich.backdrop;
    if (!c.backdrop_path && rich.backdrop_path) c.backdrop_path = rich.backdrop_path;
    if (!c.fanart && rich.fanart) c.fanart = rich.fanart;
    if (!c.release_date && rich.release_date) c.release_date = rich.release_date;
  });
  const initialItem = continueList[0] || items[0] || null;
  const initialTag = continueList[0] ? '继续观看' : '最近添加';
  const heroInfo = spotlightData(initialItem, initialTag);
  setMain(
    renderHeroHtml(heroInfo) +
      (continueList.length
        ? '<div class="sectionTitle"><h2>继续观看</h2></div>' +
          groupCards(continueList, 'continue', { shelf: true, wide: true })
        : '') +
      '<div class="sectionTitle"><h2>媒体库</h2></div><div class="libraryRow">' +
      libs
        .map(
          (x, i) =>
            '<button class="libraryCard" data-lib="' +
            i +
            '"><strong>' +
            esc(x.title) +
            '</strong><span>' +
            esc(x.category || '影音库') +
            '</span></button>',
        )
        .join('') +
      '</div><div class="sectionTitle"><h2>最近添加</h2><button id="allItems">查看全部</button></div>' +
      groupCards(items, 'recent', { shelf: true, wide: false }),
  );
  clearBackdrop();
  if ($('#heroBanner'))
    $('#heroBanner').dataset.spotlightGuid = initialItem?.historyKey || initialItem?.guid || '';
  bindHeroActions(initialItem);
  groupWire(items, 'recent');
  wireHistoryCards(continueList, document.querySelector('[data-group="continue"]'));
  document.querySelectorAll('[data-lib]').forEach(
    (b) =>
      (b.onclick = () => {
        remember();
        route('library', { container: { ...libs[b.dataset.lib], library: true } });
      }),
  );
  $('#allItems').onclick = () => {
    remember();
    route('library', { container: { title: '全部影片', all: true } });
  };
}
function controlsHtml() {
  return '<div class="row browseFilters"><label>类型 <select id="typeFilter"><option value="">全部</option><option value="Movie">电影</option><option value="TV">剧集</option><option value="Video">视频</option></select></label><label>排序 <select id="sortField"><option value="create_time">入库时间</option><option value="title">标题</option><option value="release_date">上映时间</option><option value="vote_average">评分</option></select></label><select id="sortOrder"><option value="DESC">降序</option><option value="ASC">升序</option></select></div>';
}
async function browse(r, opts, gen) {
  state.container = opts.container || null;
  state.page = opts.page || 1;
  clearBackdrop();
  if (r === 'library' && !state.container) {
    let libs = await api('mediadb/list');
    if (gen !== routeGeneration) return;
    setMain(
      '<div class="sectionTitle"><h1>媒体库</h1><button id="allItems" class="primary">全部影片</button></div><div class="libraryRow">' +
        libs
          .map(
            (x, i) =>
              '<button class="libraryCard" data-lib="' +
              i +
              '"><strong>' +
              esc(x.title) +
              '</strong><span>' +
              esc(x.category || '影音库') +
              '</span></button>',
          )
          .join('') +
        '</div>',
    );
    document.querySelectorAll('[data-lib]').forEach(
      (b) =>
        (b.onclick = () => {
          remember();
          route('library', { container: { ...libs[b.dataset.lib], library: true } });
        }),
    );
    $('#allItems').onclick = () => {
      remember();
      route('library', { container: { title: '全部影片', all: true } });
    };
    return;
  }
  const body = {
    page: state.page,
    page_size: 24,
    sort_column: selectedSort,
    sort_type: selectedOrder,
  };
  if (state.container && !state.container.all)
    body[state.container.library ? 'ancestor_guid' : 'parent_guid'] = state.container.guid;
  const browsingDirectory = state.container?.type === 'Directory';
  // 库外层收起集合内的视频；目录下钻时必须省略此参数，否则可能返回空列表。
  if (r === 'library' && !browsingDirectory) body.exclude_grouped_video = 1;
  if (selectedType) body.tags = { type: [selectedType] };
  else if (r === 'library' && !browsingDirectory) body.tags = { type: libraryItemTypes };
  let data = await api(r === 'favorites' ? 'favorite/list' : 'item/list', body);
  if (gen !== routeGeneration) return;
  let items = data?.list || [],
    total = data?.total || 0;
  setMain(
    '<div class="sectionTitle"><h1>' +
      esc(r === 'favorites' ? '我的收藏' : state.container?.title || '全部影片') +
      '</h1><button id="browseBack">返回</button></div>' +
      controlsHtml() +
      (items.length ? cards(items) : empty('没有符合条件的影片')) +
      '<div class="row pagination"><button id="prevPage">上一页</button><span class="pageInfo">' +
      state.page +
      ' / ' +
      Math.max(1, Math.ceil(total / 24)) +
      ' · 共 ' +
      total +
      ' 项</span><button id="nextPage">下一页</button></div>',
  );
  wireCards(items);
  $('#browseBack').onclick = back;
  $('#typeFilter').value = selectedType;
  $('#sortField').value = selectedSort;
  $('#sortOrder').value = selectedOrder;
  for (let id of ['typeFilter', 'sortField', 'sortOrder'])
    $('#' + id).onchange = () => {
      selectedType = $('#typeFilter').value;
      selectedSort = $('#sortField').value;
      selectedOrder = $('#sortOrder').value;
      route(r, { container: state.container, page: 1 });
    };
  $('#prevPage').disabled = state.page <= 1;
  $('#nextPage').disabled = state.page * 24 >= total;
  $('#prevPage').onclick = () => route(r, { container: state.container, page: state.page - 1 });
  $('#nextPage').onclick = () => route(r, { container: state.container, page: state.page + 1 });
}
login = function () {
  clearBackdrop();
  setMain(
    '<div class="login"><img src="largeIcon.png" class="loginLogo" alt="FNTV"><h1>连接飞牛影视</h1><p class="help">连接你的飞牛 NAS，使用 LG 原生播放器直通播放原画。</p><form id="login"><label>服务器地址</label><input id="server" type="url" placeholder="https://example.local:5666" value="' +
      esc(state.base) +
      '" required><label>用户名</label><input id="username" autocomplete="username" required><label>密码</label><input id="password" type="password" autocomplete="current-password" required><div class="row"><button class="primary" type="submit">连接并登录</button></div><p class="help">密码仅在本地加密签名，不会保存。登录令牌仅保存在本机电视。</p></form></div>',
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
};
settings = function () {
  clearBackdrop();
  setMain(
    '<h1>设置与播放诊断</h1><div class="settingsGrid"><section class="settingsCard"><h2>连接与账户</h2><p class="settingsServer">当前服务器：<strong>' +
      esc(state.base || '未配置') +
      '</strong></p><p class="help">硬件解码：由 LG 原生播放器直通处理视频。软件解码可在播放菜单中按片源支持情况选择，全部在电视内本地运行。<br>HDR / Dolby Vision 与音轨兼容性由电视、封装及片源共同决定。</p><div class="row"><button id="connection" class="primary">更换服务器 / 登录</button><button id="logout">退出登录</button></div></section><section class="settingsCard"><h2>设备与解码状态</h2><pre class="diag">' +
      esc(
        JSON.stringify(
          {
            device: state.device,
            player: state.play
              ? { video: state.play.v, mode: state.play.decoder || '硬件解码' }
              : null,
          },
          null,
          2,
        ),
      ) +
      '</pre></section></div>',
  );
  $('#connection').onclick = login;
  $('#logout').onclick = () => {
    state.token = '';
    localStorage.removeItem('fntv.token');
    login();
  };
};
route = async function (r, opts = {}) {
  let gen = ++routeGeneration;
  resetPendingImages();
  if (r !== 'detail') {
    state.detailNavigator?.dispose();
    state.detailNavigator = null;
    state.item = null;
  }
  state.route = r;
  navbar();
  $('#status').textContent = '';
  try {
    if (r === 'settings') return settings();
    if (!state.token) return login();
    if (r === 'search') return search();
    if (r === 'detail') return detail(opts.item || state.item);
    if (r === 'home') setMain(homeSkeletonHtml());
    else if (r === 'history' || (r === 'library' && opts.container) || r === 'favorites')
      setMain(gridSkeletonHtml(12));
    else setMain('<div class="empty">正在加载…</div>');
    if (r === 'home') return await home(gen);
    if (r === 'history') {
      clearBackdrop();
      const list = await historyCards(await api('play/list'), () => gen === routeGeneration);
      if (gen !== routeGeneration) return;
      setMain(
        '<h1>播放记录</h1>' +
          (list?.length ? cards(list, { wide: true }) : empty('还没有播放记录')),
      );
      wireHistoryCards(list, $('#main'));
      return;
    }
    await browse(r, opts, gen);
  } catch (e) {
    if (gen === routeGeneration) {
      clearBackdrop();
      setMain(
        '<h1>加载失败</h1><p>' +
          esc(e.message) +
          '</p><div class="row"><button id="retry" class="primary">重试</button><button id="relogin">重新登录</button></div>',
      );
      $('#retry').onclick = () => route(r, opts);
      $('#relogin').onclick = login;
      fail(e);
    }
  }
};
search = function () {
  clearBackdrop();
  setMain(
    '<h1>搜索影片</h1><form id="searchForm" class="row searchBar"><input id="query" placeholder="输入电影、剧集或文件名" value="' +
      esc(state.query || '') +
      '"><button class="primary">搜索</button></form><div id="results"></div>',
  );
  $('#searchForm').onsubmit = async (e) => {
    e.preventDefault();
    let q = $('#query').value.trim();
    if (!q) return;
    state.query = q;
    $('#results').innerHTML = gridSkeletonHtml(6);
    try {
      let list = await api('search/list?q=' + encodeURIComponent(q));
      list = Array.isArray(list) ? list : list?.list || [];
      $('#results').innerHTML = list.length ? cards(list) : empty('没有搜索结果');
      wireCards(list);
      hydrateImages();
      $('#results button')?.focus();
    } catch (err) {
      $('#results').innerHTML = empty(err.message);
    }
  };
};
detail = async function (item) {
  state.detailNavigator?.dispose();
  state.detailNavigator = null;
  state.item = item;
  setMain(detailSkeletonHtml());
  const d = await api('item/' + item.guid);
  if (state.item?.guid !== item.guid) return;
  state.detail = d;
  setBackdropImage(itemBackdropPath(d, item), 'detail');
  hydrateImages();
  let series = d.type === 'TV' || d.type === 'Season';
  setMain(
    '<div class="detail"><div class="poster detailPoster">' +
      image(d.posters || d.poster || item.poster, 600) +
      '</div><article class="detailInfo"><div class="detailEyebrow muted">' +
      esc([typeLabels[d.type] || d.type, d.release_date?.slice(0, 4)].filter(Boolean).join(' · ')) +
      '</div><h1>' +
      esc((d.tv_title ? d.tv_title + ' · ' : '') + d.title) +
      '</h1><div class="detailBadges">' +
      [
        d.release_date,
        d.vote_average ? '评分 ' + Number(d.vote_average).toFixed(1) : '',
        ...(d.media_stream?.resolutions || []),
        ...(d.media_stream?.color_range_type || []),
        ...(d.media_stream?.audio_type || []),
      ]
        .filter(Boolean)
        .map((t) => '<span class="badge">' + esc(t) + '</span>')
        .join('') +
      '</div><p class="overview">' +
      esc(d.overview || '暂无简介') +
      '</p><div class="row detailActions">' +
      (!series
        ? '<button id="play" class="primary">' +
          (d.watched_ts ? '继续播放 ' + clock(d.watched_ts) : '播放') +
          '</button><button id="start">从头播放</button>'
        : '<button id="play" class="primary">播放 / 选集</button>') +
      '<button id="favorite">' +
      (d.is_favorite ? '取消收藏' : '加入收藏') +
      '</button><button id="watched">' +
      (d.is_watched ? '标为未看' : '标为已看') +
      '</button><button id="back">返回</button></div></article></div><div id="children"></div>',
  );
  $('#back').onclick = back;
  $('#favorite').onclick = async () => {
    try {
      await api('item/favorite', { item_guid: d.guid }, d.is_favorite ? 'DELETE' : 'PUT');
      d.is_favorite = !d.is_favorite;
      $('#favorite').textContent = d.is_favorite ? '取消收藏' : '加入收藏';
    } catch (e) {
      fail(e);
    }
  };
  $('#watched').onclick = async () => {
    try {
      await api('item/watched', { item_guid: d.guid }, d.is_watched ? 'DELETE' : 'POST');
      d.is_watched = !d.is_watched;
      $('#watched').textContent = d.is_watched ? '标为未看' : '标为已看';
    } catch (e) {
      fail(e);
    }
  };
  if (!series) {
    $('#play').onclick = () => play(d.guid);
    $('#start').onclick = () => play(d.guid, 0);
    let streams = await api('stream/list/' + d.guid);
    if (state.item?.guid !== d.guid) return;
    $('#children').innerHTML =
      '<h2>媒体文件</h2><div class="files">' +
      streams.files
        .map((f) => {
          let v = streams.video_streams.find((v) => v.media_guid === f.guid);
          return (
            '<div class="fileRow"><b>' +
            esc(f.file_name) +
            '</b><span>' +
            esc(
              [
                v?.codec_name,
                v?.resolution_type,
                v?.color_range_type,
                Math.round((f.size / 1073741824) * 10) / 10 + ' GB',
              ]
                .filter(Boolean)
                .join(' · '),
            ) +
            '</span></div>'
          );
        })
        .join('') +
      '</div>';
    return;
  }
  const [seasonResult, resume] = await Promise.all([
    d.type === 'TV' ? api('season/list/' + d.guid) : Promise.resolve([d]),
    seriesResume(d.guid),
  ]);
  const seasons = asList(seasonResult);
  if (state.item?.guid !== d.guid) return;
  state.detailNavigator?.dispose();
  $('#children').innerHTML = '<h2>剧集</h2><div id="detailEpisodes"></div>';
  const selected = resume.guid || d.play_item_guid;
  state.resumeGuid = selected;
  const seasonGuid = seasons.find((s) => s.guid === resume.parent_guid)?.guid || seasons[0]?.guid;
  state.detailNavigator = createEpisodeNavigator($('#detailEpisodes'), {
    seasons,
    seasonGuid,
    selectedGuid: selected,
    focus: false,
    onPlay: (ep) => play(ep.guid),
  });
  $('#play').textContent = resume.ts
    ? '继续播放 · 第 ' + resume.item.episode_number + ' 集 · ' + clock(resume.ts)
    : '播放';
  $('#play').onclick = () => {
    const target = state.resumeGuid || selected || state.detailNavigator.episodes[0]?.guid;
    if (target) play(target);
    else notify('暂无可播放剧集');
  };
  await state.detailNavigator.ready;
};
const oldBack = back;
back = function () {
  if (!$('#player').hidden) return stop();
  let p = state.stack.pop();
  if (p) {
    state.restoringFocus = p.focus || null;
    if (p.query !== undefined) state.query = p.query;
    route(p.route, { container: p.container, page: p.page, item: p.item }).then(() => {
      if ($('#main')) $('#main').scrollTop = p.scroll || 0;
      restoreFocusTarget(p.focus);
      state.restoringFocus = null;
      hydrateImages();
    });
  } else if (state.route !== 'home') route('home');
  else if (window.webOS) webOS.platformBack();
};
$('#main').addEventListener(
  'scroll',
  () => {
    clearTimeout(state.imageScrollTimer);
    state.imageScrollTimer = setTimeout(hydrateImages, 260);
  },
  true,
);
const baseImages = hydrateImages;
const thumbnailCache = new Map();
const backdropCache = new Map();
const pendingTargets = new Map();
const inFlightImages = new Map();
let thumbnailQueue = [],
  thumbnailActive = 0,
  pendingReveals = [],
  revealRaf = 0;
function isNavigatingNow() {
  return typeof lastNavAt === 'number' && lastNavAt > 0 && performance.now() - lastNavAt < 180;
}
function flushPendingThumbnails() {
  if (pendingReveals.length && !revealRaf) {
    const run = () => {
      revealRaf = 0;
      if (isNavigatingNow()) return;
      const batch = pendingReveals;
      pendingReveals = [];
      for (let i = 0; i < batch.length; i++) {
        const [el, url] = batch[i];
        commitThumbnail(el, url);
      }
    };
    if (typeof requestAnimationFrame === 'function') revealRaf = requestAnimationFrame(run);
    else run();
  }
  if (!isNavigatingNow()) pumpThumbnails();
}
function imageUrlFor(path, width) {
  return state.base + '/v/api/v1/sys/img' + path + '?w=' + encodeURIComponent(width);
}
function resetPendingImages() {
  pendingReveals = [];
  for (const job of thumbnailQueue) {
    const targets = pendingTargets.get(job.url);
    if (targets) targets.forEach((el) => delete el.dataset.loading);
    pendingTargets.delete(job.url);
  }
  thumbnailQueue = [];
  for (const [url, entry] of inFlightImages) {
    entry.controller.abort();
    entry.targets.forEach((el) => delete el.dataset.loading);
    inFlightImages.delete(url);
  }
}
function commitThumbnail(el, url) {
  if (!el.isConnected) {
    delete el.dataset.loading;
    return;
  }
  const reveal = () => {
    if (el.isConnected) el.dataset.loaded = '1';
  };
  el.onload = () => {
    if (typeof el.decode === 'function')
      el.decode()
        .catch(() => {})
        .finally(reveal);
    else reveal();
  };
  el.decoding = 'async';
  el.src = url;
  if (el.complete && el.naturalWidth > 0) reveal();
  delete el.dataset.loading;
}
function useThumbnail(el, url) {
  if (!el.isConnected) {
    delete el.dataset.loading;
    return;
  }
  if (isNavigatingNow()) {
    pendingReveals.push([el, url]);
    clearTimeout(state.navImageTimer);
    state.navImageTimer = setTimeout(flushPendingThumbnails, 190);
    return;
  }
  commitThumbnail(el, url);
}
function pumpThumbnails() {
  if (isNavigatingNow()) {
    clearTimeout(state.navImageTimer);
    state.navImageTimer = setTimeout(flushPendingThumbnails, 190);
    return;
  }
  while (thumbnailActive < 2 && thumbnailQueue.length) {
    const job = thumbnailQueue.shift();
    const targets = pendingTargets.get(job.url);
    pendingTargets.delete(job.url);
    if (!targets || !targets.size) continue;
    const activeTargets = new Set([...targets].filter((el) => el.isConnected));
    if (!activeTargets.size) continue;
    thumbnailActive++;
    const c = new AbortController();
    const entry = { controller: c, isLarge: job.isLarge, targets: activeTargets };
    inFlightImages.set(job.url, entry);
    imageControllers.add(c);
    const timer = setTimeout(() => c.abort(), 10000);
    fetch(job.url, { headers: { Authorization: state.token }, signal: c.signal })
      .then((r) => {
        if (!r.ok) throw Error('thumbnail');
        return r.blob();
      })
      .then((b) => {
        if (!b.type.startsWith('image/')) return;
        let u = URL.createObjectURL(b);
        const cache = job.isLarge ? backdropCache : thumbnailCache;
        const limit = job.isLarge ? 16 : 120;
        cache.set(job.url, u);
        while (cache.size > limit) {
          let oldest = cache.keys().next().value;
          URL.revokeObjectURL(cache.get(oldest));
          cache.delete(oldest);
        }
        entry.targets.forEach((el) => useThumbnail(el, u));
      })
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        imageControllers.delete(c);
        if (inFlightImages.get(job.url) === entry) inFlightImages.delete(job.url);
        entry.targets.forEach((el) => delete el.dataset.loading);
        thumbnailActive--;
        pumpThumbnails();
      });
  }
}
hydrateImages = function (scopeRoot) {
  if (!scopeRoot && isNavigatingNow()) {
    clearTimeout(state.navImageTimer);
    state.navImageTimer = setTimeout(() => hydrateImages(), 190);
    return;
  }
  const dialogEl = $('#playerDialog');
  const root = scopeRoot || (dialogEl && !dialogEl.hidden ? dialogEl : document);
  root.querySelectorAll('[data-img]').forEach((el) => {
    if (el.dataset.loaded || el.dataset.loading) return;
    let r = el.getBoundingClientRect();
    let inShelf = !!el.closest?.('.shelfRow');
    if ((r.width === 0 && r.height === 0) || r.bottom < -100 || r.top > 1250) return;
    if (!inShelf && (r.right < -350 || r.left > 2300)) return;
    let width = el.dataset.imgWidth || '400',
      isLarge = Number(width) >= 900,
      url = imageUrlFor(el.dataset.img, width),
      cache = isLarge ? backdropCache : thumbnailCache,
      cached = cache.get(url);
    if (cached) {
      useThumbnail(el, cached);
      return;
    }
    let inflight = inFlightImages.get(url);
    if (inflight) {
      el.dataset.loading = '1';
      inflight.targets.add(el);
      return;
    }
    let queued = pendingTargets.get(url);
    if (queued) {
      el.dataset.loading = '1';
      queued.add(el);
      return;
    }
    el.dataset.loading = '1';
    pendingTargets.set(url, new Set([el]));
    thumbnailQueue.push({ url, isLarge });
  });
  pumpThumbnails();
};
window.fntv.api = api;
window.fntv.route = route;
window.fntv.detail = detail;
window.fntv.search = search;
route('home');
