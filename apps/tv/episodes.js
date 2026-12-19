'use strict';
// Shared, bounded episode browser for detail pages and the player.
const episodeCache = new Map();
const asList = (r) => (Array.isArray(r) ? r : r?.list || []);
function episodeCacheKey(guid) {
  return state.base + ':' + state.token + ':' + guid;
}
async function seasonEpisodes(guid) {
  const key = episodeCacheKey(guid);
  const cached = episodeCache.get(key);
  if (cached && Date.now() - cached.at < 30000) return cached.list;
  const list = asList(await api('episode/list/' + guid)).sort(
    (a, b) => Number(a.episode_number) - Number(b.episode_number),
  );
  episodeCache.set(key, { at: Date.now(), list });
  while (episodeCache.size > 32) episodeCache.delete(episodeCache.keys().next().value);
  return list;
}
// Un-scraped folders have no TV/Season/Episode records. Treat their direct
// playable children as an ordered episode sequence so the player can offer
// the same next/previous and selection controls as a scraped series.
async function folderEpisodes(guid) {
  const key = episodeCacheKey('folder:' + guid);
  const cached = episodeCache.get(key);
  if (cached && Date.now() - cached.at < 30000) return cached.list;
  const data = await api('item/list', {
    parent_guid: guid,
    page: 1,
    page_size: 200,
    sort_column: 'title',
    sort_type: 'ASC',
  });
  const list = asList(data)
    .filter((item) => item && item.type !== 'Directory' && item.guid)
    .map((item, index) => ({
      ...item,
      episode_number: item.episode_number ?? index + 1,
      title: item.title || item.name || '未命名视频',
    }));
  episodeCache.set(key, { at: Date.now(), list });
  while (episodeCache.size > 32) episodeCache.delete(episodeCache.keys().next().value);
  return list;
}
function historyKey(guid) {
  return typeof viewingKey === 'function'
    ? viewingKey('history.' + guid)
    : 'fntv.history.' + state.base + '.' + guid;
}
function readLocalHistory(guid) {
  try {
    return JSON.parse(localStorage.getItem(historyKey(guid)) || 'null');
  } catch (e) {
    return null;
  }
}
async function seriesResume(guid) {
  try {
    return await api('play/info', {
      item_guid: guid,
      media_guid: '',
      video_guid: '',
      audio_guid: '',
      subtitle_guid: '',
    });
  } catch (e) {
    const local = readLocalHistory(guid);
    if (local) return local;
    throw e;
  }
}
function episodeLabel(ep) {
  return '第 ' + ep.episode_number + ' 集';
}
function createEpisodeNavigator(host, options) {
  let generation = 0,
    disposed = false,
    episodes = [],
    seasonGuid = options.seasonGuid || options.seasons[0]?.guid,
    selected = options.selectedGuid || '',
    group = 0;
  const size = 30,
    seasons = options.seasons || [],
    loadEpisodes = options.loadEpisodes || seasonEpisodes;
  function valid() {
    return !disposed && host.isConnected;
  }
  function focusEpisode(guid) {
    const target =
      [...host.querySelectorAll('[data-episode-guid]')].find(
        (b) => b.dataset.episodeGuid === guid,
      ) || host.querySelector('[data-episode-guid]');
    if (target) {
      if (typeof focusNoScroll === 'function') focusNoScroll(target);
      else target.focus();
      if (host.closest?.('#main') && typeof scrollFocusIntoView === 'function')
        scrollFocusIntoView(target);
      else if (typeof scrollPanelTarget === 'function') scrollPanelTarget(target);
      else target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      hydrateImages(host);
    }
  }
  function episodeCardHtml(ep) {
    const isCurrent = ep.guid === selected,
      badgeText = isCurrent
        ? options.current
          ? '正在播放'
          : '上次观看'
        : ep.watched
          ? '已看'
          : ep.ts
            ? '看到 ' + clock(ep.ts)
            : '未观看',
      badgeHtml = isCurrent
        ? '<span class="episodeBadge isCurrent">' +
          esc(options.current ? '正在播放' : '上次观看') +
          '</span>'
        : ep.watched
          ? '<span class="episodeBadge isWatched">已看</span>'
          : ep.ts
            ? '<span class="episodeBadge isResume">' + esc(clock(ep.ts)) + '</span>'
            : '',
      dur = Number(ep.duration || ep.runtime || 0),
      pct = ep.watched
        ? 100
        : dur > 0 && ep.ts > 0
          ? Math.min(100, Math.max(4, Math.round((ep.ts / dur) * 100)))
          : ep.ts > 0
            ? 35
            : 0,
      progressHtml =
        pct > 0
          ? '<div class="cardProgress"><div class="cardProgressBar" style="width:' +
            pct +
            '%"></div></div>'
          : '';
    return (
      '<button class="episodeCard ' +
      (isCurrent ? 'selected' : '') +
      '" data-episode-guid="' +
      esc(ep.guid) +
      '" ' +
      (isCurrent ? 'aria-current="true"' : '') +
      '><div class="episodeThumb">' +
      image(ep.poster || ep.still_path || ep.posters, 320) +
      '</div>' +
      badgeHtml +
      '<div class="episodeOverlay"><b class="episodeTitle">' +
      esc(episodeLabel(ep) + (ep.title ? ' · ' + ep.title : '')) +
      '</b><span class="episodeMeta">' +
      esc(badgeText) +
      '</span>' +
      progressHtml +
      '</div></button>'
    );
  }
  let renderedSeasonKey = '';
  function updateGroupList(focus = false) {
    if (!valid()) return;
    const episodesEl = host.querySelector('.episodes');
    if (!episodesEl) return;
    const visible = episodes.slice(group * size, (group + 1) * size);
    episodesEl.innerHTML = visible.map(episodeCardHtml).join('');
    host.querySelectorAll('[data-group]').forEach((b) => {
      const active = Number(b.dataset.group) === group;
      b.classList.toggle('selected', active);
      b.setAttribute('aria-pressed', String(active));
    });
    if (typeof requestAnimationFrame === 'function')
      requestAnimationFrame(() => valid() && hydrateImages(host));
    else setTimeout(() => valid() && hydrateImages(host), 0);
    if (focus) focusEpisode(selected);
    options.afterRender?.();
  }
  function render(focus = false) {
    if (!valid()) return;
    const seasonKey = seasonGuid + '|' + episodes.length + '|' + selected;
    if (renderedSeasonKey === seasonKey && host.querySelector('.episodes')) {
      updateGroupList(focus);
      return;
    }
    renderedSeasonKey = seasonKey;
    const groups = Math.ceil(episodes.length / size),
      visible = episodes.slice(group * size, (group + 1) * size);
    host.innerHTML =
      '<div class="episodeNavigationHeader"><div class="episodeToolbar"><label>季 <select data-season>' +
      seasons
        .map(
          (s) =>
            '<option value="' +
            esc(s.guid) +
            '" ' +
            (s.guid === seasonGuid ? 'selected' : '') +
            '>' +
            esc(s.title || '第 ' + s.season_number + ' 季') +
            '</option>',
        )
        .join('') +
      '</select></label><span class="muted">共 ' +
      episodes.length +
      ' 集</span><button data-locate>' +
      esc(options.current ? '定位正在播放' : '定位历史集') +
      '</button><form data-jump-form><label>跳至 <input data-jump type="number" inputmode="numeric" min="0" aria-label="集数"> 集</label><button type="submit">确定</button></form></div>' +
      (groups > 1
        ? '<div class="episodeGroups" aria-label="集数分组">' +
          Array.from(
            { length: groups },
            (_, i) =>
              '<button data-group="' +
              i +
              '" aria-pressed="' +
              (group === i) +
              '" class="' +
              (group === i ? 'selected' : '') +
              '">' +
              esc(
                episodes[i * size].episode_number +
                  '–' +
                  episodes[Math.min(episodes.length - 1, (i + 1) * size - 1)].episode_number,
              ) +
              '</button>',
          ).join('') +
          '</div>'
        : '') +
      '</div><div class="episodes">' +
      visible.map(episodeCardHtml).join('') +
      '</div>' +
      (episodes.length ? '' : '<p class="empty">暂无可播放剧集</p>');
    host.querySelector('[data-season]').onchange = (e) => load(e.target.value, true).catch(fail);
    host.querySelectorAll('[data-group]').forEach(
      (b) =>
        (b.onclick = () => {
          group = Number(b.dataset.group);
          updateGroupList();
          const btn = host.querySelector('[data-group="' + group + '"]');
          if (typeof focusNoScroll === 'function') focusNoScroll(btn);
          else btn?.focus();
        }),
    );
    host.querySelector('.episodes').onclick = (e) => {
      const btn = e.target.closest?.('[data-episode-guid]');
      if (!btn) return;
      const ep = episodes.find((x) => x.guid === btn.dataset.episodeGuid);
      if (ep) options.onPlay(ep);
    };
    host.querySelector('[data-locate]').disabled = !selected;
    host.querySelector('[data-locate]').onclick = async () => {
      if (options.seasonGuid !== seasonGuid) await load(options.seasonGuid, false);
      const i = episodes.findIndex((e) => e.guid === selected);
      if (i >= 0) {
        group = Math.floor(i / size);
        render();
        focusEpisode(selected);
      }
    };
    host.querySelector('[data-jump-form]').onsubmit = (e) => {
      e.preventDefault();
      const number = Number(host.querySelector('[data-jump]').value),
        i = episodes.findIndex((x) => Number(x.episode_number) === number);
      if (i < 0) {
        notify('当前季没有第 ' + number + ' 集');
        host.querySelector('[data-jump]').focus();
        return;
      }
      group = Math.floor(i / size);
      render();
      focusEpisode(episodes[i].guid);
    };
    hydrateImages(host);
    if (focus) focusEpisode(selected);
    options.afterRender?.();
  }
  async function load(guid, focus = false) {
    const request = ++generation;
    seasonGuid = guid;
    if (!guid) {
      render();
      return;
    }
    const cached = episodeCache.get(episodeCacheKey(guid));
    if (!cached || Date.now() - cached.at >= 30000) {
      renderedSeasonKey = '';
      host.innerHTML = '<p class="empty">正在加载剧集…</p>';
    }
    const list = await loadEpisodes(guid);
    if (request !== generation || !valid()) return;
    episodes = list;
    const i = episodes.findIndex((e) => e.guid === selected);
    group = i >= 0 ? Math.floor(i / size) : 0;
    render(focus);
  }
  return {
    ready: load(seasonGuid, !!options.focus),
    dispose() {
      disposed = true;
      generation++;
    },
    select(guid, parent) {
      selected = guid;
      options.selectedGuid = guid;
      options.seasonGuid = parent || seasonGuid;
      if (parent && parent !== seasonGuid) return load(parent, true);
      const i = episodes.findIndex((e) => e.guid === guid);
      if (i >= 0) group = Math.floor(i / size);
      render(true);
    },
    get episodes() {
      return episodes;
    },
    get seasonGuid() {
      return seasonGuid;
    },
  };
}
