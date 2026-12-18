import { ebml } from './pgs-fixtures.mjs';
export function integer(value, size = 8) {
  const bytes = Buffer.alloc(size);
  bytes.writeBigUInt64BE(BigInt(Math.round(value)));
  return bytes;
}
export function atom(start, end, title, extra = []) {
  return ebml(
    'b6',
    Buffer.concat([
      ebml('91', integer(start * 1e9)),
      ...(end === null ? [] : [ebml('92', integer(end * 1e9))]),
      ebml('80', Buffer.concat([ebml('85', Buffer.from(title)), ebml('437c', Buffer.from('zho'))])),
      ...extra,
    ]),
  );
}
export function chapterSection(atoms, flags = []) {
  return ebml('1043a770', ebml('45b9', Buffer.concat([...flags, ...atoms])));
}
export const chapterAtoms = () => [
  atom(0, 90, 'OP'),
  atom(90, 1100, '正片'),
  atom(1100, null, 'ED'),
];
export function mkvChapters(section = chapterSection(chapterAtoms())) {
  return Buffer.concat([
    ebml('1a45dfa3', ebml('4282', Buffer.from('matroska'))),
    ebml('18538067', Buffer.concat([section, ebml('ec', Buffer.alloc(32))])),
  ]);
}
export function box(type, data) {
  const bytes = Buffer.alloc(8);
  bytes.writeUInt32BE(data.length + 8);
  bytes.write(type, 4);
  return Buffer.concat([bytes, data]);
}
export function mp4Chapters(version = 1) {
  const entries = [
    [0, 'OP'],
    [90, '正片'],
    [1100, 'ED'],
  ].map(([time, title]) => {
    const name = Buffer.from(title);
    return Buffer.concat([integer(time * 1e7), Buffer.from([name.length]), name]);
  });
  const head = Buffer.alloc(version === 1 ? 9 : 5);
  head[0] = version;
  head[head.length - 1] = entries.length;
  return Buffer.concat([
    box('ftyp', Buffer.from('isom\0\0\0\0isom')),
    box('mdat', Buffer.alloc(64)),
    box('moov', box('udta', box('chpl', Buffer.concat([head, ...entries])))),
  ]);
}
export function fileRead(bytes, ranges = []) {
  return async (start, end) => {
    ranges.push([start, end]);
    return { bytes: bytes.subarray(start, end + 1), total: bytes.length };
  };
}
