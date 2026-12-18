'use strict';

const libraryItemTypes = ['Movie', 'TV', 'Video', 'Directory'];
const mediaItemCache = new Map();
function cachedMediaItem(guid) {
  const key = state.base + ':' + state.token + ':' + guid;
  const cached = mediaItemCache.get(key);
  if (cached && Date.now() - cached.at < 60000) return cached.promise;
  const entry = { at: Date.now(), promise: null };
  entry.promise = api('item/' + guid).catch((error) => {
    if (mediaItemCache.get(key) === entry) mediaItemCache.delete(key);
    throw error;
  });
  mediaItemCache.set(key, entry);
  while (mediaItemCache.size > 128) mediaItemCache.delete(mediaItemCache.keys().next().value);
  return entry.promise;
}
function historyCaption(item) {
  return item?.type === 'Episode' || item?.episode_number
    ? [
        item.season_number ? '第 ' + item.season_number + ' 季' : '',
        item.episode_number ? '第 ' + item.episode_number + ' 集' : '',
        item.title,
      ]
        .filter(Boolean)
        .join(' · ')
    : '继续观看';
}
async function historyCard(item) {
  const resumeTs = Number(item.ts ?? item.watched_ts ?? 0);
  if (item.type !== 'Episode')
    return {
      ...item,
      historyKey: (item.type === 'TV' ? 'tv:' : 'item:') + item.guid,
      resumeGuid:
        item.type === 'TV' ? item.play_item_guid || item.single_child_guid || '' : item.guid,
      resumeTs,
      resumeLabel: '继续观看',
    };
  let seriesGuid = item.tv_guid || '',
    series = null;
  try {
    if (!seriesGuid && item.parent_guid) {
      const parent = await cachedMediaItem(item.parent_guid);
      if (parent.type === 'TV') {
        series = parent;
        seriesGuid = parent.guid;
      } else if (parent.type === 'Season') seriesGuid = parent.parent_guid || '';
    }
    if (seriesGuid && !series) series = await cachedMediaItem(seriesGuid);
  } catch (error) {
    log('historyMetadataUnavailable', { message: error.message });
  }
  const guid = series?.guid || seriesGuid || item.parent_guid || item.guid;
  return {
    ...item,
    ...series,
    guid,
    type: 'TV',
    title: series?.title || item.tv_title || item.parent_title || '电视剧',
    tv_title: '',
    poster: series?.posters || series?.poster || item.poster,
    historyKey: 'tv:' + guid,
    resumeGuid: item.guid,
    resumeTs,
    ts: resumeTs,
    resumeLabel: historyCaption(item),
  };
}
async function historyCards(result, active = () => true) {
  const list = asList(result),
    cards = new Array(list.length);
  let next = 0;
  async function worker() {
    while (active() && next < list.length) {
      const index = next++;
      cards[index] = await historyCard(list[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, list.length) }, worker));
  const seen = new Set();
  return cards.filter((card) => {
    if (!card || seen.has(card.historyKey)) return false;
    seen.add(card.historyKey);
    return true;
  });
}
function wireHistoryCards(items, root = document) {
  root?.querySelectorAll('[data-item]').forEach(
    (button) =>
      (button.onclick = async () => {
        const item = items[Number(button.dataset.item)];
        if (!item) return;
        state.playReturnFocus = button;
        state.historyResumeRecord = item;
        try {
          let guid = item.resumeGuid,
            ts = item.resumeTs;
          if (!guid && item.type === 'TV') {
            const resume = await seriesResume(item.guid);
            guid = resume.guid;
            ts = resume.ts;
          }
          if (!guid) guid = item.guid;
          await play(guid, Number(ts) > 0 ? ts : undefined);
        } catch (error) {
          fail(error);
        }
      }),
  );
}
function updateHistoryResume(playback, position) {
  const item = state.historyResumeRecord,
    button = state.playReturnFocus;
  if (item && playback) {
    item.resumeGuid = playback.info.guid;
    item.resumeTs = position;
    item.ts = position;
    item.resumeLabel = historyCaption(playback.info.item || playback.info);
    const meta = button?.querySelector('.meta');
    if (meta) meta.textContent = item.resumeLabel + (position ? ' · ' + clock(position) : '');
  }
  state.historyResumeRecord = null;
}
