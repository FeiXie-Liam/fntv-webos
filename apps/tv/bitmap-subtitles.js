'use strict';
let bitmapSubtitleFrames = [],
  lastBitmapFrame = null;
const bitmapSubtitleLayer = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
bitmapSubtitleLayer.id = 'bitmapSubtitles';
bitmapSubtitleLayer.setAttribute('aria-hidden', 'true');
bitmapSubtitleLayer.style.display = 'none';
$('#player').insertBefore(bitmapSubtitleLayer, $('#subtitles'));
function isPgsSubtitle(track) {
  return /(?:hdmv.?pgs|s_hdmv\/pgs|\b(?:pgs|pgssub|sup)\b)/i.test(
    [track?.format, track?.codec_name, track?.codec_id, track?.codec].filter(Boolean).join(' '),
  );
}
function supportsSubtitleTrack(track) {
  return !track.is_bitmap || isPgsSubtitle(track);
}
function bitmapSubtitleError(message) {
  if (/64 MiB/i.test(message)) return 'SUP 字幕超过电视本地读取上限（64 MiB），请选择其他字幕';
  if (/no seek index|acquisition/i.test(message))
    return '该片源缺少可定位的 PGS 字幕数据，请尝试外挂文本字幕';
  if (/exceed|limit/i.test(message)) return '该图形字幕超过电视本地处理上限，请选择其他字幕';
  if (/unsupported/i.test(message)) return '该片源的图形字幕封装暂不兼容，请选择其他字幕';
  if (/invalid|truncated|incomplete|missing/i.test(message))
    return '图形字幕数据不完整或已损坏，请选择其他字幕';
  return message;
}
function clearBitmapSubtitles() {
  bitmapSubtitleFrames = [];
  lastBitmapFrame = null;
  bitmapSubtitleLayer.textContent = '';
  bitmapSubtitleLayer.style.display = 'none';
}
async function prepareBitmapSubtitles(frames, signal) {
  if (!Array.isArray(frames) || frames.length > 8) throw Error('图形字幕窗口数据无效');
  let bytes = 0,
    pixels = 0;
  for (const frame of frames) {
    if (
      !Number.isFinite(frame.start) ||
      !Number.isFinite(frame.end) ||
      frame.end < frame.start ||
      !Number.isInteger(frame.width) ||
      !Number.isInteger(frame.height) ||
      frame.width < 1 ||
      frame.height < 1 ||
      frame.width > 8192 ||
      frame.height > 4320 ||
      !Array.isArray(frame.images) ||
      frame.images.length > 32
    )
      throw Error('图形字幕画布数据无效');
    await Promise.all(
      frame.images.map(async (image) => {
        bytes += typeof image.png === 'string' ? image.png.length : Infinity;
        pixels += image.width * image.height;
        if (
          bytes > 4 * 1024 * 1024 ||
          pixels > 16 * 1024 * 1024 ||
          !/^[a-zA-Z0-9+/]+={0,2}$/.test(image.png) ||
          ![image.x, image.y, image.width, image.height].every(Number.isInteger) ||
          image.x < 0 ||
          image.y < 0 ||
          image.width < 1 ||
          image.height < 1 ||
          image.width * image.height > 4 * 1024 * 1024 ||
          image.x + image.width > frame.width ||
          image.y + image.height > frame.height
        )
          throw Error('图形字幕图像数据无效');
        const picture = new Image();
        await new Promise((resolve, reject) => {
          const cleanup = () => {
            picture.onload = picture.onerror = null;
            signal?.removeEventListener('abort', abort);
          };
          const abort = () => {
            cleanup();
            picture.src = '';
            reject(new DOMException('字幕读取已取消', 'AbortError'));
          };
          picture.onload = () => {
            const valid =
              picture.naturalWidth === image.width && picture.naturalHeight === image.height;
            cleanup();
            valid ? resolve() : reject(Error('图形字幕图像尺寸不一致'));
          };
          picture.onerror = () => {
            cleanup();
            reject(Error('图形字幕图像加载失败'));
          };
          if (signal?.aborted) {
            abort();
            return;
          }
          signal?.addEventListener('abort', abort, { once: true });
          picture.src = 'data:image/png;base64,' + image.png;
        });
      }),
    );
  }
  return frames;
}
function renderBitmapSubtitles() {
  const time = video.currentTime - subtitleOffset;
  const frame = bitmapSubtitleFrames.find((f) => f.start <= time && time < f.end);
  const fit = typeof viewingPrefs === 'object' ? viewingPrefs.fit : 'contain';
  bitmapSubtitleLayer.setAttribute(
    'preserveAspectRatio',
    fit === 'fill' ? 'none' : fit === 'cover' ? 'xMidYMid slice' : 'xMidYMid meet',
  );
  if (!frame || !frame.images.length) {
    bitmapSubtitleLayer.style.display = 'none';
    lastBitmapFrame = null;
    return;
  }
  bitmapSubtitleLayer.style.display = '';
  if (frame === lastBitmapFrame) return;
  lastBitmapFrame = frame;
  bitmapSubtitleLayer.setAttribute('viewBox', '0 0 ' + frame.width + ' ' + frame.height);
  bitmapSubtitleLayer.textContent = '';
  for (const image of frame.images) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', 'image');
    for (const key of ['x', 'y', 'width', 'height']) el.setAttribute(key, image[key]);
    el.setAttribute('href', 'data:image/png;base64,' + image.png);
    // Older webOS SVG engines require xlink even when HTMLImageElement accepted the PNG.
    el.setAttributeNS(
      'http://www.w3.org/1999/xlink',
      'xlink:href',
      'data:image/png;base64,' + image.png,
    );
    bitmapSubtitleLayer.appendChild(el);
  }
}
