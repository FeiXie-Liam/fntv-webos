'use strict';
const { MatroskaAudioReader } = require('./matroska-audio');
class MatroskaFonts {
  constructor(metadata) {
    this.metadata = metadata;
    this.reader = new MatroskaAudioReader(metadata);
    this.entries = null;
  }
  async list(cancelled) {
    if (this.entries) return this.entries;
    const meta = await this.metadata.init();
    if (meta.attachmentsOffset === undefined) return (this.entries = []);
    const root = await this.reader.header(meta.attachmentsOffset, cancelled);
    if (!root || root.id !== 0x1941a469 || root.size > 256 * 1024 * 1024)
      throw Error('Invalid font attachment section');
    const fonts = [];
    let at = root.data,
      total = 0,
      count = 0;
    while (at < root.end && count++ < 256) {
      const file = await this.reader.header(at, cancelled);
      if (!file || file.end > root.end) throw Error('Invalid font attachment');
      at = file.end;
      if (file.id !== 0x61a7) continue;
      let childAt = file.data,
        name = '',
        payload = null,
        steps = 0;
      while (childAt < file.end && steps++ < 32) {
        const child = await this.reader.header(childAt, cancelled);
        if (!child || child.end > file.end) throw Error('Invalid font attachment field');
        childAt = child.end;
        if (child.id === 0x466e && child.size <= 512)
          name = (await this.reader.read(child.data, child.size, cancelled))
            .toString('utf8')
            .replace(/\0/g, '');
        if (child.id === 0x465c) payload = child;
      }
      if (steps > 32) throw Error('Font attachment metadata exceeds limit');
      if (
        !/\.(?:otf|ttf|ttc|woff2?)$/i.test(name) ||
        !payload ||
        payload.size < 4 ||
        payload.size > 16 * 1024 * 1024
      )
        continue;
      if (fonts.length >= 8 || total + payload.size > 32 * 1024 * 1024) continue;
      const signature = await this.reader.read(payload.data, 4, cancelled);
      if (
        !['OTTO', 'ttcf', 'wOFF', 'wOF2'].includes(signature.toString('ascii')) &&
        signature.readUInt32BE(0) !== 0x00010000
      )
        continue;
      fonts.push({ index: fonts.length, name, size: payload.size, offset: payload.data });
      total += payload.size;
    }
    if (count > 256) throw Error('Font attachment count exceeds limit');
    this.entries = fonts;
    return fonts;
  }
  async read(index, cancelled) {
    const fonts = await this.list(cancelled),
      font = fonts[index];
    if (!font) throw Error('Font attachment not found');
    if (cancelled && cancelled()) throw Error('Font read cancelled');
    const bytes = await this.metadata.range(font.offset, font.size);
    if (cancelled && cancelled()) throw Error('Font read cancelled');
    if (bytes.length !== font.size) throw Error('Truncated font attachment');
    return bytes;
  }
}
module.exports = { MatroskaFonts };
