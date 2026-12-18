'use strict';
// Bounded Matroska metadata and subtitle reads. No video/audio decoding or transcoding.
function vint(b, p, id) {
  if (p >= b.length) return null;
  let mask = 128,
    n = 1;
  while (n <= 8 && !(b[p] & mask)) {
    mask >>= 1;
    n++;
  }
  if (n > 8 || p + n > b.length) return null;
  let v = id ? b[p] : b[p] & (mask - 1);
  for (let i = 1; i < n; i++) v = v * 256 + b[p + i];
  return { value: v, length: n };
}
function elements(b, start = 0, end = b.length) {
  let list = [];
  for (let p = start; p < Math.min(end, b.length); ) {
    let id = vint(b, p, true);
    if (!id) break;
    let size = vint(b, p + id.length, false);
    if (!size) break;
    let data = p + id.length + size.length,
      next = data + size.value;
    list.push({ id: id.value, start: p, data, end: next, size: size.value });
    if (next <= p || next > end) break;
    p = next;
  }
  return list;
}
function uint(b, s, e) {
  let n = 0;
  for (let p = s; p < e; p++) n = n * 256 + b[p];
  return n;
}
function children(b, e) {
  return elements(b, e.data, Math.min(e.end, b.length));
}
function value(b, e) {
  return uint(b, e.data, Math.min(e.end, b.length));
}
function byId(b, e, id) {
  return children(b, e).find((x) => x.id === id);
}
class MatroskaReader {
  constructor(read) {
    this.read = read;
    this.meta = null;
    this.cache = new Map();
  }
  async range(start, length) {
    if (!Number.isSafeInteger(start) || start < 0 || length > 16 * 1024 * 1024)
      throw Error('Invalid Matroska range');
    return this.read(start, start + length - 1);
  }
  async init() {
    if (this.meta) return this.meta;
    if (!this.metadataPromise)
      this.metadataPromise = this.loadMetadata().catch((e) => {
        this.metadataPromise = null;
        throw e;
      });
    return this.metadataPromise;
  }
  async loadMetadata() {
    if (this.meta) return this.meta;
    const head = await this.range(0, 256 * 1024);
    const segment = elements(head).find((e) => e.id === 0x18538067);
    if (!segment) throw Error('Not a Matroska file');
    const base = segment.data,
      entries = elements(head, base),
      seek = entries.find((e) => e.id === 0x114d9b74);
    const locations = {};
    if (seek)
      for (let s of children(head, seek)) {
        let id = byId(head, s, 0x53ab),
          pos = byId(head, s, 0x53ac);
        if (id && pos) locations[value(head, id)] = base + value(head, pos);
      }
    const load = async (id, limit) => {
      let e = entries.find((x) => x.id === id),
        b = head;
      if (e && e.end <= head.length) return { b, e };
      const pos = locations[id];
      if (pos === undefined) return null;
      b = await this.range(pos, 32);
      e = elements(b)[0];
      if (!e || e.id !== id || e.end > limit) throw Error('Unsupported Matroska metadata size');
      b = await this.range(pos, e.end);
      return { b, e: elements(b)[0] };
    };
    let scale = 1000000;
    const info = await load(0x1549a966, 1024 * 1024);
    if (info) {
      let e = byId(info.b, info.e, 0x2ad7b1);
      if (e) scale = value(info.b, e);
    }
    const tracks = await load(0x1654ae6b, 1024 * 1024),
      trackList = [];
    if (tracks)
      for (let t of children(tracks.b, tracks.e)) {
        if (t.id !== 0xae) continue;
        let num = byId(tracks.b, t, 0xd7),
          type = byId(tracks.b, t, 0x83),
          codec = byId(tracks.b, t, 0x86);
        if (num && type && codec) {
          const duration = byId(tracks.b, t, 0x23e383),
            privateData = byId(tracks.b, t, 0x63a2),
            delay = byId(tracks.b, t, 0x56aa),
            audio = byId(tracks.b, t, 0xe1),
            frequency = audio && byId(tracks.b, audio, 0xb5),
            channels = audio && byId(tracks.b, audio, 0x9f),
            encoding = byId(tracks.b, t, 0x6d80),
            entry = encoding && byId(tracks.b, encoding, 0x6240),
            compression = entry && byId(tracks.b, entry, 0x5034),
            algorithm = compression && byId(tracks.b, compression, 0x4254),
            settings = compression && byId(tracks.b, compression, 0x4255);
          trackList.push({
            number: value(tracks.b, num),
            type: value(tracks.b, type),
            codec: tracks.b.toString('utf8', codec.data, codec.end),
            subtitleHeader:
              privateData &&
              /^S_TEXT\/(ASS|SSA)$/.test(tracks.b.toString('utf8', codec.data, codec.end))
                ? tracks.b.toString('utf8', privateData.data, privateData.end)
                : '',
            defaultDuration: duration ? value(tracks.b, duration) / 1e9 : 0,
            codecDelay: delay ? value(tracks.b, delay) / 1e9 : 0,
            sampleRate: frequency
              ? frequency.size === 8
                ? tracks.b.readDoubleBE(frequency.data)
                : tracks.b.readFloatBE(frequency.data)
              : 48000,
            channels: channels ? value(tracks.b, channels) : 2,
            compression: compression ? (algorithm ? value(tracks.b, algorithm) : 0) : null,
            headerStrip: settings ? tracks.b.subarray(settings.data, settings.end) : null,
          });
        }
      }
    const cues = await load(0x1c53bb6b, 16 * 1024 * 1024),
      points = [];
    if (cues)
      for (let c of children(cues.b, cues.e)) {
        if (c.id !== 0xbb) continue;
        let tm = byId(cues.b, c, 0xb3);
        if (!tm) continue;
        for (let cp of children(cues.b, c).filter((e) => e.id === 0xb7)) {
          let pos = byId(cues.b, cp, 0xf1);
          if (pos)
            points.push({
              time: (value(cues.b, tm) * scale) / 1e9,
              offset: base + value(cues.b, pos),
              track: byId(cues.b, cp, 0xf7) ? value(cues.b, byId(cues.b, cp, 0xf7)) : 0,
              relative: byId(cues.b, cp, 0xf0) ? value(cues.b, byId(cues.b, cp, 0xf0)) : 0,
            });
        }
      }
    points.sort((a, b) => a.time - b.time);
    this.meta = {
      scale,
      tracks: trackList,
      points,
      segmentEnd: Number.isSafeInteger(segment.end) ? segment.end : Number.MAX_SAFE_INTEGER,
      attachmentsOffset:
        locations[0x1941a469] !== undefined
          ? locations[0x1941a469]
          : (entries.find((entry) => entry.id === 0x1941a469) || {}).start,
    };
    return this.meta;
  }
  async subtitles(trackIndex, time) {
    const meta = await this.init();
    const track = meta.tracks[trackIndex];
    if (!track || track.type !== 17) throw Error('Subtitle track not found');
    if (!['S_TEXT/UTF8', 'S_TEXT/ASS', 'S_TEXT/SSA'].includes(track.codec))
      throw Error('Only text subtitles supported');
    if (!meta.points.length) throw Error('Matroska has no seek index');
    let i = 0;
    while (i + 1 < meta.points.length && meta.points[i + 1].time <= Math.max(0, time - 12)) i++;
    let start = meta.points[i].offset,
      key = start + ':' + track.number;
    if (this.cache.has(key)) return this.cache.get(key);
    let b = await this.range(start, 4 * 1024 * 1024),
      out = [];
    for (let cl of elements(b)) {
      if (cl.id !== 0x1f43b675) continue;
      const ce = children(b, cl),
        te = ce.find((e) => e.id === 0xe7),
        clusterTime = te ? value(b, te) : 0;
      for (let group of ce) {
        if (group.id !== 0xa0 && group.id !== 0xa3) continue;
        const block = group.id === 0xa3 ? group : byId(b, group, 0xa1);
        if (!block || block.end > b.length) continue;
        const tn = vint(b, block.data, false);
        if (!tn || tn.value !== track.number) continue;
        const p = block.data + tn.length;
        if (p + 3 > block.end) continue;
        if (b[p + 2] & 6) continue;
        let delta = b.readInt16BE(p),
          text = b.toString('utf8', p + 3, block.end),
          duration = group.id === 0xa0 ? byId(b, group, 0x9b) : null;
        if (track.codec !== 'S_TEXT/UTF8') text = text.split(',').slice(8).join(',');
        text = text
          .replace(/\{[^}]*\}/g, '')
          .replace(/\\[Nn]/g, '\n')
          .replace(/<[^>]*>/g, '');
        const st = ((clusterTime + delta) * meta.scale) / 1e9;
        out.push({
          start: st,
          end: st + (duration ? (value(b, duration) * meta.scale) / 1e9 : 5),
          text,
        });
      }
    }
    const result = {
      cues: out,
      track: track.codec,
      windowStart: meta.points[i].time,
      windowEnd: meta.points[Math.min(i + 1, meta.points.length - 1)].time,
    };
    this.cache.set(key, result);
    while (this.cache.size > 4) this.cache.delete(this.cache.keys().next().value);
    return result;
  }
  async indexedSubtitles(trackIndex, time, cancelled) {
    const meta = await this.init(),
      track = meta.tracks[trackIndex];
    if (track && track.codec === 'S_HDMV/PGS') {
      if (!this.pgsReader) {
        const { MatroskaPgsReader } = require('./matroska-pgs');
        this.pgsReader = new MatroskaPgsReader(this);
      }
      return this.pgsReader.subtitles(trackIndex, time, cancelled);
    }
    if (
      !track ||
      track.type !== 17 ||
      !['S_TEXT/UTF8', 'S_TEXT/ASS', 'S_TEXT/SSA'].includes(track.codec)
    )
      throw Error('Unsupported subtitle track');
    const points = meta.points.filter((p) => p.track === track.number && p.relative > 0);
    if (!points.length) throw Error('Subtitle track has no seek index');
    let index = 0;
    while (index + 1 < points.length && points[index + 1].time <= time) index++;
    const selected = points.slice(Math.max(0, index - 2), Math.min(points.length, index + 6)),
      out = [];
    for (const point of selected) {
      const key = track.number + ':' + point.offset + ':' + point.relative;
      if (this.cache.has(key)) {
        out.push(this.cache.get(key));
        continue;
      }
      const head = await this.range(point.offset, 16),
        cluster = elements(head)[0];
      if (!cluster || cluster.id !== 0x1f43b675) throw Error('Invalid subtitle cluster');
      const at = point.offset + cluster.data + point.relative;
      let b = await this.range(at, 32),
        group = elements(b)[0];
      if (!group || group.end > 256 * 1024) throw Error('Invalid subtitle block');
      b = await this.range(at, group.end);
      group = elements(b)[0];
      const block = group.id === 0xa3 ? group : byId(b, group, 0xa1);
      if (!block) continue;
      const num = vint(b, block.data, false);
      if (!num || num.value !== track.number) continue;
      const data = block.data + num.length;
      if (data + 3 > block.end || b[data + 2] & 6) continue;
      const packet = b.toString('utf8', data + 3, block.end);
      let text = packet;
      if (track.codec !== 'S_TEXT/UTF8') text = text.split(',').slice(8).join(',');
      text = text
        .replace(/\{[^}]*\}/g, '')
        .replace(/\\[Nn]/g, '\n')
        .replace(/<[^>]*>/g, '');
      const duration = group.id === 0xa0 ? byId(b, group, 0x9b) : null;
      const cue = {
        start: point.time,
        end: point.time + (duration ? (value(b, duration) * meta.scale) / 1e9 : 5),
        text,
        assPacket: track.codec === 'S_TEXT/UTF8' ? undefined : packet,
      };
      this.cache.set(key, cue);
      out.push(cue);
    }
    while (this.cache.size > 100) this.cache.delete(this.cache.keys().next().value);
    return {
      cues: out,
      track: track.codec,
      assHeader: track.subtitleHeader || undefined,
      windowStart: points[index].time,
      windowEnd: points[Math.min(points.length - 1, index + 4)].time,
    };
  }
}
module.exports = { MatroskaReader, vint, elements };
