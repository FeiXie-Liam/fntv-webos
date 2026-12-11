import { gunzipSync } from 'node:zlib';

// 只读取归档，不向磁盘解包。支持 webOS CLI 的 ar + tar.gz、GNU 长文件名与 PAX 路径。
export function arMembers(bytes) {
  if (bytes.subarray(0, 8).toString() !== '!<arch>\n') throw Error('无效的 IPK/ar 文件');
  const result = new Map();
  for (let offset = 8; offset < bytes.length; ) {
    const header = bytes.subarray(offset, offset + 60);
    if (header.length !== 60 || header.subarray(58).toString() !== '`\n')
      throw Error('ar 头不完整');
    const size = Number(header.subarray(48, 58).toString().trim());
    if (!Number.isSafeInteger(size) || size < 0 || offset + 60 + size > bytes.length)
      throw Error('ar 长度无效');
    const name = header.subarray(0, 16).toString().trim().replace(/\/$/, '');
    result.set(name, bytes.subarray(offset + 60, offset + 60 + size));
    offset += 60 + size + (size % 2);
  }
  return result;
}
export function tarFiles(bytes) {
  const result = new Map();
  let longName = '',
    paxName = '';
  const str = (b) => b.toString().replace(/\0.*$/s, '');
  for (let offset = 0; offset + 512 <= bytes.length; ) {
    const h = bytes.subarray(offset, offset + 512);
    if (h.every((n) => n === 0)) break;
    const size = parseInt(str(h.subarray(124, 136)).trim() || '0', 8);
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > bytes.length)
      throw Error('tar 长度无效');
    const body = bytes.subarray(offset + 512, offset + 512 + size),
      type = h[156];
    const prefix = str(h.subarray(345, 500));
    const name = (
      paxName ||
      longName ||
      (prefix ? prefix + '/' : '') + str(h.subarray(0, 100))
    ).replace(/^\.\//, '');
    if (type === 76) longName = str(body);
    else if (type === 120) {
      const match = body.toString().match(/(?:^|\n)\d+ path=([^\n]+)/);
      paxName = match?.[1] || '';
    } else if (type !== 103) {
      if (type === 0 || type === 48) {
        if (result.has(name)) throw Error(`tar 路径重复：${name}`);
        result.set(name, body);
      }
      longName = '';
      paxName = '';
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return result;
}
export function ipkFiles(bytes) {
  const members = arMembers(bytes);
  const data = members.get('data.tar.gz');
  if (!data) throw Error('IPK 缺少 data.tar.gz');
  return tarFiles(gunzipSync(data));
}
