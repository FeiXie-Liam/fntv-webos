'use strict';
let assLibraryPromise = null,
  activeAssSubtitle = null;
function assAsset(file) {
  return new URL('vendor/libass/' + file, document.baseURI).href;
}
function assAbort() {
  return new DOMException('字幕读取已取消', 'AbortError');
}
function waitAss(promise, signal, timeout = 12000) {
  return new Promise((resolve, reject) => {
    const abort = () => finish(reject, assAbort());
    const timer = setTimeout(
      () => finish(reject, Error('ASS 排版加载超时，已保留原字幕')),
      timeout,
    );
    const finish = (callback, value) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      callback(value);
    };
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener('abort', abort, { once: true });
    promise.then(
      (value) => finish(resolve, value),
      (error) => finish(reject, error),
    );
  });
}
function loadAssLibrary(signal) {
  if (typeof window.SubtitlesOctopus === 'function')
    return Promise.resolve(window.SubtitlesOctopus);
  if (!assLibraryPromise)
    assLibraryPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = assAsset('subtitles-octopus.js');
      script.onload = () =>
        typeof window.SubtitlesOctopus === 'function'
          ? resolve(window.SubtitlesOctopus)
          : reject(Error('ASS 排版组件不可用'));
      script.onerror = () => {
        script.remove();
        assLibraryPromise = null;
        reject(Error('ASS 排版组件加载失败'));
      };
      document.head.appendChild(script);
    });
  return waitAss(assLibraryPromise, signal);
}
function hasAssDocument(text) {
  return /^\s*\[Events\]/im.test(text) && /^\s*Dialogue\s*:/im.test(text);
}
function assTimestamp(time) {
  const centiseconds = Math.max(0, Math.round(time * 100));
  return (
    Math.floor(centiseconds / 360000) +
    ':' +
    String(Math.floor(centiseconds / 6000) % 60).padStart(2, '0') +
    ':' +
    String(Math.floor(centiseconds / 100) % 60).padStart(2, '0') +
    '.' +
    String(centiseconds % 100).padStart(2, '0')
  );
}
function embeddedAssDocument(result) {
  if (!result.assHeader || !result.cues?.length) return null;
  const legacy = /\[V4 Styles\]/i.test(result.assHeader);
  const header = result.assHeader.replace(/\[Events\][\s\S]*?(?=\n\s*\[|$)/gi, '').trim();
  const events = result.cues
    .filter((cue) => typeof cue.assPacket === 'string')
    .map((cue) => {
      const fields = cue.assPacket.split(',');
      if (fields.length < 9) throw Error('内嵌 ASS 字幕事件不完整');
      return (
        'Dialogue: ' +
        [
          fields[1],
          assTimestamp(cue.start),
          assTimestamp(cue.end),
          ...fields.slice(2, 8),
          fields.slice(8).join(','),
        ].join(',')
      );
    });
  return (
    header +
    '\n\n[Events]\nFormat: ' +
    (legacy ? 'Marked' : 'Layer') +
    ', Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n' +
    events.join('\n') +
    '\n'
  );
}
async function assFontUrls(p, signal) {
  if (!/mkv|matroska/i.test(p.v.wrapper || p.file?.format || p.file?.name || '')) return [];
  try {
    const response = await fetch(
      mediaUrl('/local/subtitle-fonts?media=' + encodeURIComponent(p.v.media_guid)),
      { signal },
    );
    if (!response.ok) throw Error('内嵌字体读取失败');
    const result = await response.json();
    if (!Array.isArray(result.fonts) || result.fonts.length > 8) throw Error('内嵌字体列表无效');
    return result.fonts.map((font) => {
      if (
        !Number.isInteger(font.index) ||
        font.index < 0 ||
        font.index >= 8 ||
        font.size > 16 * 1024 * 1024
      )
        throw Error('内嵌字体数据无效');
      return mediaUrl(
        '/local/subtitle-font?media=' + encodeURIComponent(p.v.media_guid) + '&index=' + font.index,
      );
    });
  } catch (error) {
    if (signal?.aborted || error.name === 'AbortError') throw assAbort();
    log('assFontsUnavailable', error.message);
    notify('内嵌字体暂不可用，ASS 将使用内置中日韩字体');
    return [];
  }
}
class AssSubtitleRenderer {
  constructor(p, track, content) {
    this.p = p;
    this.guid = track.guid;
    this.content = content;
    this.disposed = false;
    this.sequence = 0;
    this.pending = false;
    this.lastTime = -Infinity;
    this.lastTick = -Infinity;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'assSubtitles';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.canvas.style.display = 'none';
    const width = Number(p.v.width || 1920),
      height = Number(p.v.height || 1080);
    const scale = Math.min(1, 1920 / width, 1080 / height);
    this.canvas.width = Math.max(1, Math.round(width * scale));
    this.canvas.height = Math.max(1, Math.round(height * scale));
    $('#player').insertBefore(this.canvas, $('#subtitles'));
  }
  async open(Library, fonts, signal) {
    if (
      typeof Worker !== 'function' ||
      typeof MessageChannel !== 'function' ||
      typeof WebAssembly !== 'object'
    )
      throw Error('当前电视不支持 ASS 原样排版，请选择文本兼容模式');
    this.engine = new Library({
      canvas: this.canvas,
      subContent: this.content,
      fonts,
      fallbackFont: assAsset('NotoSansCJKsc-Regular.otf'),
      workerUrl: new URL('ass-worker.js', document.baseURI).href,
      renderMode: 'wasm-blend',
      targetFps: 24,
      libassMemoryLimit: 24,
      libassGlyphLimit: 8,
      dropAllAnimations: false,
      onError: (error) => this.onError(error),
    });
    this.channel = new MessageChannel();
    this.channel.port1.onmessage = (event) => {
      if (event.data.sequence !== this.sequence || this.disposed) return;
      this.pending = false;
      clearTimeout(this.pendingTimer);
      if (event.data.error) this.onError(Error(event.data.error));
    };
    this.engine.worker.postMessage({ target: 'fntv-ass-clock' }, [this.channel.port2]);
    // onReady fires on the first worker message, before font/WASM initialization. A query is a real readiness barrier.
    const worker = this.engine.worker;
    let onEvents;
    try {
      await waitAss(
        new Promise((resolve, reject) => {
          this.openReject = reject;
          onEvents = (event) => {
            if (event.data.target === 'get-events')
              event.data.events?.length ? resolve() : reject(Error('ASS 字幕没有可显示的事件'));
          };
          worker.addEventListener('message', onEvents);
          worker.postMessage({ target: 'get-events' });
        }),
        signal,
      );
    } finally {
      worker.removeEventListener('message', onEvents);
      this.openReject = null;
    }
    if (signal?.aborted) throw assAbort();
    this.openReject = null;
    return this;
  }
  onError(error) {
    const message = error?.message || String(error);
    this.openReject?.(Error('ASS 排版初始化失败：' + message));
    if (activeAssSubtitle === this) {
      log('assRenderError', message);
      queueMicrotask(() => {
        if (activeAssSubtitle === this) clearAssSubtitles();
      });
      notify('ASS 排版无法继续，请选择文本兼容模式或其他字幕');
    }
  }
  render(force = false) {
    if (this.disposed || this.p !== state.play || document.hidden) return;
    this.canvas.style.objectFit = typeof viewingPrefs === 'object' ? viewingPrefs.fit : 'contain';
    const time = Math.max(0, video.currentTime - subtitleOffset),
      now = performance.now();
    if (this.pending || (!force && (time === this.lastTime || now - this.lastTick < 1000 / 24)))
      return;
    this.lastTime = time;
    this.lastTick = now;
    this.pending = true;
    this.pendingTimer = setTimeout(() => {
      this.pending = false;
      if (!document.hidden && !this.disposed) this.onError(Error('字幕排版响应超时'));
    }, 3000);
    this.channel.port1.postMessage({ time, sequence: ++this.sequence });
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.pendingTimer);
    cancelAnimationFrame(this.frame);
    this.channel?.port1.close();
    this.channel?.port2.close();
    try {
      if (this.engine?.worker) this.engine.dispose();
    } catch (e) {
      this.engine?.worker?.terminate();
    }
    this.canvas.remove();
  }
}
async function prepareAssSubtitles(content, track, p, signal) {
  if (content.length > 8 * 1024 * 1024) throw Error('ASS 字幕超过电视处理上限（8 MiB）');
  if (
    activeAssSubtitle?.p === p &&
    activeAssSubtitle.guid === track.guid &&
    !activeAssSubtitle.disposed
  )
    return { renderer: activeAssSubtitle, content };
  const Library = await loadAssLibrary(signal),
    fonts = await assFontUrls(p, signal);
  const renderer = new AssSubtitleRenderer(p, track, content);
  try {
    await renderer.open(Library, fonts, signal);
    return { renderer, content };
  } catch (error) {
    renderer.dispose();
    throw error;
  }
}
function clearAssSubtitles() {
  activeAssSubtitle?.dispose();
  activeAssSubtitle = null;
}
function discardAssPrepared(prepared) {
  if (prepared.renderer !== activeAssSubtitle) prepared.renderer.dispose();
}
function commitAssSubtitles(prepared) {
  const renderer = prepared.renderer;
  if (activeAssSubtitle !== renderer) {
    clearAssSubtitles();
    activeAssSubtitle = renderer;
  }
  if (renderer.content !== prepared.content) {
    renderer.engine.setTrack(prepared.content);
    renderer.content = prepared.content;
  }
  renderer.canvas.style.display = '';
  renderer.render(true);
  if (!renderer.frame) {
    const tick = () => {
      if (renderer.disposed) return;
      renderer.render();
      renderer.frame = requestAnimationFrame(tick);
    };
    renderer.frame = requestAnimationFrame(tick);
  }
}
function renderAssSubtitles() {
  activeAssSubtitle?.render();
}
