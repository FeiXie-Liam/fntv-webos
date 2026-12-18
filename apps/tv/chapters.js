'use strict';
function cancelChapterRead(p) {
  p?.chapterController?.abort();
}
function chapterDuration(p) {
  return (
    [video.duration, p.v.duration, p.file?.duration]
      .map(Number)
      .find((duration) => Number.isFinite(duration) && duration > 0) || 0
  );
}
function currentChapter(p, time = video.currentTime) {
  const duration = chapterDuration(p);
  return (p.chapters || []).findIndex(
    (entry) => entry.leaf && time >= entry.start && time < (entry.end ?? duration),
  );
}
async function loadChapters(p) {
  if (p.chapterMedia && p.chapterMedia !== p.v.media_guid)
    throw Error('正在切换媒体版本，请稍后重试');
  if (p.chapters) return p.chapters;
  if (p.chapterPending) return p.chapterPending;
  const media = p.v.media_guid,
    controller = new AbortController();
  p.chapterController = controller;
  const timer = setTimeout(() => controller.abort(), 17000);
  const pending = (async () => {
    await configureRelay();
    if (controller.signal.aborted || state.play !== p || p.v.media_guid !== media)
      throw Error('章节读取已取消');
    const response = await fetch(mediaUrl('/local/chapters?media=' + encodeURIComponent(media)), {
      signal: controller.signal,
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || '章节读取失败');
    if (controller.signal.aborted || state.play !== p || p.v.media_guid !== media)
      throw Error('章节读取已取消');
    if (!Array.isArray(result.chapters) || result.chapters.length > 512)
      throw Error('章节响应无效');
    const duration = chapterDuration(p);
    if (
      result.chapters.some(
        (entry) =>
          !Number.isFinite(entry.start) ||
          entry.start < 0 ||
          typeof entry.title !== 'string' ||
          entry.title.length > 240 ||
          !Number.isInteger(entry.depth) ||
          entry.depth < 0 ||
          entry.depth > 8 ||
          (entry.end !== null && (!Number.isFinite(entry.end) || entry.end <= entry.start)),
      )
    )
      throw Error('章节时间或标题无效');
    p.chapters = result.chapters.filter((entry) => !duration || entry.start < duration);
    p.chapterFormat = result.format;
    p.chapterAutoFailed = false;
    return p.chapters;
  })();
  p.chapterPending = pending;
  try {
    return await pending;
  } finally {
    clearTimeout(timer);
    if (p.chapterPending === pending) {
      p.chapterPending = null;
      p.chapterController = null;
    }
  }
}
async function jumpChapter(p, index) {
  if (state.play !== p || !p.chapters?.[index]) return;
  p.chapterHandled.add(index);
  const target = p.chapters[index].start;
  closePanel();
  await seekViewing(target);
}
function chapterKind(entry, duration) {
  if (!entry.leaf || !(duration > 0)) return '';
  const title = entry.title.trim(),
    end = entry.end ?? duration;
  if (end <= entry.start || end - entry.start > 300) return '';
  if (
    /^(?:op\s*\d*|intro|opening(?:\s+(?:credits|theme))?|片头(?:曲)?|オープニング)$/i.test(title) &&
    entry.start < Math.min(600, duration * 0.3) &&
    end < duration * 0.4
  )
    return 'intro';
  if (
    /^(?:ed\s*\d*|outro|ending(?:\s+(?:credits|theme))?|credits|end\s+credits|片尾(?:曲)?|エンディング)$/i.test(
      title,
    ) &&
    entry.start >= duration * 0.65
  )
    return 'outro';
  return '';
}
function tickChapters() {
  const p = state.play;
  if (
    !p?.skip?.chapters ||
    !p.loaded ||
    (p.chapterMedia && p.chapterMedia !== p.v.media_guid) ||
    video.paused ||
    video.seeking ||
    state.seekPreview ||
    state.seekOperation ||
    p.chapterJumping
  )
    return;
  if (!p.chapters) {
    if (!p.chapterAutoFailed && !p.chapterPending) {
      const media = p.v.media_guid;
      loadChapters(p).catch((error) => {
        if (state.play !== p || p.v.media_guid !== media) return;
        p.chapterAutoFailed = true;
        if (error.name !== 'AbortError') notify('章节自动跳过不可用，可在章节菜单重试');
      });
    }
    return;
  }
  const index = currentChapter(p);
  if (index < 0 || p.chapterHandled.has(index)) return;
  const entry = p.chapters[index],
    kind = chapterKind(entry, chapterDuration(p));
  // Existing explicit time rules take precedence over metadata inference.
  if (!kind || (p.skip.enabled && (kind === 'intro' ? p.skip.intro > 0 : p.skip.outro > 0))) return;
  if (kind === 'intro') {
    if (p.explicitRestart) return;
    p.chapterHandled.add(index);
    p.chapterJumping = true;
    seekViewing(entry.end)
      .then(() => {
        if (state.play === p) notify('已按章节跳过片头');
      })
      .catch((error) => {
        if (state.play === p) fail(error);
      })
      .finally(() => {
        p.chapterJumping = false;
      });
  } else if (autoNext && p.info.type === 'Episode' && !p.outroHandled) {
    p.chapterHandled.add(index);
    p.chapterJumping = true;
    adjacentEpisode(1)
      .then((next) => {
        if (
          state.play !== p ||
          !p.skip.chapters ||
          !next ||
          !autoNext ||
          video.paused ||
          currentChapter(p) !== index
        )
          return;
        p.outroHandled = true;
        p.completed = true;
        return changeEpisode(1);
      })
      .catch((error) => {
        if (state.play === p) fail(error);
      })
      .finally(() => {
        p.chapterJumping = false;
      });
  }
}
function chapterPanel() {
  const p = state.play;
  if (!p) return;
  panel('影片章节', '<p class="help">正在读取片源章节…</p>');
  const host = dialog.querySelector('.panelBody');
  p.chapterPanel = host;
  const show = async () => {
    try {
      const list = await loadChapters(p);
      if (!host.isConnected || state.play !== p) return;
      const current = currentChapter(p);
      host.innerHTML =
        '<p class="help">按原片时间跳转，保留暂停状态。仅明确命名的短片头 / 片尾参与自动跳过；末集保留片尾。</p>' +
        '<button id="chapterAuto" class="panelFullBtn' +
        (p.skip.chapters ? ' primary' : '') +
        '">章节自动跳过：' +
        (p.skip.chapters ? '开' : '关') +
        '</button>' +
        (list.length
          ? list
              .map(
                (entry, index) =>
                  '<button class="choice chapterChoice" data-chapter="' +
                  index +
                  '" aria-current="' +
                  (index === current) +
                  '"><span>' +
                  esc(clock(entry.start)) +
                  '</span><span style="padding-left:' +
                  Math.min(48, entry.depth * 16) +
                  'px">' +
                  esc(entry.title) +
                  '</span></button>',
              )
              .join('')
          : '<p>此文件没有可读取的章节，可使用观影设置中的片头 / 片尾时间设置。</p>');
      $('#chapterAuto').onclick = () => {
        p.skip.chapters = !p.skip.chapters;
        storeViewing(skipKey(p), p.skip);
        $('#chapterAuto').textContent = '章节自动跳过：' + (p.skip.chapters ? '开' : '关');
        $('#chapterAuto').classList.toggle('primary', !!p.skip.chapters);
      };
      host.querySelectorAll('[data-chapter]').forEach((button) => {
        button.onclick = () =>
          jumpChapter(p, Number(button.dataset.chapter)).catch((error) => {
            if (state.play === p) fail(error);
          });
      });
      focusPanelSelection();
    } catch (error) {
      if (!host.isConnected || state.play !== p) return;
      host.innerHTML =
        '<p class="help">' +
        esc(error.name === 'AbortError' ? '章节读取已取消或超时' : error.message) +
        '</p><button id="retryChapters">重新读取章节</button>';
      $('#retryChapters').onclick = () => chapterPanel();
      focusPanelSelection();
    }
  };
  show();
}
const prepareBeforeChapters = prepareViewing;
prepareViewing = function (p) {
  cancelChapterRead(state.play);
  prepareBeforeChapters(p);
  p.chapters = null;
  p.chapterHandled = new Set();
};
const playBeforeChapters = play;
play = async function (...args) {
  cancelChapterRead(state.play);
  return playBeforeChapters(...args);
};
const viewingBeforeChapters = viewingPanel;
viewingPanel = function () {
  viewingBeforeChapters();
  if (!state.play) return;
  const button = document.createElement('button');
  button.id = 'chapterSettings';
  button.textContent = '影片章节';
  button.onclick = chapterPanel;
  (dialog.querySelector('#viewingActions') || dialog.querySelector('.panelBody')).appendChild(
    button,
  );
};
const closeBeforeChapters = closePanel;
closePanel = function () {
  const p = state.play;
  if (p?.chapterPanel?.isConnected && !p.skip.chapters) cancelChapterRead(p);
  return closeBeforeChapters();
};
const loadBeforeChapters = loadPlayback;
loadPlayback = async function (resume) {
  const p = state.play;
  const media = p && selectedStreams(p).v.media_guid;
  if (p && p.chapterMedia !== media) {
    cancelChapterRead(p);
    p.chapters = null;
    p.chapterPending = null;
    p.chapterHandled = new Set();
    p.chapterAutoFailed = false;
    p.chapterMedia = media;
  }
  return loadBeforeChapters(resume);
};
const stopBeforeChapters = stop;
stop = async function () {
  cancelChapterRead(state.play);
  return stopBeforeChapters();
};
viewingVideo.addEventListener('timeupdate', tickChapters);
viewingVideo.addEventListener('playing', tickChapters);
viewingButton.onclick = () => viewingPanel();
$('#stop').onclick = () => stop();
Object.assign(window.fntv, { chapterPanel, viewingPanel, play, stop });
