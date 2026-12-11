'use strict';
// Remember only successfully loaded subtitles; failed selections retain the last working track.
let subtitleRequest = 0;
let embeddedSubtitle = null,
  embeddedBusy = false;
const subtitleControllers = new Set();
function cancelSubtitleReads() {
  subtitleRequest++;
  subtitleControllers.forEach((c) => c.abort());
  subtitleControllers.clear();
  embeddedSubtitle = null;
  subtitleCues = [];
  $('#subtitles').textContent = '';
}
async function readEmbedded(track, time, signal) {
  const controller = new AbortController();
  subtitleControllers.add(controller);
  const abort = () => controller.abort();
  if (signal) {
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  }
  const timer = setTimeout(abort, 15000);
  try {
    const url = mediaUrl(
      '/local/subtitles?media=' +
        encodeURIComponent(track.media_guid) +
        '&track=' +
        track.index +
        '&time=' +
        Math.max(0, time),
    );
    const response = await fetch(url, { signal: controller.signal });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || '内嵌字幕读取失败');
    return result;
  } finally {
    clearTimeout(timer);
    subtitleControllers.delete(controller);
    if (signal) signal.removeEventListener('abort', abort);
  }
}
setInterval(async () => {
  const active = embeddedSubtitle,
    p = state.play;
  if (!active || embeddedBusy || !p || p.subtitleGuid !== active.track.guid || video.paused) return;
  const time = video.currentTime;
  if (time >= active.start && time < active.end - 2) return;
  embeddedBusy = true;
  try {
    const result = await readEmbedded(active.track, time);
    if (embeddedSubtitle !== active || state.play !== p) return;
    subtitleCues = result.cues;
    active.start = result.windowStart;
    active.end = result.windowEnd;
    renderSubtitles();
  } catch (e) {
    if (e.name !== 'AbortError' && embeddedSubtitle === active)
      log('embeddedSubtitleError', e.message);
  } finally {
    embeddedBusy = false;
  }
}, 1000);
function preferredSubtitle(p) {
  const list = p.streams.subtitle_streams.filter((s) => !s.is_bitmap),
    saved = localStorage.getItem('fntv.sub.' + p.info.guid);
  if (saved === '_no_display_') return saved;
  if (list.some((s) => s.guid === saved)) return saved;
  let chinese = list.filter((s) => s.is_external && /^(zh|zho|chi|cmn)/i.test(s.language || ''));
  return (
    (chinese.find((s) => /cmn|mandarin/i.test(s.title || '')) || chinese[0])?.guid ||
    p.subtitleGuid ||
    '_no_display_'
  );
}
loadSubtitle = async function (guid, automatic = false) {
  const p = state.play;
  if (!p) return false;
  const request = ++subtitleRequest,
    generation = state.generation;
  if (guid === '_no_display_') {
    subtitleControllers.forEach((c) => c.abort());
    subtitleControllers.clear();
    embeddedSubtitle = null;
    p.subtitleGuid = guid;
    subtitleCues = [];
    $('#subtitles').textContent = '';
    localStorage.setItem('fntv.sub.' + p.info.guid, guid);
    return true;
  }
  let track = p.streams.subtitle_streams.find((s) => s.guid === guid);
  if (!track || track.is_bitmap) {
    if (!automatic) notify('请选择可用的文本字幕');
    return false;
  }
  const controller = new AbortController(),
    timeout = setTimeout(() => controller.abort(), 15000);
  subtitleControllers.add(controller);
  try {
    if (!track.is_external) {
      const result = await readEmbedded(
        track,
        video.currentTime || p.start || 0,
        controller.signal,
      );
      if (request !== subtitleRequest || generation !== state.generation || state.play !== p)
        return false;
      embeddedSubtitle = { track, start: result.windowStart, end: result.windowEnd };
      subtitleCues = result.cues;
      p.subtitleGuid = guid;
      localStorage.setItem('fntv.sub.' + p.info.guid, guid);
      renderSubtitles();
      log('subtitleLoaded', { guid, count: result.cues.length, embedded: true });
      return true;
    }
    const r = await fetch(mediaUrl('/v/api/v1/subtitle/dl/' + guid), { signal: controller.signal });
    if (!r.ok)
      throw Error(
        r.status === 404
          ? '该内嵌字幕尚未提供可下载文件，请选择外挂中文字幕'
          : '字幕下载失败（HTTP ' + r.status + '）',
      );
    const text = await r.text();
    let cues = parseSubtitles(text.replace(/^\uFEFF/, ''));
    if (!cues.length) throw Error('字幕文件没有可识别的时间轴');
    if (request !== subtitleRequest || generation !== state.generation || state.play !== p)
      return false;
    embeddedSubtitle = null;
    subtitleCues = cues;
    p.subtitleGuid = guid;
    localStorage.setItem('fntv.sub.' + p.info.guid, guid);
    renderSubtitles();
    log('subtitleLoaded', { guid, count: cues.length, external: !!track.is_external });
    return true;
  } catch (e) {
    if (request !== subtitleRequest || state.play !== p) return false;
    log('subtitleError', { guid, message: e.message });
    if (!automatic)
      notify(e.name === 'AbortError' ? '字幕加载超时，已保留原字幕' : e.message + '；已保留原字幕');
    return false;
  } finally {
    clearTimeout(timeout);
    subtitleControllers.delete(controller);
  }
};
const playBeforeSubtitleFix = play;
// Preference is applied within loadPlayback so it also survives audio/mode changes.
const loadBeforeSubtitleFix = loadPlayback;
loadPlayback = async function (resume) {
  if (state.play) state.play.subtitleGuid = preferredSubtitle(state.play);
  return loadBeforeSubtitleFix(resume);
};
Object.assign(window.fntv, { loadPlayback, loadSubtitle, preferredSubtitle });
const cleanupBeforeSubtitles = cleanupVideo;
cleanupVideo = function () {
  cancelSubtitleReads();
  cleanupBeforeSubtitles();
};
