'use strict';
const { deflateSync } = require('zlib');

const MAX_PIXELS = 4 * 1024 * 1024,
  MAX_OBJECT_BYTES = 8 * 1024 * 1024;
const crcTable = Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function pngChunk(type, bytes) {
  const body = Buffer.concat([Buffer.from(type), bytes]),
    out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(bytes.length, 0);
  body.copy(out, 4);
  let crc = 0xffffffff;
  for (const byte of body) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, out.length - 4);
  return out;
}
function encodePng(width, height, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++)
    rgba.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(rows, { level: 1 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
function decodeRle(object, palette) {
  const { width, height, data } = object;
  if (!width || !height || width * height > MAX_PIXELS)
    throw Error('PGS bitmap dimensions exceed limit');
  const rgba = Buffer.alloc(width * height * 4);
  let x = 0,
    y = 0,
    at = 0;
  while (at < data.length) {
    if (y >= height) throw Error('PGS bitmap has excess rows');
    let color = data[at++],
      count = 1;
    if (!color) {
      if (at >= data.length) throw Error('Truncated PGS run');
      const control = data[at++];
      if (!control) {
        x = 0;
        y++;
        continue;
      }
      count = control & 63;
      if (control & 64) {
        if (at >= data.length) throw Error('Truncated PGS long run');
        count = count * 256 + data[at++];
      }
      if (control & 128) {
        if (at >= data.length) throw Error('Truncated PGS color');
        color = data[at++];
      }
    }
    if (!count || x + count > width) throw Error('Invalid PGS run length');
    const value = palette[color];
    if (color && !value) throw Error('PGS palette entry missing');
    if (value) for (let i = 0; i < count; i++) value.copy(rgba, (y * width + x + i) * 4);
    x += count;
  }
  if (y < height && !(y === height - 1 && x === width)) throw Error('Truncated PGS bitmap');
  return rgba;
}
function segments(bytes, time = 0) {
  const result = [];
  let at = 0;
  while (at < bytes.length) {
    const sup = bytes[at] === 0x50 && bytes[at + 1] === 0x47,
      header = sup ? 13 : 3;
    if (at + header > bytes.length) throw Error('Truncated PGS segment header');
    const timestamp = sup ? bytes.readUInt32BE(at + 2) / 90000 : time;
    const type = bytes[at + (sup ? 10 : 0)],
      length = bytes.readUInt16BE(at + header - 2);
    if (at + header + length > bytes.length) throw Error('Truncated PGS segment');
    result.push({ type, time: timestamp, data: bytes.subarray(at + header, at + header + length) });
    at += header + length;
  }
  return result;
}
class PgsDecoder {
  constructor() {
    this.objects = new Map();
    this.fragments = new Map();
    this.palettes = new Map();
    this.windows = new Map();
    this.composition = null;
    this.bytes = 0;
  }
  segment(type, data, time) {
    if (!Number.isFinite(time) || time < 0) throw Error('Invalid PGS timestamp');
    if (type === 0x16) {
      if (data.length < 11) throw Error('Truncated PGS composition');
      const width = data.readUInt16BE(0),
        height = data.readUInt16BE(2),
        count = data[10];
      if (!width || !height || width > 8192 || height > 4320 || count > 32)
        throw Error('Invalid PGS composition dimensions');
      if (data[7] & 0x80) {
        this.objects.clear();
        this.fragments.clear();
        this.palettes.clear();
        this.windows.clear();
        this.bytes = 0;
      }
      const objects = [];
      let at = 11;
      for (let i = 0; i < count; i++) {
        if (at + 8 > data.length) throw Error('Truncated PGS composition object');
        const object = {
          id: data.readUInt16BE(at),
          window: data[at + 2],
          x: data.readUInt16BE(at + 4),
          y: data.readUInt16BE(at + 6),
        };
        const cropped = data[at + 3] & 0x80;
        at += 8;
        if (cropped) {
          if (at + 8 > data.length) throw Error('Truncated PGS crop');
          object.crop = {
            x: data.readUInt16BE(at),
            y: data.readUInt16BE(at + 2),
            width: data.readUInt16BE(at + 4),
            height: data.readUInt16BE(at + 6),
          };
          at += 8;
        }
        objects.push(object);
      }
      this.composition = { width, height, palette: data[9], objects };
    } else if (type === 0x14) {
      if (data.length < 2 || (data.length - 2) % 5) throw Error('Invalid PGS palette');
      const palette = (this.palettes.get(data[0]) || []).slice();
      const hd = !this.composition || this.composition.height > 576;
      const clamp = (n) => Math.min(255, Math.max(0, Math.round(n)));
      for (let at = 2; at < data.length; at += 5) {
        const y = 1.164383 * (data[at + 1] - 16),
          cr = data[at + 2] - 128,
          cb = data[at + 3] - 128;
        palette[data[at]] = Buffer.from([
          clamp(y + (hd ? 1.792741 : 1.596027) * cr),
          clamp(y - (hd ? 0.213249 : 0.391762) * cb - (hd ? 0.532909 : 0.812968) * cr),
          clamp(y + (hd ? 2.112402 : 2.017232) * cb),
          data[at + 4],
        ]);
      }
      this.palettes.set(data[0], palette);
    } else if (type === 0x15) {
      if (data.length < 4) throw Error('Truncated PGS object');
      const id = data.readUInt16BE(0),
        first = data[3] & 0x80,
        last = data[3] & 0x40;
      let fragment = this.fragments.get(id),
        at = 4;
      if (first) {
        if (data.length < 11) throw Error('Truncated PGS object dimensions');
        const size = data.readUIntBE(4, 3) - 4,
          width = data.readUInt16BE(7),
          height = data.readUInt16BE(9);
        if (size < 0 || size > MAX_OBJECT_BYTES || !width || !height || width * height > MAX_PIXELS)
          throw Error('PGS object exceeds limit');
        if (fragment) this.bytes -= fragment.length;
        const previous = this.objects.get(id);
        if (previous) {
          this.bytes -= previous.data.length;
          this.objects.delete(id);
        }
        fragment = { width, height, size, version: data[2], parts: [], length: 0 };
        this.fragments.set(id, fragment);
        at = 11;
      }
      if (!fragment || fragment.version !== data[2])
        throw Error('PGS object fragment without matching start');
      // Copy only the object bytes so a short subtitle cannot retain a whole movie range buffer.
      const part = Buffer.from(data.subarray(at));
      fragment.parts.push(part);
      fragment.length += part.length;
      this.bytes += part.length;
      if (
        fragment.length > fragment.size ||
        this.bytes > 16 * 1024 * 1024 ||
        this.objects.size + this.fragments.size > 256
      )
        throw Error('PGS object cache exceeds limit');
      if (last) {
        if (fragment.length !== fragment.size) throw Error('Incomplete PGS object');
        this.objects.set(id, {
          width: fragment.width,
          height: fragment.height,
          data: Buffer.concat(fragment.parts),
        });
        this.fragments.delete(id);
      }
    } else if (type === 0x17) {
      if (!data.length || data.length !== 1 + data[0] * 9) throw Error('Invalid PGS windows');
      this.windows.clear();
      for (let at = 1; at < data.length; at += 9)
        this.windows.set(data[at], {
          x: data.readUInt16BE(at + 1),
          y: data.readUInt16BE(at + 3),
          width: data.readUInt16BE(at + 5),
          height: data.readUInt16BE(at + 7),
        });
    } else if (type === 0x80) {
      if (!this.composition) throw Error('PGS composition missing');
      const composition = this.composition,
        palette = this.palettes.get(composition.palette);
      const objects = composition.objects.map((placement) => {
        const bitmap = this.objects.get(placement.id);
        if (!bitmap || !palette) throw Error('PGS acquisition data missing');
        return { ...placement, bitmap, palette, clip: this.windows.get(placement.window) };
      });
      return { start: time, width: composition.width, height: composition.height, objects };
    }
    return null;
  }
  feed(bytes, time) {
    return segments(bytes, time)
      .map((s) => this.segment(s.type, s.data, s.time))
      .filter(Boolean);
  }
}
function renderPgs(frame) {
  let pixels = 0;
  const images = frame.objects
    .map((object) => {
      const b = object.bitmap,
        crop = object.crop || { x: 0, y: 0, width: b.width, height: b.height };
      if (
        !crop.width ||
        !crop.height ||
        crop.x + crop.width > b.width ||
        crop.y + crop.height > b.height
      )
        throw Error('PGS crop exceeds bitmap');
      const clip = object.clip || { x: 0, y: 0, width: frame.width, height: frame.height };
      const x = Math.max(0, object.x, clip.x),
        y = Math.max(0, object.y, clip.y);
      const width = Math.min(frame.width, object.x + crop.width, clip.x + clip.width) - x;
      const height = Math.min(frame.height, object.y + crop.height, clip.y + clip.height) - y;
      if (width <= 0 || height <= 0) return null;
      pixels += b.width * b.height;
      if (pixels > MAX_PIXELS * 2) throw Error('PGS frame exceeds pixel limit');
      const rgba = decodeRle(b, object.palette),
        clipped = Buffer.alloc(width * height * 4);
      const sx = crop.x + x - object.x,
        sy = crop.y + y - object.y;
      for (let row = 0; row < height; row++)
        rgba.copy(
          clipped,
          row * width * 4,
          ((sy + row) * b.width + sx) * 4,
          ((sy + row) * b.width + sx + width) * 4,
        );
      return { x, y, width, height, png: encodePng(width, height, clipped).toString('base64') };
    })
    .filter(Boolean);
  return { start: frame.start, width: frame.width, height: frame.height, images };
}
function pgsWindow(frames, time, until = time + 20) {
  let index = -1;
  for (let i = 0; i < frames.length && frames[i].start <= time; i++) index = i;
  const chosen = frames.slice(Math.max(0, index), Math.max(0, index) + 8);
  const next = frames[Math.max(0, index) + 8];
  const end = Math.min(until, next ? next.start : until);
  const rendered = chosen
    .filter((frame) => frame.start < end)
    .map((frame) => {
      const at = frames.indexOf(frame),
        result = renderPgs(frame);
      result.end = Math.min(end, at + 1 < frames.length ? frames[at + 1].start : until);
      return result;
    });
  if (JSON.stringify(rendered).length > 4 * 1024 * 1024)
    throw Error('PGS subtitle response exceeds limit');
  return {
    cues: [],
    bitmapFrames: rendered,
    track: 'S_HDMV/PGS',
    windowStart: time,
    windowEnd: Math.max(time + 0.25, end),
  };
}
async function parseSup(bytes, cancelled) {
  if (bytes.length > 64 * 1024 * 1024) throw Error('SUP file exceeds 64 MiB limit');
  const decoder = new PgsDecoder(),
    frames = [];
  let at = 0,
    count = 0,
    wrap = 0,
    previous = 0;
  while (at < bytes.length) {
    if (cancelled && cancelled()) throw Error('SUP read cancelled');
    if (at + 13 > bytes.length || bytes[at] !== 0x50 || bytes[at + 1] !== 0x47)
      throw Error('Invalid SUP segment header');
    const length = bytes.readUInt16BE(at + 11),
      pts = bytes.readUInt32BE(at + 2);
    if (at + 13 + length > bytes.length) throw Error('Truncated SUP segment');
    if (previous - pts > 0x80000000) wrap += 0x100000000;
    previous = pts;
    const frame = decoder.segment(
      bytes[at + 10],
      bytes.subarray(at + 13, at + 13 + length),
      (wrap + pts) / 90000,
    );
    if (frame) frames.push(frame);
    if (frames.length > 20000) throw Error('SUP display set limit exceeded');
    at += 13 + length;
    if (++count % 128 === 0) await new Promise((resolve) => setImmediate(resolve));
  }
  if (!frames.length) throw Error('SUP contains no display sets');
  return frames.sort((a, b) => a.start - b.start);
}
module.exports = { PgsDecoder, segments, decodeRle, renderPgs, pgsWindow, parseSup };
