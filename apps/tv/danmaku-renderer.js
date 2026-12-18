'use strict';
// Layout and motion use source media seconds, so pause, seek and all playback engines agree.
class DanmakuRenderer {
  constructor(canvas, comments, preferences) {
    this.canvas = canvas;
    this.context = canvas.getContext('2d', { alpha: true });
    if (!this.context) throw Error('电视无法创建弹幕画布');
    this.comments = comments;
    this.preferences = preferences;
    this.widths = new Map();
    this.reset();
  }
  reset() {
    this.cursor = 0;
    this.lastTime = null;
    this.lanes = [];
    this.visible = [];
    this.recent = new Map();
  }
  lowerBound(time) {
    let low = 0,
      high = this.comments.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.comments[mid].time < time) low = mid + 1;
      else high = mid;
    }
    return low;
  }
  configure(preferences) {
    this.preferences = preferences;
    this.widths.clear();
    this.reset();
  }
  draw(time) {
    if (!Number.isFinite(time)) return [];
    if (time < 0) {
      this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
      this.reset();
      return [];
    }
    const p = this.preferences,
      canvas = this.canvas,
      ctx = this.context;
    const width = Math.max(320, Math.min(1920, canvas.clientWidth || window.innerWidth || 1920));
    const height = Math.max(180, Math.min(1080, canvas.clientHeight || window.innerHeight || 1080));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      this.widths.clear();
      this.reset();
    }
    const font = Math.round((p.fontSize * width) / 1920),
      line = font + Math.round((12 * width) / 1920);
    const rows = Math.max(3, Math.floor((height * p.area - 16) / line)),
      duration = 8 / p.speed;
    const maxVisible = p.density,
      cutoff = Math.max(0, time - duration);
    ctx.font = '600 ' + font + 'px sans-serif';
    if (this.lastTime === null || time < this.lastTime || time - this.lastTime > 1) {
      this.reset();
      // Bounded reconstruction on remote seeks, even with adversarial comment bursts.
      this.cursor = Math.max(this.lowerBound(cutoff), this.lowerBound(time) - 600);
    }
    this.visible = this.visible.filter((item) => item.end > time);
    let processed = 0;
    while (this.cursor < this.comments.length && this.comments[this.cursor].time <= time) {
      const comment = this.comments[this.cursor++];
      if (++processed > 1000) {
        this.cursor = this.lowerBound(time + 0.0001);
        break;
      }
      if (
        comment.time + duration <= time ||
        this.visible.length >= maxVisible ||
        !p.modes.includes(comment.mode) ||
        p.filters.some((word) => comment.text.includes(word))
      )
        continue;
      if (
        p.deduplicate &&
        this.recent.has(comment.text) &&
        comment.time - this.recent.get(comment.text) < 8
      )
        continue;
      let label = comment.text.slice(0, 100),
        size = this.widths.get(label);
      if (!size) {
        size = ctx.measureText(label).width;
        while (label.length > 4 && size > width * 1.6) {
          label = label.slice(0, Math.floor(label.length * 0.8)) + '…';
          size = ctx.measureText(label).width;
        }
        this.widths.set(label, size);
        while (this.widths.size > 512) this.widths.delete(this.widths.keys().next().value);
      }
      const velocity = (width + size) / duration,
        gap = font;
      const fixedRows = rows >= 6 ? 2 : 1;
      const topRows = p.modes.includes(5) ? fixedRows : 0,
        bottomRows = p.modes.includes(4) ? fixedRows : 0;
      let choices;
      if (comment.mode === 5) choices = Array.from({ length: fixedRows }, (_, i) => i);
      else if (comment.mode === 4)
        choices = Array.from({ length: fixedRows }, (_, i) => rows - 1 - i);
      else
        choices = Array.from(
          { length: Math.max(0, rows - topRows - bottomRows) },
          (_, i) => i + topRows,
        );
      const lane = choices.find((row) => {
        const previous = this.lanes[row];
        if (!previous || previous.end <= comment.time) return true;
        if (comment.mode !== 1 || previous.mode !== 1) return false;
        const previousRight =
          width - (comment.time - previous.time) * previous.velocity + previous.width;
        // Check both entry spacing and the later catch-up at the previous comment's exit.
        return (
          previousRight + gap <= width &&
          (velocity <= previous.velocity || width - (previous.end - comment.time) * velocity >= gap)
        );
      });
      if (lane === undefined) continue;
      const item = {
        ...comment,
        text: label,
        width: size,
        velocity,
        lane,
        end: comment.time + duration,
      };
      this.lanes[lane] = item;
      this.visible.push(item);
      this.recent.set(comment.text, comment.time);
      while (this.recent.size > 256) this.recent.delete(this.recent.keys().next().value);
    }
    this.lastTime = time;
    ctx.clearRect(0, 0, width, height);
    ctx.globalAlpha = p.opacity;
    ctx.lineWidth = Math.max(2, font / 14);
    ctx.lineJoin = 'round';
    ctx.textBaseline = 'top';
    ctx.strokeStyle = '#000000';
    const positions = this.visible.map((item) => {
      const x =
        item.mode === 1 ? width - (time - item.time) * item.velocity : (width - item.width) / 2;
      const y = 16 + item.lane * line;
      ctx.fillStyle = p.colorful ? item.color : '#ffffff';
      ctx.strokeText(item.text, x, y);
      ctx.fillText(item.text, x, y);
      return { ...item, x, y };
    });
    return positions;
  }
  dispose() {
    this.context.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.comments = [];
    this.widths.clear();
    this.reset();
  }
}
