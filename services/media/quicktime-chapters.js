'use strict';
// Only follow explicit tref/chap references. Ordinary subtitle tracks must
// never cause chapter-based skipping. All reads share the caller's budget.
const one = (list, type) => list.find((entry) => entry.type === type);
function valid(condition) {
  if (!condition) throw Error('QuickTime 章节索引无效或不支持');
}
function timeField(bytes) {
  valid(bytes[0] === 0 || bytes[0] === 1);
  const offset = bytes[0] === 1 ? 20 : 12;
  valid(bytes.length >= offset + 4);
  const value = bytes.readUInt32BE(offset);
  valid(value > 0);
  return value;
}
function table(bytes, width, offset = 8) {
  valid(bytes.length >= offset && bytes[0] === 0);
  const count = bytes.readUInt32BE(offset - 4);
  valid(count > 0 && count <= 512 && bytes.length === offset + count * width);
  return Array.from({ length: count }, (_, index) => offset + index * width);
}
function title(bytes) {
  valid(bytes.length >= 2);
  const size = bytes.readUInt16BE(0);
  valid(size <= bytes.length - 2);
  let data = bytes.subarray(2, size + 2);
  let encoding = 'utf8';
  if (size >= 2 && [0xfeff, 0xfffe].includes(data.readUInt16BE(0))) {
    valid(size % 2 === 0);
    encoding = 'utf16le';
    const big = data.readUInt16BE(0) === 0xfeff;
    data = Buffer.from(data.subarray(2));
    if (big) data.swap16();
  }
  return data
    .toString(encoding)
    .replace(/^\ufeff|\0/g, '')
    .slice(0, 240);
}
async function quickTimeChapters(movie, boxes, get, total) {
  const children = (box) => (box ? boxes(box.data, box.end) : []);
  const body = async (box, limit = 16384) => {
    valid(box && box.end > box.data && box.end - box.data <= limit);
    return get(box.data, box.end - box.data);
  };
  const ids = new Set(),
    tracks = [];
  for (const track of movie.filter((item) => item.type === 'trak')) {
    const entries = await children(track);
    const ref = one(await children(one(entries, 'tref')), 'chap');
    if (ref) {
      const links = await body(ref, 512);
      valid(links.length % 4 === 0);
      for (let i = 0; i < links.length; i += 4) ids.add(links.readUInt32BE(i));
    }
    tracks.push(entries);
  }
  if (!ids.size) return [];
  for (const track of tracks) {
    const tkhd = one(track, 'tkhd');
    if (!tkhd || !ids.has(timeField(await body(tkhd, 256)))) continue;
    const media = await children(one(track, 'mdia'));
    const handler = await body(one(media, 'hdlr'), 4096);
    if (!['text', 'sbtl', 'subt'].includes(handler.toString('latin1', 8, 12))) continue;
    const scale = timeField(await body(one(media, 'mdhd'), 128));
    let shift = 0,
      stop = Infinity;
    const edits = one(await children(one(track, 'edts')), 'elst');
    if (edits) {
      const movieScale = timeField(await body(one(movie, 'mvhd'), 256));
      const edit = await body(edits, 64),
        wide = edit[0] === 1;
      valid(wide || edit[0] === 0);
      const width = wide ? 20 : 12,
        count = edit.readUInt32BE(4);
      valid((count === 1 || count === 2) && edit.length === 8 + width * count);
      for (let i = 0; i < count; i++) {
        const pos = 8 + i * width;
        const duration = wide ? Number(edit.readBigUInt64BE(pos)) : edit.readUInt32BE(pos);
        const start = wide ? Number(edit.readBigInt64BE(pos + 8)) : edit.readInt32BE(pos + 4);
        valid(
          Number.isSafeInteger(duration) &&
            Number.isSafeInteger(start) &&
            edit.readUInt32BE(pos + width - 4) === 65536,
        );
        if (i < count - 1) {
          valid(start === -1);
          shift = duration / movieScale;
        } else {
          valid(start >= 0);
          if (duration) stop = shift + duration / movieScale;
          shift -= start / scale;
        }
      }
    }
    const info = await children(one(media, 'minf'));
    const samples = await children(one(info, 'stbl'));
    const description = await body(one(samples, 'stsd'));
    valid(
      description.length >= 24 &&
        description.readUInt32BE(4) === 1 &&
        description.readUInt32BE(8) >= 16 &&
        description.readUInt32BE(8) <= description.length - 8 &&
        description.readUInt16BE(22) === 1 &&
        !one(samples, 'ctts'),
    );
    if (!['text', 'tx3g'].includes(description.toString('latin1', 12, 16))) continue;
    const sizes = await body(one(samples, 'stsz'));
    valid(sizes.length >= 12);
    const fixed = sizes.readUInt32BE(4);
    const lengths = table(sizes, fixed ? 0 : 4, 12).map((pos) => fixed || sizes.readUInt32BE(pos));
    valid(lengths.every((n) => n >= 2 && n <= 65536));
    const times = await body(one(samples, 'stts'));
    const durations = [];
    for (const pos of table(times, 8)) {
      const n = times.readUInt32BE(pos),
        duration = times.readUInt32BE(pos + 4);
      valid(n > 0 && n + durations.length <= lengths.length && duration > 0);
      for (let i = 0; i < n; i++) durations.push(duration);
    }
    valid(durations.length === lengths.length);
    const wide = one(samples, 'co64');
    const chunks = await body(wide || one(samples, 'stco'));
    const offsets = table(chunks, wide ? 8 : 4).map((pos) =>
      wide ? Number(chunks.readBigUInt64BE(pos)) : chunks.readUInt32BE(pos),
    );
    const map = await body(one(samples, 'stsc'));
    const runs = table(map, 12).map((pos) => ({
      chunk: map.readUInt32BE(pos),
      count: map.readUInt32BE(pos + 4),
      index: map.readUInt32BE(pos + 8),
    }));
    valid(
      runs[0].chunk === 1 &&
        runs.every(
          (run, i) =>
            run.count > 0 &&
            run.chunk <= offsets.length &&
            run.index === 1 &&
            (!i || runs[i - 1].chunk < run.chunk),
        ),
    );
    const ranges = await boxes(0, total);
    const output = [];
    let cursor = 0,
      run = 0,
      time = 0;
    for (let i = 0; i < offsets.length; i++) {
      if (runs[run + 1]?.chunk === i + 1) run++;
      const count = runs[run].count,
        start = offsets[i];
      valid(cursor + count <= lengths.length && Number.isSafeInteger(start));
      const size = lengths.slice(cursor, cursor + count).reduce((a, b) => a + b, 0);
      valid(
        ranges.some((box) => box.type === 'mdat' && box.data <= start && start + size <= box.end),
      );
      const data = await get(start, size);
      let at = 0;
      for (let j = 0; j < count; j++, cursor++) {
        const from = time / scale + shift;
        time += durations[cursor];
        const end = Math.min(stop, time / scale + shift);
        valid(Number.isSafeInteger(time) && end <= 7 * 86400);
        if (end > 0 && from < stop)
          output.push({
            title: title(data.subarray(at, at + lengths[cursor])),
            start: Math.max(0, from),
            end,
            depth: 0,
          });
        at += lengths[cursor];
      }
    }
    valid(cursor === lengths.length);
    return output;
  }
  return [];
}
module.exports = { quickTimeChapters };
