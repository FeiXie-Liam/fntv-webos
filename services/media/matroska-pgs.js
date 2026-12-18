'use strict';
const { vint, elements } = require('./matroska');
const { MatroskaAudioReader } = require('./matroska-audio');
const { PgsDecoder, segments, pgsWindow } = require('./pgs');

// Reuse the bounded EBML header/page reader. Large compressed video blocks are skipped by size.
class MatroskaPgsReader {
  constructor(metadata) {
    this.metadata = metadata;
    this.reader = new MatroskaAudioReader(metadata);
    this.cache = null;
  }
  async subtitles(trackIndex, time, cancelled) {
    if (cancelled && cancelled()) throw Error('PGS read cancelled');
    const meta = await this.metadata.init(),
      track = meta.tracks[trackIndex];
    if (!track || track.type !== 17 || track.codec !== 'S_HDMV/PGS')
      throw Error('Unsupported PGS track');
    if (track.compression !== null && track.compression !== undefined && track.compression !== 3)
      throw Error('Unsupported PGS compression');
    if (
      this.cache &&
      this.cache.track === trackIndex &&
      time >= this.cache.result.windowStart &&
      time < this.cache.result.windowEnd - 2
    )
      return this.cache.result;
    let scanBytes = 0;
    const reader = new MatroskaAudioReader({
      init: () => this.metadata.init(),
      range: (start, length) => {
        scanBytes += length;
        if (scanBytes > 8 * 1024 * 1024) throw Error('PGS seek range reads exceed limit');
        return this.metadata.range(start, length);
      },
    });
    reader.pages = this.reader.pages;
    reader.pageSize = 16384;
    let decoder = new PgsDecoder(),
      ready = false,
      frames = [],
      payloadBytes = 0;
    const consume = (payload, timestamp) => {
      payloadBytes += payload.length;
      if (payloadBytes > 16 * 1024 * 1024) throw Error('PGS seek data exceeds limit');
      if (track.headerStrip) payload = Buffer.concat([track.headerStrip, payload]);
      for (const segment of segments(payload, timestamp)) {
        if (segment.type === 0x16 && segment.data.length >= 8 && segment.data[7] & 0xc0) {
          if (!ready) decoder = new PgsDecoder();
          ready = true;
        }
        if (!ready) continue;
        const frame = decoder.segment(segment.type, segment.data, segment.time);
        if (frame) frames.push(frame);
        // Retain a short history plus future frames; old compressed glyphs need not accumulate.
        while (frames.length > 1 && frames[1].start <= time) frames.shift();
        if (frames.length > 64) throw Error('PGS display set limit exceeded');
      }
    };
    const indexed = meta.points.filter((p) => p.track === track.number && p.relative > 0);
    if (indexed.length) {
      let index = 0;
      while (index + 1 < indexed.length && indexed[index + 1].time <= time) index++;
      const points = indexed.slice(Math.max(0, index - 32), index + 10);
      for (const point of points) {
        if (cancelled && cancelled()) throw Error('PGS read cancelled');
        const cluster = await reader.header(point.offset, cancelled);
        if (!cluster || cluster.id !== 0x1f43b675) throw Error('Invalid PGS cluster');
        const at = cluster.data + point.relative,
          header = await reader.header(at, cancelled);
        if (!header || header.end > cluster.end || header.end - at > 2 * 1024 * 1024)
          throw Error('PGS block exceeds limit');
        const bytes = await reader.read(at, header.end - at, cancelled),
          group = elements(bytes)[0];
        const block =
          group.id === 0xa3
            ? group
            : elements(bytes, group.data, group.end).find((e) => e.id === 0xa1);
        if (!block) continue;
        const number = vint(bytes, block.data, false),
          start = number && block.data + number.length;
        if (
          !number ||
          number.value !== track.number ||
          start + 3 > block.end ||
          bytes[start + 2] & 6
        )
          throw Error('Invalid PGS block');
        consume(bytes.subarray(start + 3, block.end), point.time);
      }
    } else {
      if (!meta.points.length) throw Error('PGS track has no seek index');
      const subtitlePoints = meta.points.filter((p) => p.track === track.number);
      const points = (subtitlePoints.length ? subtitlePoints : meta.points).filter(
        (p, i, list) => !i || p.offset !== list[i - 1].offset,
      );
      let index = 0;
      while (index + 1 < points.length && points[index + 1].time <= Math.max(0, time - 60)) index++;
      let at = points[index].offset,
        clusterTime = 0,
        clusterEnd = at,
        steps = 0,
        clusters = 0;
      while (at < meta.segmentEnd && steps++ < 20000 && clusters < 128) {
        if (cancelled && cancelled()) throw Error('PGS read cancelled');
        const e = await reader.header(at, cancelled);
        if (!e) break;
        at = e.end;
        if (e.id === 0x1f43b675) {
          at = e.data;
          clusterEnd = e.end;
          clusters++;
          continue;
        }
        if (e.id === 0xe7) {
          if (e.size < 1 || e.size > 8) throw Error('Invalid PGS cluster timecode');
          const b = await reader.read(e.data, e.size, cancelled);
          clusterTime = 0;
          for (const byte of b) clusterTime = clusterTime * 256 + byte;
          if ((clusterTime * meta.scale) / 1e9 > time + 20) break;
        } else if (e.id === 0xa3 || e.id === 0xa0) {
          let block = e;
          if (e.id === 0xa0) {
            let childAt = e.data;
            while (childAt < e.end) {
              const child = await reader.header(childAt, cancelled);
              if (!child || child.end > e.end) throw Error('Invalid PGS block group');
              if (child.id === 0xa1) {
                block = child;
                break;
              }
              childAt = child.end;
            }
          }
          if (block.id !== 0xa3 && block.id !== 0xa1) continue;
          const head = await reader.read(block.data, Math.min(12, block.size), cancelled);
          const number = vint(head, 0, false);
          if (!number || number.value !== track.number) continue;
          if (
            number.length + 3 > head.length ||
            head[number.length + 2] & 6 ||
            block.size > 2 * 1024 * 1024
          )
            throw Error('Invalid PGS packet');
          const timestamp = ((clusterTime + head.readInt16BE(number.length)) * meta.scale) / 1e9;
          const payload = await reader.read(
            block.data + number.length + 3,
            block.size - number.length - 3,
            cancelled,
          );
          consume(payload, timestamp);
        } else if (at > clusterEnd && e.id !== 0x1c53bb6b) break;
        if (steps % 128 === 0) await new Promise((resolve) => setImmediate(resolve));
      }
      if (steps >= 20000 || clusters >= 128) throw Error('PGS seek scan exceeds limit');
    }
    if (!ready) throw Error('PGS seek could not locate an acquisition display set');
    frames.sort((a, b) => a.start - b.start);
    const result = pgsWindow(frames, time);
    this.cache = { track: trackIndex, result };
    return result;
  }
}
module.exports = { MatroskaPgsReader };
