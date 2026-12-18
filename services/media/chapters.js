'use strict';
// Metadata only: skip media payloads, bound every read and never decode video.
const { vint } = require('./matroska');
const { quickTimeChapters } = require('./quicktime-chapters');
const children = (bytes, entry) => fields(bytes, entry.data, entry.end);
const value = (bytes, entry) => {
  if (entry.size > 8) throw Error('章节整数大小无效');
  let number = 0;
  for (let at = entry.data; at < entry.end; at++) number = number * 256 + bytes[at];
  return number;
};
const byId = (bytes, entry, id) => children(bytes, entry).find((field) => field.id === id);
const LIMIT = 2 * 1024 * 1024;
function fields(bytes, start = 0, end = bytes.length) {
  const list = [];
  for (let at = start; at < end; ) {
    const id = vint(bytes, at, true),
      size = id && vint(bytes, at + id.length, false);
    if (!size || list.length >= 4096) throw Error('章节元数据截断或数量超限');
    const data = at + id.length + size.length,
      next = data + size.value;
    if (!Number.isSafeInteger(next) || next > end || next < data) throw Error('章节元数据截断');
    list.push({ id: id.value, start: at, data, end: next, size: size.value });
    at = next;
  }
  return list;
}
function matroskaChapters(bytes) {
  const root = fields(bytes)[0];
  if (!root || root.id !== 0x1043a770) throw Error('无效的 Matroska 章节');
  const editions = fields(bytes, root.data, root.end).filter((entry) => entry.id === 0x45b9);
  const flag = (entry, id, fallback = 0) => {
    const field = byId(bytes, entry, id);
    return field ? value(bytes, field) : fallback;
  };
  const visible = editions.filter((edition) => !flag(edition, 0x45bd));
  const edition = visible.find((entry) => flag(entry, 0x45db)) || visible[0];
  if (!edition) return [];
  if (flag(edition, 0x45dd)) throw Error('有序章节会重排影片时间线，当前不支持');
  const result = [];
  let count = 0;
  const walk = (parent, depth) => {
    if (depth > 8) throw Error('章节嵌套层数超过限制');
    for (const atom of fields(bytes, parent.data, parent.end)) {
      if (atom.id !== 0xb6) continue;
      if (++count > 512) throw Error('章节数量超过 512');
      fields(bytes, atom.data, atom.end);
      if (!flag(atom, 0x4598, 1) || flag(atom, 0x98)) continue;
      if (byId(bytes, atom, 0x6e67) || byId(bytes, atom, 0x6ebc))
        throw Error('关联其他文件的章节暂不支持');
      const timestamp = (id) => {
        const entry = byId(bytes, atom, id);
        if (!entry) return null;
        if (entry.size < 1 || entry.size > 8) throw Error('章节时间戳无效');
        return value(bytes, entry) / 1e9;
      };
      const start = timestamp(0x91),
        end = timestamp(0x92);
      if (start === null || start < 0 || start > 7 * 86400 || (end !== null && end <= start))
        throw Error('章节时间范围无效');
      const displays = children(bytes, atom).filter((entry) => entry.id === 0x80);
      const display =
        displays.find((entry) => {
          const language = byId(bytes, entry, 0x437d) || byId(bytes, entry, 0x437c);
          return (
            language &&
            /^(zh|chi|zho|cmn|en|eng)(-|$)/i.test(
              bytes.toString('utf8', language.data, language.end),
            )
          );
        }) || displays[0];
      const title = display && byId(bytes, display, 0x85);
      result.push({
        start,
        end,
        depth,
        title: title
          ? bytes.toString('utf8', title.data, title.end).replace(/\0/g, '').slice(0, 240)
          : '',
      });
      walk(atom, depth + 1);
    }
  };
  walk(edition, 0);
  return result;
}
function parseChpl(bytes, chapter) {
  let offset = chapter.data;
  if (chapter.end - offset < 5) throw Error('MP4 章节列表截断');
  const version = bytes[offset];
  if (version > 1) throw Error('MP4 章节版本暂不支持');
  offset += version === 1 ? 8 : 4;
  if (offset >= chapter.end) throw Error('MP4 章节列表截断');
  const count = bytes[offset++],
    result = [];
  for (let i = 0; i < count; i++) {
    if (offset + 9 > chapter.end) throw Error('MP4 章节时间截断');
    const start = Number(bytes.readBigUInt64BE(offset)) / 1e7;
    offset += 8;
    const length = bytes[offset++];
    if (offset + length > chapter.end || start > 7 * 86400) throw Error('MP4 章节内容无效');
    result.push({
      start,
      end: null,
      depth: 0,
      title: bytes
        .toString('utf8', offset, offset + length)
        .replace(/\0/g, '')
        .slice(0, 240),
    });
    offset += length;
  }
  return result;
}
function normalizeChapters(list) {
  if (list.some((entry, index) => index && entry.start < list[index - 1].start))
    throw Error('章节时间顺序无效');
  const normalized = [];
  list.forEach((entry, index) => {
    const next = list.slice(index + 1).find((other) => other.depth <= entry.depth);
    const parent = normalized
      .slice()
      .reverse()
      .find((other) => other.depth < entry.depth);
    const end = Math.min(entry.end ?? Infinity, next?.start ?? Infinity, parent?.end ?? Infinity);
    if (end <= entry.start) throw Error('章节范围重叠或重复');
    normalized.push({
      ...entry,
      end: Number.isFinite(end) ? end : null,
      title: entry.title || '章节 ' + (index + 1),
      leaf: !list[index + 1] || list[index + 1].depth <= entry.depth,
    });
  });
  return normalized;
}
async function readChapters(read) {
  let used = 0,
    requests = 0,
    total = null;
  const get = async (start, length) => {
    if (
      !Number.isSafeInteger(start) ||
      start < 0 ||
      !Number.isSafeInteger(length) ||
      length < 1 ||
      used + length > LIMIT ||
      ++requests > 160
    )
      throw Error('章节读取超过大小或请求次数限制');
    used += length;
    const result = await read(start, start + length - 1),
      bytes = Buffer.isBuffer(result) ? result : result.bytes;
    if (!Buffer.isBuffer(result) && Number.isSafeInteger(result.total)) {
      if (total !== null && total !== result.total)
        throw Error('读取期间媒体文件长度已变化，请重试');
      total = result.total;
    }
    if (bytes.length !== length) throw Error('章节数据截断');
    return bytes;
  };
  const first = await get(0, 16);
  let list = [],
    format;
  if (first.readUInt32BE(0) === 0x1a45dfa3) {
    format = 'Matroska';
    const header = async (at) => {
      const bytes = await get(at, Math.min(16, total === null ? 16 : total - at));
      const id = vint(bytes, 0, true),
        size = id && vint(bytes, id.length, false);
      if (!size) throw Error('Matroska 章节头无效');
      const unknown = size.value === 2 ** (7 * size.length) - 1;
      const data = at + id.length + size.length,
        end = unknown ? total : data + size.value;
      if (
        end === null ||
        !Number.isSafeInteger(end) ||
        end < data ||
        (total !== null && end > total)
      )
        throw Error('Matroska 章节大小无效');
      return { id: id.value, data, end, at };
    };
    let entry = await header(0);
    let segment = await header(entry.end);
    if (segment.id !== 0x18538067) throw Error('找不到 Matroska Segment');
    let at = segment.data,
      steps = 0;
    while (at < segment.end && ++steps <= 128) {
      entry = await header(at);
      if (entry.end > segment.end || entry.end <= at) throw Error('Matroska 章节位置无效');
      if (entry.id === 0x1043a770) {
        list = matroskaChapters(await get(at, entry.end - at));
        break;
      }
      if (entry.id === 0x114d9b74) {
        const bytes = await get(at, entry.end - at),
          root = fields(bytes)[0];
        for (const seek of children(bytes, root)) {
          if (seek.id !== 0x4dbb) continue;
          const id = byId(bytes, seek, 0x53ab),
            pos = byId(bytes, seek, 0x53ac);
          if (!id || !pos || value(bytes, id) !== 0x1043a770) continue;
          const position = segment.data + value(bytes, pos);
          if (!Number.isSafeInteger(position) || position < segment.data || position >= segment.end)
            throw Error('章节索引位置无效');
          const target = await header(position);
          if (target.id !== 0x1043a770 || target.end > segment.end) throw Error('章节索引内容无效');
          list = matroskaChapters(await get(position, target.end - position));
          return { format, chapters: normalizeChapters(list) };
        }
      }
      at = entry.end;
    }
    if (steps > 128) throw Error('未在有限读取范围内找到章节索引');
  } else if (first.toString('ascii', 4, 8) === 'ftyp') {
    format = 'MP4';
    if (total === null) throw Error('MP4 章节需要有效文件长度');
    const boxes = async (start, end, type) => {
      const entries = [];
      let at = start,
        steps = 0;
      while (at < end && ++steps <= 128) {
        const bytes = await get(at, Math.min(16, end - at));
        if (bytes.length < 8) throw Error('MP4 文件头截断');
        let size = bytes.readUInt32BE(0),
          header = 8;
        if (size === 1) {
          if (bytes.length < 16) throw Error('MP4 扩展文件头截断');
          size = Number(bytes.readBigUInt64BE(8));
          header = 16;
        } else if (!size) size = end - at;
        if (!Number.isSafeInteger(size) || size < header || at + size > end)
          throw Error('MP4 文件范围无效');
        const entry = { type: bytes.toString('latin1', 4, 8), data: at + header, end: at + size };
        if (entry.type === type) return entry;
        entries.push(entry);
        at += size;
      }
      if (steps > 128) throw Error('MP4 元数据数量超过限制');
      return type ? null : entries;
    };
    const movie = await boxes(0, total, 'moov'),
      entries = movie ? await boxes(movie.data, movie.end) : [],
      user = entries.find((box) => box.type === 'udta'),
      chapter = user && (await boxes(user.data, user.end, 'chpl'));
    if (chapter) {
      const bytes = await get(chapter.data, chapter.end - chapter.data);
      list = parseChpl(bytes, { data: 0, end: bytes.length });
    } else if (movie) list = await quickTimeChapters(entries, boxes, get, total);
  } else throw Error('当前支持 MKV / WebM 及 MP4 章节');
  return { format, chapters: normalizeChapters(list) };
}
module.exports = { readChapters, matroskaChapters, normalizeChapters };
