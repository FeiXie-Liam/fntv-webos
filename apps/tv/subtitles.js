'use strict';
// Remember only successfully loaded subtitles; failed selections retain the last working track.
let subtitleRequest = 0;
let embeddedSubtitle = null,
  embeddedBusy = false;
const subtitleControllers = new Set();
function subtitleBelongsToMedia(track, p) {
  // stream/list 已由 NAS 按账号和影片授权。外挂允许用户跨该影片的版本手工选择；
  // 内嵌轨道的 index 则必须属于当前容器，不能跨版本读取。
  return !!track.is_external || subtitleMatchesMedia(track, p);
}
function subtitleMatchesMedia(track, p) {
  return track.media_guid ? track.media_guid === p.v.media_guid : !!track.is_external;
}
function subtitleStorageKey(p) {
  return typeof viewingKey === 'function'
    ? viewingKey('subtitle.' + p.info.guid)
    : 'fntv.sub.' + p.info.guid;
}
function cancelSubtitleReads() {
  subtitleRequest++;
  subtitleControllers.forEach((c) => c.abort());
  subtitleControllers.clear();
  embeddedSubtitle = null;
  subtitleCues = [];
  if (typeof clearBitmapSubtitles === 'function') clearBitmapSubtitles();
  if (typeof clearAssSubtitles === 'function') clearAssSubtitles();
  lastSubtitleText = null;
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
    const path =
      track.is_external && track.is_bitmap
        ? '/local/subtitle-bitmap?subtitle=' + encodeURIComponent(track.guid)
        : '/local/subtitles?media=' +
          encodeURIComponent(track.media_guid) +
          '&track=' +
          track.index;
    const url = mediaUrl(path + '&time=' + Math.max(0, time));
    const response = await fetch(url, { signal: controller.signal });
    const result = await response.json();
    if (!response.ok) {
      const message = result.error || '内嵌字幕读取失败';
      throw Error(
        track.is_bitmap && typeof bitmapSubtitleError === 'function'
          ? bitmapSubtitleError(message)
          : message,
      );
    }
    return result;
  } finally {
    clearTimeout(timer);
    subtitleControllers.delete(controller);
    if (signal) signal.removeEventListener('abort', abort);
  }
}
async function prepareSubtitleResult(result, signal, track, p = state.play) {
  if (
    !result ||
    !Number.isFinite(result.windowStart) ||
    !Number.isFinite(result.windowEnd) ||
    result.windowEnd < result.windowStart
  )
    throw Error('字幕读取窗口无效');
  if (result.bitmapFrames) {
    if (typeof prepareBitmapSubtitles !== 'function') throw Error('图形字幕模块未加载');
    await prepareBitmapSubtitles(result.bitmapFrames, signal);
  } else if (!Array.isArray(result.cues)) throw Error('字幕时间轴数据无效');
  if (
    result.assHeader &&
    typeof prepareAssSubtitles === 'function' &&
    !(typeof viewingPrefs === 'object' && viewingPrefs.assStyle === 'text')
  ) {
    const content = embeddedAssDocument(result);
    if (content) result.assPrepared = await prepareAssSubtitles(content, track, p, signal);
  }
  return result;
}
function commitSubtitleResult(result) {
  if (result.assPrepared) {
    if (typeof clearBitmapSubtitles === 'function') clearBitmapSubtitles();
    commitAssSubtitles(result.assPrepared);
    subtitleCues = [];
  } else if (result.bitmapFrames) {
    if (typeof clearAssSubtitles === 'function') clearAssSubtitles();
    bitmapSubtitleFrames = result.bitmapFrames;
    subtitleCues = [];
  } else {
    if (typeof clearAssSubtitles === 'function') clearAssSubtitles();
    if (typeof clearBitmapSubtitles === 'function') clearBitmapSubtitles();
    subtitleCues = result.cues;
  }
}
function rememberSubtitle(p, guid) {
  p.currentSubtitle = guid;
  try {
    localStorage.setItem(subtitleStorageKey(p), guid);
  } catch (error) {
    log('subtitlePreferenceStorageError', error.message);
  }
}
async function readSubtitleText(response, signal) {
  const limit = 8 * 1024 * 1024;
  if (Number(response.headers?.get('content-length')) > limit)
    throw Error('文本字幕超过电视处理上限（8 MiB）');
  if (!response.body?.getReader) {
    const text =
      typeof decodeSubtitle === 'function'
        ? decodeSubtitle(await response.arrayBuffer())
        : await response.text();
    if (text.length > limit) throw Error('文本字幕超过电视处理上限（8 MiB）');
    return text;
  }
  const reader = response.body.getReader(),
    chunks = [];
  let size = 0;
  const abort = () => reader.cancel().catch(() => {});
  signal?.addEventListener('abort', abort, { once: true });
  try {
    while (true) {
      if (signal?.aborted) throw new DOMException('字幕读取已取消', 'AbortError');
      const result = await reader.read();
      if (result.done) break;
      size += result.value.length;
      if (size > limit) throw Error('文本字幕超过电视处理上限（8 MiB）');
      chunks.push(result.value);
    }
    if (signal?.aborted) throw new DOMException('字幕读取已取消', 'AbortError');
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.length;
    }
    return typeof decodeSubtitle === 'function'
      ? decodeSubtitle(bytes.buffer)
      : new TextDecoder().decode(bytes);
  } finally {
    signal?.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
  }
}
async function refreshEmbeddedSubtitle() {
  const active = embeddedSubtitle,
    p = state.play;
  if (!active || embeddedBusy || !p || p.subtitleGuid !== active.track.guid) return;
  const time = Math.max(0, video.currentTime - subtitleOffset);
  if (time >= active.start && time < active.end - 2) return;
  if (active.retryAt && Date.now() < active.retryAt) return;
  embeddedBusy = true;
  const controller = new AbortController(),
    timeout = setTimeout(() => controller.abort(), 15000);
  let preparedAss = null;
  subtitleControllers.add(controller);
  try {
    const result = await readEmbedded(active.track, time, controller.signal);
    await prepareSubtitleResult(result, controller.signal, active.track, p);
    preparedAss = result.assPrepared;
    if (embeddedSubtitle !== active || state.play !== p) return;
    commitSubtitleResult(result);
    active.start = result.windowStart;
    active.end = result.windowEnd;
    renderSubtitles();
  } catch (e) {
    if (embeddedSubtitle === active) active.retryAt = Date.now() + 5000;
    if (e.name !== 'AbortError' && embeddedSubtitle === active)
      log('embeddedSubtitleError', e.message);
  } finally {
    if (preparedAss && typeof discardAssPrepared === 'function') discardAssPrepared(preparedAss);
    clearTimeout(timeout);
    subtitleControllers.delete(controller);
    embeddedBusy = false;
  }
}
setInterval(refreshEmbeddedSubtitle, 1000);
function preferredSubtitle(p) {
  if (p.initialSubtitle) return p.initialSubtitle;
  if (
    p.currentSubtitle === '_no_display_' ||
    (p.currentSubtitle &&
      p.streams.subtitle_streams.some(
        (s) => s.guid === p.currentSubtitle && subtitleBelongsToMedia(s, p),
      ))
  )
    return p.currentSubtitle;
  if (typeof chooseSubtitle === 'function') return chooseSubtitle(p);
  const list = p.streams.subtitle_streams.filter(
      (s) =>
        subtitleBelongsToMedia(s, p) &&
        (typeof supportsSubtitleTrack === 'function' ? supportsSubtitleTrack(s) : !s.is_bitmap),
    ),
    saved = localStorage.getItem(subtitleStorageKey(p));
  if (saved === '_no_display_') return saved;
  if (list.some((s) => s.guid === saved)) return saved;
  let chinese = list.filter(
    (s) =>
      subtitleMatchesMedia(s, p) && s.is_external && /^(zh|zho|chi|cmn)/i.test(s.language || ''),
  );
  return (
    (chinese.find((s) => /cmn|mandarin/i.test(s.title || '')) || chinese[0])?.guid ||
    (list.some((s) => s.guid === p.subtitleGuid) ? p.subtitleGuid : '_no_display_')
  );
}
loadSubtitle = async function (guid, automatic = false) {
  const p = state.play;
  if (!p) return false;
  delete p.initialSubtitle;
  const request = ++subtitleRequest,
    generation = state.generation;
  subtitleControllers.forEach((c) => c.abort());
  subtitleControllers.clear();
  if (guid === '_no_display_') {
    embeddedSubtitle = null;
    p.subtitleGuid = guid;
    subtitleCues = [];
    lastSubtitleText = null;
    if (typeof clearBitmapSubtitles === 'function') clearBitmapSubtitles();
    if (typeof clearAssSubtitles === 'function') clearAssSubtitles();
    $('#subtitles').textContent = '';
    rememberSubtitle(p, guid);
    return true;
  }
  let track = p.streams.subtitle_streams.find((s) => s.guid === guid);
  if (track && !subtitleBelongsToMedia(track, p)) {
    if (!automatic) notify('该字幕属于其他媒体版本，请先选择对应片源');
    return false;
  }
  if (
    !track ||
    (track.is_bitmap &&
      !(typeof supportsSubtitleTrack === 'function' && supportsSubtitleTrack(track)))
  ) {
    if (!automatic) notify('请选择文本或 PGS 字幕；当前图形字幕格式尚不支持');
    return false;
  }
  const controller = new AbortController(),
    timeout = setTimeout(() => controller.abort(), 15000);
  let preparedAss = null;
  subtitleControllers.add(controller);
  try {
    if (!track.is_external || track.is_bitmap) {
      const result = await readEmbedded(
        track,
        Math.max(0, (video.currentTime || p.start || 0) - subtitleOffset),
        controller.signal,
      );
      await prepareSubtitleResult(result, controller.signal, track, p);
      preparedAss = result.assPrepared;
      if (request !== subtitleRequest || generation !== state.generation || state.play !== p)
        return false;
      embeddedSubtitle = { track, start: result.windowStart, end: result.windowEnd };
      commitSubtitleResult(result);
      p.subtitleGuid = guid;
      rememberSubtitle(p, guid);
      renderSubtitles();
      log('subtitleLoaded', {
        guid,
        count: result.cues?.length || result.bitmapFrames?.length || 0,
        embedded: !track.is_external,
        bitmap: !!track.is_bitmap,
      });
      return true;
    }
    const r = await fetch(mediaUrl('/v/api/v1/subtitle/dl/' + guid), { signal: controller.signal });
    if (!r.ok)
      throw Error(
        r.status === 404
          ? '该内嵌字幕尚未提供可下载文件，请选择外挂中文字幕'
          : '字幕下载失败（HTTP ' + r.status + '）',
      );
    const text = await readSubtitleText(r, controller.signal);
    let cues = parseSubtitles(text.replace(/^\uFEFF/, ''));
    if (
      typeof prepareAssSubtitles === 'function' &&
      hasAssDocument(text) &&
      !(typeof viewingPrefs === 'object' && viewingPrefs.assStyle === 'text')
    )
      preparedAss = await prepareAssSubtitles(text, track, p, controller.signal);
    if (!cues.length && !preparedAss) throw Error('字幕文件没有可识别的时间轴');
    if (request !== subtitleRequest || generation !== state.generation || state.play !== p)
      return false;
    embeddedSubtitle = null;
    if (typeof clearBitmapSubtitles === 'function') clearBitmapSubtitles();
    if (preparedAss) {
      commitAssSubtitles(preparedAss);
      subtitleCues = [];
    } else {
      if (typeof clearAssSubtitles === 'function') clearAssSubtitles();
      subtitleCues = cues;
    }
    p.subtitleGuid = guid;
    rememberSubtitle(p, guid);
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
    if (preparedAss && typeof discardAssPrepared === 'function') discardAssPrepared(preparedAss);
    controller.abort();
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
