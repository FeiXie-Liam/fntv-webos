'use strict';
const { vint } = require('./matroska');
// Read EBML headers and selected audio payloads; skip compressed video by its declared size.
class MatroskaAudioReader {
  constructor(metadata) {
    this.metadata = metadata;
    this.pages = new Map();
    this.pageSize = 65536;
  }
  async read(at, length, cancelled) {
    if (cancelled && cancelled()) throw Error('Audio read cancelled');
    if (
      !Number.isSafeInteger(at) ||
      at < 0 ||
      !Number.isSafeInteger(length) ||
      length < 0 ||
      length > 4 * 1024 * 1024 ||
      !Number.isSafeInteger(at + length)
    )
      throw Error('Invalid audio range');
    const meta = await this.metadata.init(),
      parts = [];
    let position = at;
    while (position < at + length) {
      if (cancelled && cancelled()) throw Error('Audio read cancelled');
      let cached = null;
      for (const [start, buffer] of this.pages)
        if (position >= start && position < start + buffer.length) {
          cached = { start, buffer };
          break;
        }
      if (!cached) {
        const remaining = meta.segmentEnd - position;
        if (remaining <= 0) break;
        let buffer;
        try {
          buffer = await this.metadata.range(position, Math.min(this.pageSize, remaining));
        } catch (e) {
          if (e.statusCode === 416) break;
          throw e;
        }
        if (cancelled && cancelled()) throw Error('Audio read cancelled');
        if (!buffer.length) break;
        cached = { start: position, buffer };
        this.pages.set(position, buffer);
        while (this.pages.size > 16) this.pages.delete(this.pages.keys().next().value);
      }
      const offset = position - cached.start,
        count = Math.min(at + length - position, cached.buffer.length - offset);
      parts.push(cached.buffer.subarray(offset, offset + count));
      position += count;
    }
    return parts.length === 1 ? parts[0] : Buffer.concat(parts);
  }

  async header(at, cancelled) {
    const b = await this.read(at, 16, cancelled),
      id = vint(b, 0, true);
    if (!id) return null;
    const size = vint(b, id.length, false);
    if (!size) return null;
    const data = at + id.length + size.length,
      unknown = size.value === Math.pow(2, size.length * 7) - 1;
    let end = data + size.value;
    if (unknown) {
      if (id.value !== 0x1f43b675) throw Error('Unsupported unknown audio element size');
      end = (await this.metadata.init()).segmentEnd;
    }
    if (!Number.isSafeInteger(end) || end <= at) throw Error('Invalid audio element size');
    return { id: id.value, start: at, data, end, size: size.value };
  }
  packets(b, block, track, clusterTime, scale, duration) {
    const number = vint(b, 0, false);
    if (!number || number.value !== track.number || number.length + 3 > b.length) return [];
    const delta = b.readInt16BE(number.length),
      flags = b[number.length + 2],
      lace = (flags >> 1) & 3;
    let at = number.length + 3,
      sizes = [];
    if (lace) {
      if (at >= b.length) throw Error('Invalid audio lacing');
      const count = b[at++] + 1;
      if (lace === 2) {
        const size = (b.length - at) / count;
        if (!Number.isInteger(size)) throw Error('Invalid fixed audio lacing');
        sizes = Array(count).fill(size);
      } else {
        let sum = 0,
          last = 0;
        for (let i = 0; i < count - 1; i++) {
          let size;
          if (lace === 1) {
            size = 0;
            let value;
            do {
              if (at >= b.length) throw Error('Invalid Xiph lacing');
              value = b[at++];
              size += value;
            } while (value === 255);
          } else {
            const n = vint(b, at, false);
            if (!n) throw Error('Invalid EBML lacing');
            at += n.length;
            size = i === 0 ? n.value : last + n.value - (Math.pow(2, n.length * 7 - 1) - 1);
          }
          if (!Number.isSafeInteger(size) || size < 0) throw Error('Invalid audio lace size');
          sizes.push(size);
          sum += size;
          last = size;
        }
        sizes.push(b.length - at - sum);
      }
    } else sizes = [b.length - at];
    const result = [];
    let timestamp = ((clusterTime + delta) * scale) / 1e9 - track.codecDelay;
    for (const size of sizes) {
      if (size < 0 || at + size > b.length) throw Error('Invalid audio packet size');
      let data = b.subarray(at, at + size);
      at += size;
      if (track.headerStrip) data = Buffer.concat([track.headerStrip, data]);
      let seconds = duration ? duration / sizes.length : track.defaultDuration;
      if (!seconds) {
        let sampleRate = track.sampleRate,
          samples =
            track.codec === 'A_TRUEHD'
              ? (40 * sampleRate) / (sampleRate % 44100 === 0 ? 44100 : 48000)
              : 512;
        if (
          track.codec.startsWith('A_DTS') &&
          data.length >= 10 &&
          data.readUInt32BE(0) === 0x7ffe8001
        ) {
          samples = ((((data[4] & 1) << 6) | (data[5] >> 2)) + 1) * 32;
          const rates = [
            0, 8000, 16000, 32000, 0, 0, 11025, 22050, 44100, 0, 0, 12000, 24000, 48000, 96000,
            192000,
          ];
          sampleRate = rates[(data[8] >> 2) & 15] || sampleRate;
        }
        seconds = samples / sampleRate;
      }
      result.push({ timestamp, duration: seconds, data });
      timestamp += seconds;
    }
    return result;
  }
  async chunk(trackIndex, time, seconds, cursor, cancelled) {
    const meta = await this.metadata.init(),
      track = meta.tracks[trackIndex];
    if (!track || track.type !== 2 || !/^A_(DTS(?:\/.*)?|TRUEHD|AC3|EAC3)$/.test(track.codec))
      throw Error('Unsupported indexed audio codec');
    if (track.compression !== null && track.compression !== 3)
      throw Error('Unsupported audio compression');
    if (!meta.points.length) throw Error('Audio has no seek index');
    let state;
    if (cursor) {
      if (
        !Number.isSafeInteger(cursor.offset) ||
        cursor.offset < 0 ||
        cursor.offset > meta.segmentEnd ||
        !Number.isSafeInteger(cursor.clusterTime) ||
        cursor.clusterTime < 0 ||
        !Number.isSafeInteger(cursor.clusterEnd) ||
        cursor.clusterEnd < cursor.offset ||
        cursor.clusterEnd > meta.segmentEnd
      )
        throw Error('Invalid audio cursor');
      state = { ...cursor };
    } else {
      let lo = 0,
        hi = meta.points.length - 1;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (meta.points[mid].time <= time) lo = mid;
        else hi = mid - 1;
      }
      state = {
        offset: meta.points[lo].offset,
        clusterTime: 0,
        clusterEnd: meta.points[lo].offset,
      };
    }
    const packets = [],
      until = time + seconds;
    let total = 0,
      steps = 0,
      ended = false,
      needsSync = !cursor && track.codec === 'A_TRUEHD';
    while (packets.length < 4096 && total < 8 * 1024 * 1024 && steps++ < 20000) {
      if (cancelled && cancelled()) throw Error('Audio read cancelled');
      if (state.offset >= meta.segmentEnd) {
        ended = true;
        break;
      }
      const element = await this.header(state.offset, cancelled);
      if (!element) {
        ended = true;
        break;
      }
      if (element.id === 0x1f43b675) {
        state.clusterEnd = Math.min(element.end, meta.segmentEnd);
        state.offset = element.data;
        state.clusterTime = 0;
        continue;
      }
      if (state.offset >= state.clusterEnd) {
        state.offset = element.end;
        continue;
      }
      if (element.id === 0xe7) {
        const b = await this.read(element.data, element.size, cancelled);
        let value = 0;
        for (const byte of b) value = value * 256 + byte;
        state.clusterTime = value;
        state.offset = element.end;
        continue;
      }
      let block = element,
        duration = 0;
      if (element.id === 0xa0) {
        block = null;
        let offset = element.data;
        while (offset < element.end) {
          const child = await this.header(offset, cancelled);
          if (!child || child.end > element.end) throw Error('Invalid audio block group');
          if (child.id === 0xa1) block = child;
          else if (child.id === 0x9b) {
            const b = await this.read(child.data, child.size, cancelled);
            for (const byte of b) duration = duration * 256 + byte;
            duration *= meta.scale / 1e9;
          }
          offset = child.end;
        }
      } else if (element.id !== 0xa3) {
        state.offset = element.end;
        continue;
      }
      if (block) {
        const b = await this.read(block.data, Math.min(16, block.size), cancelled),
          number = vint(b, 0, false);
        if (number && number.value === track.number) {
          if (number.length + 3 > b.length) throw Error('Invalid audio block');
          const timestamp =
            ((state.clusterTime + b.readInt16BE(number.length)) * meta.scale) / 1e9 -
            track.codecDelay;
          if (timestamp >= until && packets.length) break;
          const lace = (b[number.length + 2] >> 1) & 3,
            count = lace ? b[number.length + 3] + 1 : 1,
            estimate =
              duration ||
              count *
                (track.defaultDuration ||
                  (track.codec === 'A_TRUEHD'
                    ? 40 / (track.sampleRate % 44100 === 0 ? 44100 : 48000)
                    : 2048 / track.sampleRate));
          if (timestamp + estimate < time - 0.15) {
            state.offset = element.end;
            continue;
          }
          const data = await this.read(block.data, block.size, cancelled),
            parsed = this.packets(data, block, track, state.clusterTime, meta.scale, duration);
          for (const packet of parsed) {
            if (needsSync) {
              const marker = packet.data.length >= 8 ? packet.data.readUInt32BE(4) : 0;
              if (marker !== 0xf8726fba && marker !== 0xf8726fbb) continue;
              needsSync = false;
            }
            packets.push(packet);
            total += packet.data.length;
          }
        }
      }
      state.offset = element.end;
    }
    if (steps >= 20000) throw Error('Audio scan limit exceeded');
    return {
      codec: track.codec,
      sampleRate: track.sampleRate,
      channels: track.channels,
      packets,
      cursor: ended ? null : state,
      ended,
    };
  }
}
function encodeAudioChunk(chunk) {
  const metadata = {
      codec: chunk.codec,
      sampleRate: chunk.sampleRate,
      channels: chunk.channels,
      cursor: chunk.cursor,
      ended: chunk.ended,
      packets: chunk.packets.map((p) => ({
        timestamp: p.timestamp,
        duration: p.duration,
        length: p.data.length,
      })),
    },
    header = Buffer.from(JSON.stringify(metadata)),
    prefix = Buffer.alloc(4);
  prefix.writeUInt32LE(header.length);
  return Buffer.concat([prefix, header, ...chunk.packets.map((p) => p.data)]);
}
module.exports = { MatroskaAudioReader, encodeAudioChunk };
