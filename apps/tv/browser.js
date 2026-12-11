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
        '">' +
        t +
        '</button>',
    )
    .join('');
  document.querySelectorAll('[data-route]').forEach(
    (b) =>
      (b.onclick = () => {
        remember();
        route(b.dataset.route);
      }),
  );
};
cards = function (items) {
  return (
    '<div class="grid">' +
    items
      .map(
        (x, i) =>
          '<button class="card" data-item="' +
          i +
          '"><div class="poster">' +
          image(x.poster || (x.poster_list || [])[0]) +
          (x.watched ? '<span class="watched">已看</span>' : '') +
          '</div><div class="title">' +
          esc((x.tv_title ? x.tv_title + ' · ' : '') + x.title) +
          '</div><div class="meta">' +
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
          '</div></button>',
      )
      .join('') +
    '</div>'
  );
};
function groupCards(items, name) {
  return '<section data-group="' + name + '">' + cards(items) + '</section>';
}
function groupWire(items, name) {
  document
    .querySelectorAll('[data-group="' + name + '"] [data-item]')
    .forEach((b) => (b.onclick = () => openItem(items[Number(b.dataset.item)])));
}
function empty(text) {
  return '<div class="empty">' + esc(text) + '</div>';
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
  setMain(
    '<div class="homeTitle"><h1>飞牛影视</h1><span class="muted">你的家庭影音库</span></div>' +
      (continueList.length ? '<h2>继续观看</h2>' + groupCards(continueList, 'continue') : '') +
      '<h2>媒体库</h2><div class="libraryRow">' +
      libs
        .map(
          (x, i) =>
            '<button data-lib="' +
            i +
            '"><strong>' +
            esc(x.title) +
            '</strong><span>' +
            esc(x.category) +
            '</span></button>',
        )
        .join('') +
      '</div><div class="sectionTitle"><h2>最近添加</h2><button id="allItems">查看全部</button></div>' +
      groupCards(items, 'recent'),
  );
  groupWire(items, 'recent');
  wireHistoryCards(continueList, document.querySelector('[data-group="continue"]'));
  document.querySelectorAll('[data-lib]').forEach(
    (b) =>
      (b.onclick = () => {
        remember();
        route('library', { container: { ...libs[b.dataset.lib], library: true } });
      }),
  );
  $('#allItems').onclick = () => route('library', { container: { title: '全部影片', all: true } });
}
function controlsHtml() {
  return '<div class="row browseFilters"><label>类型 <select id="typeFilter"><option value="">全部</option><option value="Movie">电影</option><option value="TV">剧集</option><option value="Video">视频</option></select></label><label>排序 <select id="sortField"><option value="create_time">入库时间</option><option value="title">标题</option><option value="release_date">上映时间</option><option value="vote_average">评分</option></select></label><select id="sortOrder"><option value="DESC">降序</option><option value="ASC">升序</option></select></div>';
}
async function browse(r, opts, gen) {
  state.container = opts.container || null;
  state.page = opts.page || 1;
  if (r === 'library' && !state.container) {
    let libs = await api('mediadb/list');
    if (gen !== routeGeneration) return;
    setMain(
      '<h1>媒体库</h1><div class="libraryRow">' +
        libs
          .map(
            (x, i) =>
              '<button data-lib="' +
              i +
              '"><strong>' +
              esc(x.title) +
              '</strong><span>' +
              esc(x.category) +
              '</span></button>',
          )
          .join('') +
        '</div><button id="allItems">全部影片</button>',
    );
    document.querySelectorAll('[data-lib]').forEach(
      (b) =>
        (b.onclick = () => {
          remember();
          route('library', { container: { ...libs[b.dataset.lib], library: true } });
        }),
    );
    $('#allItems').onclick = () =>
      route('library', { container: { title: '全部影片', all: true } });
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
  if (selectedType) body.tags = { type: [selectedType] };
  else if (r === 'library') body.tags = { type: libraryItemTypes };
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
      '<div class="row"><button id="prevPage">上一页</button><span>' +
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
route = async function (r, opts = {}) {
  let gen = ++routeGeneration;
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
    setMain('<div class="empty">正在加载…</div>');
    if (r === 'home') return await home(gen);
    if (r === 'history') {
      const list = await historyCards(await api('play/list'), () => gen === routeGeneration);
      if (gen !== routeGeneration) return;
      setMain('<h1>播放记录</h1>' + (list?.length ? cards(list) : empty('还没有播放记录')));
      wireHistoryCards(list, $('#main'));
      return;
    }
    await browse(r, opts, gen);
  } catch (e) {
    if (gen === routeGeneration) {
      setMain(
        '<h1>加载失败</h1><p>' +
          esc(e.message) +
          '</p><div class="row"><button id="retry">重试</button><button id="relogin">重新登录</button></div>',
      );
      $('#retry').onclick = () => route(r, opts);
      $('#relogin').onclick = login;
      fail(e);
    }
  }
};
search = function () {
  setMain(
    '<h1>搜索影片</h1><form id="searchForm" class="row"><input id="query" placeholder="搜索电影、剧集或文件名" value="' +
      esc(state.query || '') +
      '" style="padding:18px;width:850px"><button class="primary">搜索</button></form><div id="results"></div>',
  );
  $('#searchForm').onsubmit = async (e) => {
    e.preventDefault();
    let q = $('#query').value.trim();
    if (!q) return;
    state.query = q;
    $('#results').innerHTML = empty('正在搜索…');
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
  setMain(empty('正在加载详情…'));
  const d = await api('item/' + item.guid);
  state.detail = d;
  let series = d.type === 'TV' || d.type === 'Season';
  setMain(
    '<div class="detail"><div class="poster">' +
      image(d.posters || d.poster || item.poster) +
      '</div><article><div class="muted">' +
      esc(typeLabels[d.type] || d.type) +
      '</div><h1>' +
      esc((d.tv_title ? d.tv_title + ' · ' : '') + d.title) +
      '</h1><div>' +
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
      '</p><div class="row">' +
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
    focus: true,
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
    route(p.route, { container: p.container, page: p.page, item: p.item }).then(() => {
      $('#main').scrollTop = p.scroll || 0;
    });
  } else if (state.route !== 'home') route('home');
  else if (window.webOS) webOS.platformBack();
};
$('#main').addEventListener('scroll', () => {
  clearTimeout(state.imageScrollTimer);
  state.imageScrollTimer = setTimeout(hydrateImages, 350);
});
const baseImages = hydrateImages;
hydrateImages = async function () {
  const nodes = [...document.querySelectorAll('[data-img]')].filter(
    (n) =>
      !n.dataset.loaded &&
      n.getBoundingClientRect().bottom > 100 &&
      n.getBoundingClientRect().top < 1100,
  );
  let gen = imageGeneration;
  async function worker() {
    while (nodes.length && gen === imageGeneration) {
      let el = nodes.shift();
      if (el.dataset.loading) continue;
      el.dataset.loading = '1';
      let c = new AbortController();
      imageControllers.add(c);
      let timer = setTimeout(() => c.abort(), 10000);
      try {
        let r = await fetch(state.base + '/v/api/v1/sys/img' + el.dataset.img + '?w=400', {
          headers: { Authorization: state.token },
          signal: c.signal,
        });
        let blob = await r.blob();
        if (blob.type.startsWith('image/') && el.isConnected) {
          let u = URL.createObjectURL(blob);
          el.src = u;
          el.dataset.loaded = '1';
          el.onload = () => URL.revokeObjectURL(u);
        }
      } catch (e) {
      } finally {
        clearTimeout(timer);
        imageControllers.delete(c);
        delete el.dataset.loading;
      }
    }
  }
  worker();
  worker();
};
const thumbnailCache = new Map();
let thumbnailQueue = [],
  thumbnailActive = 0;
function useThumbnail(el, url) {
  if (el.isConnected) {
    el.src = url;
    el.dataset.loaded = '1';
  }
  delete el.dataset.loading;
}
function pumpThumbnails() {
  while (thumbnailActive < 2 && thumbnailQueue.length) {
    const job = thumbnailQueue.shift(),
      el = job.el;
    if (!el.isConnected) {
      delete el.dataset.loading;
      continue;
    }
    thumbnailActive++;
    const c = new AbortController();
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
        thumbnailCache.set(job.url, u);
        while (thumbnailCache.size > 64) {
          let oldest = thumbnailCache.keys().next().value;
          URL.revokeObjectURL(thumbnailCache.get(oldest));
          thumbnailCache.delete(oldest);
        }
        useThumbnail(el, u);
      })
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        imageControllers.delete(c);
        delete el.dataset.loading;
        thumbnailActive--;
        pumpThumbnails();
      });
  }
}
hydrateImages = function () {
  document.querySelectorAll('[data-img]').forEach((el) => {
    if (el.dataset.loaded || el.dataset.loading) return;
    let r = el.getBoundingClientRect();
    if (r.width === 0 || r.bottom < 100 || r.top > 1100) return;
    let url = state.base + '/v/api/v1/sys/img' + el.dataset.img + '?w=400',
      cached = thumbnailCache.get(url);
    if (cached) {
      useThumbnail(el, cached);
      return;
    }
    el.dataset.loading = '1';
    thumbnailQueue.push({ el, url });
  });
  pumpThumbnails();
};
window.fntv.api = api;
window.fntv.route = route;
window.fntv.detail = detail;
window.fntv.search = search;
route('home');
