'use strict';
const seekThumbnail = document.createElement('div');
seekThumbnail.id = 'seekThumbnail';
seekThumbnail.hidden = true;
seekThumbnail.innerHTML = '<canvas width="320" height="180"></canvas><span></span>';
document.body.appendChild(seekThumbnail);
class SeekThumbnailController {
  constructor(p) {
    this.p = p;
    this.media = p.v.media_guid;
    this.cache = new Map();
    this.sequence = 0;
    this.worker = null;
    this.pending = null;
    this.timer = null;
    this.deadline = null;
    this.latest = null;
    this.failures = 0;
  }
  active() {
    return (
      state.play === this.p &&
      this.p.v.media_guid === this.media &&
      !!state.seekPreview &&
      video.paused &&
      viewingPrefs.keyframes !== 'off'
    );
  }
  show(entry) {
    if (!this.active()) return;
    const canvas = seekThumbnail.querySelector('canvas'),
      context = canvas.getContext('2d');
    if (!context) return;
    try {
      context.putImageData(new ImageData(new Uint8ClampedArray(entry.rgba), 320, 180), 0, 0);
      seekThumbnail.querySelector('span').textContent = '关键帧 ' + clock(Math.max(0, entry.time));
      seekThumbnail.hidden = false;
    } catch (error) {
      this.failed();
    }
  }
  request(time) {
    if (!this.active() || this.failures >= 2) return;
    this.latest = time;
    seekThumbnail.hidden = true;
    const cached = this.cache.get(Math.floor(time));
    if (cached) {
      this.show(cached);
      return;
    }
    if (this.pending || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.run();
    }, 100);
  }
  run() {
    if (!this.active() || this.latest === null) return;
    const time = this.latest;
    if (this.cache.has(Math.floor(time))) {
      this.show(this.cache.get(Math.floor(time)));
      return;
    }
    if (!this.worker) {
      try {
        this.worker = new Worker(new URL('preview-worker.js', document.baseURI).href);
        const worker = this.worker;
        this.worker.onmessage = (event) => this.receive(event.data);
        this.worker.onerror = () => {
          if (this.worker === worker) this.failed();
        };
      } catch (error) {
        this.failed();
        return;
      }
    }
    const id = ++this.sequence;
    this.pending = { id, time };
    this.deadline = setTimeout(() => this.failed(), 1600);
    this.worker.postMessage({
      id,
      time,
      url: mediaUrl('/v/api/v1/media/range/' + encodeURIComponent(this.media)),
    });
  }
  receive(message) {
    const pending = this.pending;
    if (!pending || pending.id !== message.id) return;
    clearTimeout(this.deadline);
    this.pending = null;
    if (
      message.error ||
      !(message.rgba instanceof ArrayBuffer) ||
      message.rgba.byteLength !== 320 * 180 * 4 ||
      !Number.isFinite(message.time) ||
      message.time < 0 ||
      message.time > pending.time + 0.05
    ) {
      this.failed();
      return;
    }
    if (!this.active()) return;
    const entry = { rgba: message.rgba, time: message.time };
    this.cache.set(Math.floor(pending.time), entry);
    while (this.cache.size > 16) this.cache.delete(this.cache.keys().next().value);
    if (Math.floor(this.latest) === Math.floor(pending.time)) this.show(entry);
    else this.run();
  }
  failed() {
    this.failures++;
    this.stop();
  }
  stop() {
    clearTimeout(this.timer);
    clearTimeout(this.deadline);
    this.timer = null;
    this.pending = null;
    this.latest = null;
    this.worker?.terminate();
    this.worker = null;
    seekThumbnail.hidden = true;
  }
  dispose() {
    this.stop();
    this.cache.clear();
  }
}
const seekBeforeThumbnails = seekBy;
seekBy = function (delta) {
  seekBeforeThumbnails(delta);
  const p = state.play;
  if (
    !p ||
    !p.loaded ||
    !state.seekPreview ||
    viewingPrefs.keyframes === 'off' ||
    typeof Worker !== 'function' ||
    typeof ImageData !== 'function' ||
    !relayConfig
  )
    return;
  if (!p.seekThumbnails || p.seekThumbnails.media !== p.v.media_guid) {
    p.seekThumbnails?.dispose();
    p.seekThumbnails = new SeekThumbnailController(p);
  }
  p.seekThumbnails.request(state.seekPreview.target);
};
const commitBeforeThumbnails = commitSeekPreview;
commitSeekPreview = async function () {
  state.play?.seekThumbnails?.stop();
  return commitBeforeThumbnails();
};
const cancelBeforeThumbnails = cancelSeekPreview;
cancelSeekPreview = function () {
  state.play?.seekThumbnails?.stop();
  return cancelBeforeThumbnails();
};
const cleanupBeforeThumbnails = cleanupVideo;
cleanupVideo = function () {
  state.play?.seekThumbnails?.dispose();
  if (state.play) state.play.seekThumbnails = null;
  return cleanupBeforeThumbnails();
};
document.addEventListener('visibilitychange', () => {
  if (document.hidden) state.play?.seekThumbnails?.stop();
});
window.addEventListener('pagehide', () => state.play?.seekThumbnails?.dispose());
