'use strict';
// NAS protocols are independent of rendering; only a successfully loaded track replaces the old one.
let subtitleLibraryRequest = null;
const subtitleLibraryLanguages = [
  ['zh-CN', '简体中文'],
  ['zh-TW', '繁体中文'],
  ['en', '英语'],
  ['ja', '日语'],
];
function cancelSubtitleLibrary() {
  subtitleLibraryRequest?.controller.abort();
  subtitleLibraryRequest = null;
}
function beginSubtitleLibrary(p = state.play) {
  cancelSubtitleLibrary();
  if (!p?.v?.media_guid || !p.info?.guid) throw Error('当前媒体信息不完整，请重新打开影片');
  const operation = {
    p,
    media: p.v.media_guid,
    generation: state.generation,
    base: state.base,
    token: state.token,
    controller: new AbortController(),
  };
  subtitleLibraryRequest = operation;
  return operation;
}
function subtitleLibraryCurrent(operation) {
  return (
    subtitleLibraryRequest === operation &&
    !operation.controller.signal.aborted &&
    state.play === operation.p &&
    state.play.v.media_guid === operation.media &&
    state.generation === operation.generation &&
    state.base === operation.base &&
    state.token === operation.token
  );
}
function subtitleLibraryApi(operation, path, body, method) {
  if (!subtitleLibraryCurrent(operation))
    return Promise.reject(new DOMException('请求已取消', 'AbortError'));
  return api(path, body, method, {
    base: operation.base,
    token: operation.token,
    signal: operation.controller.signal,
    timeout: 30000,
  });
}
function subtitleLibraryError(error) {
  if (Number(error.code) === -50) return '该文件已经关联为字幕，请刷新字幕轨道后选择。';
  if (error.name === 'AbortError')
    return '请求已取消。若已提交下载或关联，NAS 可能仍在处理，可刷新字幕轨道查看。';
  if (/HTTP (404|405)/.test(error.message))
    return '当前飞牛影视版本尚未提供此接口，请升级服务或选择已有字幕。';
  if (/HTTP 403/.test(error.message))
    return '当前账号无权访问此目录或操作字幕，请检查飞牛影视权限。';
  return error.message || '字幕操作失败，可重试或选择已有轨道';
}
function normalizeLibrarySubtitle(track, media) {
  if (!track || !/^[a-zA-Z0-9_-]{1,80}$/.test(track.guid || '')) return null;
  if (track.media_guid && track.media_guid !== media) return null;
  return {
    ...track,
    media_guid: media,
    is_external: track.is_external === true || Number(track.is_external) === 1,
    is_bitmap: track.is_bitmap === true || Number(track.is_bitmap) === 1,
  };
}
async function refreshLibrarySubtitles(operation) {
  const streams = await subtitleLibraryApi(
    operation,
    'stream/list/' + encodeURIComponent(operation.p.info.guid),
  );
  if (!subtitleLibraryCurrent(operation)) return [];
  if (!Array.isArray(streams?.subtitle_streams)) throw Error('服务器没有返回字幕轨道列表');
  // Refresh only subtitles; changing audio/video selections must never be a side effect.
  operation.p.streams.subtitle_streams = streams.subtitle_streams
    .slice(0, 500)
    .map((track) => ({
      ...track,
      is_external: track.is_external === true || Number(track.is_external) === 1,
      is_bitmap: track.is_bitmap === true || Number(track.is_bitmap) === 1,
    }))
    .filter((track) => /^[a-zA-Z0-9_-]{1,80}$/.test(track.guid || ''));
  return operation.p.streams.subtitle_streams;
}
async function useLibrarySubtitle(operation, returnedTrack) {
  if (!subtitleLibraryCurrent(operation)) return false;
  let track = normalizeLibrarySubtitle(returnedTrack, operation.media);
  if (returnedTrack?.media_guid && returnedTrack.media_guid !== operation.media)
    throw Error('服务器返回的字幕属于其他媒体版本，已保留原字幕');
  if (!track) {
    const list = await refreshLibrarySubtitles(operation);
    if (!subtitleLibraryCurrent(operation)) return false;
    track = list.find(
      (entry) => entry.guid === returnedTrack?.guid && entry.media_guid === operation.media,
    );
  }
  if (!track) throw Error('NAS 已处理请求，但未返回新字幕，请刷新轨道后选择');
  if (!track.is_external) throw Error('服务器未返回外挂字幕，已保留原字幕');
  const list = operation.p.streams.subtitle_streams;
  const index = list.findIndex((entry) => entry.guid === track.guid);
  if (index < 0) list.push(track);
  else list[index] = track;
  const loaded = await loadSubtitle(track.guid);
  if (!subtitleLibraryCurrent(operation)) return false;
  if (!loaded) throw Error('字幕已保存在 NAS，但未能加载；已保留原字幕，可刷新轨道或重试');
  return true;
}
function subtitleLibraryResultHtml(entry, index) {
  return (
    '<button class="choice" data-online-subtitle="' +
    index +
    '">' +
    esc(entry.filename || '未命名字幕') +
    '<span class="subtitleSearchMeta">' +
    esc(
      [
        entry.format,
        entry.source || entry.Source,
        Number.isFinite(Number(entry.download))
          ? '下载 ' + Math.max(0, Number(entry.download))
          : '',
      ]
        .filter(Boolean)
        .join(' · '),
    ) +
    '</span></button>'
  );
}
function onlineSubtitlePanel() {
  const p = state.play;
  if (!p) return;
  const savedLanguage = readViewing('onlineSubtitleLanguage', 'zh-CN');
  panel(
    '在线字幕',
    '<p class="help">为当前媒体版本搜索字幕。由 NAS 查询已配置的字幕服务，结果由来源服务提供；选择字幕后可下载至 NAS 并使用，播放不中断。</p>' +
      '<form id="onlineSubtitleSearch"><label class="viewingField">字幕语言<select id="onlineSubtitleLanguage">' +
      subtitleLibraryLanguages
        .map(
          ([value, name]) =>
            '<option value="' +
            value +
            '"' +
            (savedLanguage === value ? ' selected' : '') +
            '>' +
            name +
            '</option>',
        )
        .join('') +
      '</select></label><button class="panelFullBtn primary">搜索当前影片字幕</button></form><div id="onlineSubtitleResults" role="status"></div>',
  );
  const host = $('#onlineSubtitleResults');
  $('#onlineSubtitleSearch').onsubmit = async (event) => {
    event.preventDefault();
    let operation;
    try {
      operation = beginSubtitleLibrary(p);
      const language = $('#onlineSubtitleLanguage').value;
      storeViewing('onlineSubtitleLanguage', language);
      host.textContent = '正在搜索字幕…';
      const result = await subtitleLibraryApi(operation, 'subtitle/search', {
        lan: language,
        media_guid: operation.media,
      });
      if (!host.isConnected || !subtitleLibraryCurrent(operation)) return;
      if (!Array.isArray(result?.subtitles)) throw Error('服务器返回的字幕搜索结果无效');
      const list = result.subtitles
        .filter(
          (entry) =>
            entry &&
            typeof entry.trim_id === 'string' &&
            entry.trim_id &&
            entry.trim_id.length <= 4096,
        )
        .slice(0, 200);
      host.innerHTML = list.length
        ? '<p class="help">选择与当前片源版本、时长匹配的字幕，共 ' +
          list.length +
          ' 项' +
          (result.subtitles.length > 200 ? '（仅显示前 200 项）' : '') +
          '</p>' +
          list.map(subtitleLibraryResultHtml).join('')
        : '<p>没有找到字幕，可切换语言重试或从 NAS 选择字幕。</p>';
      host.querySelectorAll('[data-online-subtitle]').forEach((button) => {
        button.onclick = () =>
          downloadSubtitlePanel(list[Number(button.dataset.onlineSubtitle)], p);
      });
      focusNoScroll(host.querySelector('button'));
      panelActivity();
    } catch (error) {
      if (host.isConnected && (!operation || subtitleLibraryCurrent(operation)))
        host.textContent = subtitleLibraryError(error);
    }
  };
}
function downloadSubtitlePanel(entry, p) {
  if (state.play !== p) return;
  panel(
    '下载并使用字幕',
    '<p>' +
      esc(entry.filename || '未命名字幕') +
      '</p><p class="help">' +
      esc([entry.format, entry.source || entry.Source].filter(Boolean).join(' · ')) +
      '</p><p class="help">将为当前媒体版本下载字幕并保存在 NAS。新字幕成功加载后才替换当前轨道；关闭此面板不会删除 NAS 已保存的字幕。</p>' +
      '<button id="downloadOnlineSubtitle" class="primary">下载到 NAS 并使用</button><button id="backOnlineSubtitle">返回搜索</button><button id="downloadRefreshSubtitles">刷新 NAS 字幕轨道</button><p id="subtitleLibraryStatus" role="status"></p>',
  );
  const button = $('#downloadOnlineSubtitle'),
    status = $('#subtitleLibraryStatus');
  button.onclick = async () => {
    if (button.disabled || state.play !== p) return;
    let operation;
    button.disabled = true;
    status.textContent = '正在下载并关联字幕…';
    try {
      operation = beginSubtitleLibrary(p);
      const track = await subtitleLibraryApi(operation, 'subtitle/download', {
        media_guid: operation.media,
        trim_id: entry.trim_id,
        sync_download: 1,
      });
      if (!status.isConnected || !subtitleLibraryCurrent(operation)) return;
      status.textContent = '正在加载字幕…';
      if (await useLibrarySubtitle(operation, track)) {
        closePanel();
        notify('已切换到下载的字幕');
      }
    } catch (error) {
      if (status.isConnected && (!operation || subtitleLibraryCurrent(operation)))
        status.textContent = subtitleLibraryError(error);
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  };
  $('#backOnlineSubtitle').onclick = onlineSubtitlePanel;
  $('#downloadRefreshSubtitles').onclick = refreshSubtitleLibraryPanel;
}
function subtitleFilePath(directory, filename) {
  if (
    typeof directory !== 'string' ||
    !directory.startsWith('/') ||
    directory.includes('\0') ||
    typeof filename !== 'string' ||
    !filename ||
    filename === '.' ||
    filename === '..' ||
    /[/\0]/.test(filename)
  )
    throw Error('NAS 返回了无法识别的文件路径');
  return directory.replace(/\/+$/, '') + '/' + filename;
}
function subtitleFileSupported(filename) {
  return /\.(srt|ass|ssa|vtt|sup)$/i.test(filename);
}
async function nasSubtitlePanel(path = null, parents = [], pageIndex = 0) {
  const p = state.play;
  if (!p) return;
  panel('从 NAS 选择字幕', '<div id="nasSubtitleBrowser"><p>正在读取授权目录…</p></div>');
  const host = $('#nasSubtitleBrowser');
  let operation;
  try {
    operation = beginSubtitleLibrary(p);
    let entries;
    if (path === null) {
      const result = await subtitleLibraryApi(operation, 'server/getAppAuthorizedDir');
      if (!Array.isArray(result?.authDirList)) throw Error('服务器没有返回可浏览的授权目录');
      entries = result.authDirList
        .filter((entry) => typeof entry?.path === 'string' && entry.path.startsWith('/'))
        .slice(0, 100)
        .map((entry) => ({
          path: entry.path,
          filename: entry.comment || entry.uname || entry.path,
          isDir: true,
        }));
    } else {
      const result = await subtitleLibraryApi(operation, 'server/path', { path });
      if (!Array.isArray(result)) throw Error('服务器没有返回目录内容');
      entries = result
        .slice(0, 5000)
        .flatMap((entry) => {
          try {
            const filePath = subtitleFilePath(path, entry.filename),
              isDir = entry.is_dir === true || Number(entry.is_dir) === 1 || entry.isDir === true;
            return isDir || subtitleFileSupported(entry.filename)
              ? [{ path: filePath, filename: entry.filename, isDir }]
              : [];
          } catch (e) {
            return [];
          }
        })
        .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.filename.localeCompare(b.filename));
    }
    if (!host.isConnected || !subtitleLibraryCurrent(operation)) return;
    const pages = Math.max(1, Math.ceil(entries.length / 30)),
      currentPage = Math.max(0, Math.min(pages - 1, pageIndex));
    const visible = entries.slice(currentPage * 30, (currentPage + 1) * 30);
    host.innerHTML =
      '<p class="subtitleBrowserPath">' +
      esc(path || '飞牛影视已授权目录') +
      '</p><p class="help">仅显示文件夹与 SRT / ASS / SSA / VTT / SUP 字幕。选择文件后确认关联，原文件会保留。</p>' +
      (path !== null ? '<button id="nasSubtitleParent">上一级</button>' : '') +
      (visible.length
        ? visible
            .map(
              (entry, index) =>
                '<button class="choice" data-nas-subtitle="' +
                index +
                '">' +
                (entry.isDir ? '文件夹 · ' : '字幕 · ') +
                esc(entry.filename) +
                '</button>',
            )
            .join('')
        : '<p>这里没有可用的字幕文件或目录。</p>') +
      '<div class="row"><button id="nasSubtitlePrevious"' +
      (!currentPage ? ' disabled' : '') +
      '>上一页</button><span>' +
      (currentPage + 1) +
      ' / ' +
      pages +
      '</span><button id="nasSubtitleNext"' +
      (currentPage + 1 >= pages ? ' disabled' : '') +
      '>下一页</button></div>';
    host.querySelectorAll('[data-nas-subtitle]').forEach((button) => {
      button.onclick = () => {
        const entry = visible[Number(button.dataset.nasSubtitle)];
        if (entry.isDir) nasSubtitlePanel(entry.path, [...parents, path]);
        else markNasSubtitlePanel(entry, p);
      };
    });
    if ($('#nasSubtitleParent'))
      $('#nasSubtitleParent').onclick = () =>
        nasSubtitlePanel(parents[parents.length - 1] ?? null, parents.slice(0, -1));
    $('#nasSubtitlePrevious').onclick = () => nasSubtitlePanel(path, parents, currentPage - 1);
    $('#nasSubtitleNext').onclick = () => nasSubtitlePanel(path, parents, currentPage + 1);
    focusNoScroll(host.querySelector('[data-nas-subtitle]') || $('#nasSubtitleParent'));
    panelActivity();
  } catch (error) {
    if (host.isConnected && (!operation || subtitleLibraryCurrent(operation)))
      host.textContent = subtitleLibraryError(error);
  }
}
function markNasSubtitlePanel(entry, p) {
  if (state.play !== p) return;
  panel(
    '关联 NAS 字幕',
    '<p>' +
      esc(entry.filename) +
      '</p><p class="subtitleBrowserPath">' +
      esc(entry.path) +
      '</p><p class="help">将此文件关联到当前媒体版本并使用，不移动或删除原文件。</p><button id="markNasSubtitle" class="primary">关联此字幕并使用</button><button id="markRefreshSubtitles">刷新 NAS 字幕轨道</button><p id="subtitleLibraryStatus" role="status"></p>',
  );
  const button = $('#markNasSubtitle'),
    status = $('#subtitleLibraryStatus');
  $('#markRefreshSubtitles').onclick = refreshSubtitleLibraryPanel;
  button.onclick = async () => {
    if (button.disabled || state.play !== p) return;
    let operation;
    button.disabled = true;
    status.textContent = '正在关联字幕…';
    try {
      operation = beginSubtitleLibrary(p);
      const track = await subtitleLibraryApi(
        operation,
        'subtitle/mark',
        { media_guid: operation.media, filepaths: [entry.path] },
        'PUT',
      );
      if (!status.isConnected || !subtitleLibraryCurrent(operation)) return;
      status.textContent = '正在加载字幕…';
      if (await useLibrarySubtitle(operation, track)) {
        closePanel();
        notify('已使用 NAS 字幕');
      }
    } catch (error) {
      if (status.isConnected && (!operation || subtitleLibraryCurrent(operation)))
        status.textContent = subtitleLibraryError(error);
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  };
}
async function refreshSubtitleLibraryPanel() {
  const p = state.play;
  if (!p) return;
  panel('刷新字幕轨道', '<p id="subtitleLibraryStatus" role="status">正在读取最新字幕…</p>');
  const status = $('#subtitleLibraryStatus');
  const operation = beginSubtitleLibrary(p);
  try {
    await refreshLibrarySubtitles(operation);
    if (status.isConnected && subtitleLibraryCurrent(operation)) subtitlePanel();
  } catch (error) {
    if (status.isConnected && subtitleLibraryCurrent(operation))
      status.textContent = subtitleLibraryError(error);
  }
}
function similarSubtitlePanel() {
  const p = state.play,
    track = p?.streams.subtitle_streams.find((entry) => entry.guid === p.subtitleGuid);
  if (!p || !track) return;
  panel(
    '为其他集下载相似字幕',
    '<p class="help">将由 NAS 在后台尝试为本剧其他集下载相似来源的字幕，可能产生多个下载任务。当前播放和字幕不变。</p><p>' +
      esc(track.title || track.guid) +
      '</p><button id="similarSubtitleDownload">为本剧其他集下载相似字幕</button><p id="subtitleLibraryStatus" role="status"></p>',
  );
  const button = $('#similarSubtitleDownload'),
    status = $('#subtitleLibraryStatus');
  button.onclick = async () => {
    if (button.disabled) return;
    button.disabled = true;
    let operation;
    try {
      operation = beginSubtitleLibrary(p);
      await subtitleLibraryApi(operation, 'subtitle/predownload', {
        media_guid: operation.media,
        subtitle_guid: track.guid,
      });
      if (status.isConnected && subtitleLibraryCurrent(operation))
        status.textContent = 'NAS 已接收任务；其他集字幕可在之后刷新查看。';
    } catch (error) {
      if (status.isConnected && (!operation || subtitleLibraryCurrent(operation))) {
        status.textContent = subtitleLibraryError(error);
        button.disabled = false;
      }
    }
  };
}
const subtitlePanelBeforeLibrary = subtitlePanel;
subtitlePanel = function () {
  subtitlePanelBeforeLibrary();
  const p = state.play;
  const section = document.createElement('section');
  section.className = 'panelSection';
  section.innerHTML =
    '<p class="panelSectionTitle">添加字幕</p><button id="onlineSubtitles">搜索在线字幕</button>' +
    '<button id="nasSubtitles">从 NAS 选择字幕</button><button id="refreshSubtitles">刷新字幕轨道</button>';
  const selected = p.streams.subtitle_streams.find((track) => track.guid === p.subtitleGuid);
  if (p.info.type === 'Episode' && selected?.is_external && selected.trim_id)
    section.innerHTML += '<button id="similarSubtitles">为其他集下载相似字幕</button>';
  dialog.querySelector('.panelBody').prepend(section);
  $('#onlineSubtitles').onclick = onlineSubtitlePanel;
  $('#nasSubtitles').onclick = () => nasSubtitlePanel();
  $('#refreshSubtitles').onclick = refreshSubtitleLibraryPanel;
  if ($('#similarSubtitles')) $('#similarSubtitles').onclick = similarSubtitlePanel;
};
$('#subtitle').onclick = () => subtitlePanel();
const panelBeforeSubtitleLibrary = panel;
panel = function (...args) {
  cancelSubtitleLibrary();
  return panelBeforeSubtitleLibrary(...args);
};
const closeBeforeSubtitleLibrary = closePanel;
closePanel = function () {
  cancelSubtitleLibrary();
  return closeBeforeSubtitleLibrary();
};
const cleanupBeforeSubtitleLibrary = cleanupVideo;
cleanupVideo = function () {
  cancelSubtitleLibrary();
  return cleanupBeforeSubtitleLibrary();
};
const connectionBeforeSubtitleLibrary = connectionChanged;
connectionChanged = function (username) {
  cancelSubtitleLibrary();
  return connectionBeforeSubtitleLibrary(username);
};
const forgetBeforeSubtitleLibrary = forgetConnection;
forgetConnection = function () {
  cancelSubtitleLibrary();
  return forgetBeforeSubtitleLibrary();
};
Object.assign(window.fntv, { subtitlePanel, onlineSubtitlePanel, nasSubtitlePanel });
