export function segment(type, data, time) {
  const header = Buffer.alloc(time === undefined ? 3 : 13);
  if (time !== undefined) {
    header.write('PG');
    header.writeUInt32BE(Math.round(time * 90000), 2);
  }
  header[header.length - 3] = type;
  header.writeUInt16BE(data.length, header.length - 2);
  return Buffer.concat([header, data]);
}
export function composition({
  width = 1920,
  height = 1080,
  x = 100,
  y = 900,
  state = 128,
  crop,
  clear = false,
} = {}) {
  const data = Buffer.alloc(11 + (clear ? 0 : crop ? 16 : 8));
  data.writeUInt16BE(width, 0);
  data.writeUInt16BE(height, 2);
  data[7] = state;
  data[10] = clear ? 0 : 1;
  if (!clear) {
    data.writeUInt16BE(7, 11);
    data[14] = crop ? 128 : 0;
    data.writeUInt16BE(x, 15);
    data.writeUInt16BE(y, 17);
    if (crop)
      for (const [i, n] of [crop.x, crop.y, crop.width, crop.height].entries())
        data.writeUInt16BE(n, 19 + i * 2);
  }
  return data;
}
export const palette = Buffer.from([0, 0, 1, 235, 128, 128, 255, 2, 16, 128, 128, 128]);
export const pixels = Buffer.from([1, 1, 0, 2, 0, 0, 0, 0x84, 2, 0, 0]);
export function object(
  bytes = pixels,
  { width = 4, height = 2, flags = 192, size = bytes.length } = {},
) {
  const header = Buffer.alloc(flags & 128 ? 11 : 4);
  header.writeUInt16BE(7, 0);
  header[3] = flags;
  if (flags & 128) {
    header.writeUIntBE(size + 4, 4, 3);
    header.writeUInt16BE(width, 7);
    header.writeUInt16BE(height, 9);
  }
  return Buffer.concat([header, bytes]);
}
export function display(time, options = {}) {
  return Buffer.concat([
    segment(0x16, composition(options), time),
    segment(0x14, palette, time),
    segment(0x15, object(), time),
    segment(0x80, Buffer.alloc(0), time),
  ]);
}
export function clear(time) {
  return Buffer.concat([
    segment(0x16, composition({ state: 0, clear: true }), time),
    segment(0x80, Buffer.alloc(0), time),
  ]);
}
export function ebml(id, data) {
  let count = 1;
  while (data.length >= 2 ** (count * 7) - 1) count++;
  let size = data.length + 2 ** (count * 7);
  const bytes = Buffer.alloc(count);
  for (let i = count - 1; i >= 0; i--) {
    bytes[i] = size % 256;
    size = Math.floor(size / 256);
  }
  return Buffer.concat([Buffer.from(id, 'hex'), bytes, data]);
}
export function block(bytes, time, track = 2) {
  const head = Buffer.from([0x80 | track, 0, 0, 0]);
  head.writeInt16BE(time, 1);
  return ebml('a3', Buffer.concat([head, bytes]));
}
