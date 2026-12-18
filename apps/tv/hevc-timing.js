/*!
 * Copyright (c) 2026-present, Vanilagy and contributors
 * SPDX-License-Identifier: MPL-2.0
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */
'use strict';

// HEVC parameter-set syntax follows ITU-T H.265. SPS traversal is adapted from
// Mediabunny codec-data.ts (MPL-2.0; see the bundled MEDIABUNNY-LICENSE.txt).
// Only existing timing integers are changed; picture NALs, colour, HRD and SEI
// remain intact. Never search for byte patterns inside compressed pictures.
class HevcTimingBits {
  constructor(bytes) {
    this.bytes = bytes;
    this.pos = 0;
  }
  read(count) {
    if (count < 0 || count > 32 || this.pos + count > this.bytes.length * 8)
      throw Error('HEVC 参数集截断');
    let value = 0;
    for (let i = 0; i < count; i++, this.pos++)
      value = value * 2 + ((this.bytes[this.pos >> 3] >> (7 - (this.pos & 7))) & 1);
    return value;
  }
  skip(count) {
    if (count < 0 || this.pos + count > this.bytes.length * 8) throw Error('HEVC 参数集截断');
    this.pos += count;
  }
  ue(limit = 0xffffffff) {
    let zeroes = 0;
    while (!this.read(1)) if (++zeroes > 31) throw Error('HEVC 参数集整数超限');
    const value = 2 ** zeroes - 1 + this.read(zeroes);
    if (value > limit) throw Error('HEVC 参数集结构超限');
    return value;
  }
  write32(at, value) {
    for (let i = 0; i < 32; i++) {
      const bit = at + i,
        mask = 1 << (7 - (bit & 7));
      this.bytes[bit >> 3] =
        (this.bytes[bit >> 3] & ~mask) | (Math.floor(value / 2 ** (31 - i)) % 2 ? mask : 0);
    }
  }
}
function hevcTimingRbsp(nal) {
  const out = [];
  let zeroes = 0;
  for (let i = 0; i < nal.length; i++) {
    const byte = nal[i];
    if (zeroes >= 2 && byte === 3) {
      if (i + 1 >= nal.length || nal[i + 1] > 3) throw Error('HEVC 防竞争字节无效');
      zeroes = 0;
      continue;
    }
    out.push(byte);
    zeroes = byte === 0 ? zeroes + 1 : 0;
  }
  return new Uint8Array(out);
}
function hevcTimingEbsp(bytes) {
  const out = [];
  let zeroes = 0;
  for (const byte of bytes) {
    if (zeroes >= 2 && byte <= 3) {
      out.push(3);
      zeroes = 0;
    }
    out.push(byte);
    zeroes = byte === 0 ? zeroes + 1 : 0;
  }
  return new Uint8Array(out);
}
function hevcTimingProfile(bits, layers) {
  bits.skip(96);
  const profiles = [],
    levels = [];
  for (let i = 0; i < layers; i++) {
    profiles.push(bits.read(1));
    levels.push(bits.read(1));
  }
  if (layers) bits.skip((8 - layers) * 2);
  for (let i = 0; i < layers; i++) {
    if (profiles[i]) bits.skip(88);
    if (levels[i]) bits.skip(8);
  }
}
function hevcTimingScalingList(bits) {
  for (let size = 0; size < 4; size++)
    for (let matrix = 0; matrix < (size === 3 ? 2 : 6); matrix++) {
      if (!bits.read(1)) bits.ue(63);
      else {
        if (size > 1) bits.ue(511);
        for (let i = 0; i < Math.min(64, 1 << (4 + size * 2)); i++) bits.ue(511);
      }
    }
}
function hevcTimingReferenceSets(bits, count) {
  const deltas = [];
  for (let set = 0; set < count; set++) {
    let kept = 0;
    if (set && bits.read(1)) {
      bits.skip(1);
      bits.ue();
      for (let i = 0; i <= deltas[set - 1]; i++) if (bits.read(1) || bits.read(1)) kept++;
    } else {
      const negative = bits.ue(16),
        positive = bits.ue(16);
      kept = negative + positive;
      if (kept > 16) throw Error('HEVC 参考帧超限');
      for (let i = 0; i < kept; i++) {
        bits.ue();
        bits.skip(1);
      }
    }
    if (kept > 16) throw Error('HEVC 参考帧超限');
    deltas.push(kept);
  }
}
function hevcTimingSps(bits) {
  bits.skip(4);
  const layers = bits.read(3);
  bits.skip(1);
  hevcTimingProfile(bits, layers);
  bits.ue(15);
  const chroma = bits.ue(3);
  if (chroma === 3) bits.skip(1);
  bits.ue(65535);
  bits.ue(65535);
  if (bits.read(1)) for (let i = 0; i < 4; i++) bits.ue(65535);
  bits.ue(8);
  bits.ue(8);
  const pocBits = bits.ue(12) + 4;
  const firstLayer = bits.read(1) ? 0 : layers;
  for (let i = firstLayer; i <= layers; i++) {
    bits.ue(16);
    bits.ue(16);
    bits.ue();
  }
  for (let i = 0; i < 6; i++) bits.ue(32);
  if (bits.read(1) && bits.read(1)) hevcTimingScalingList(bits);
  bits.skip(2);
  if (bits.read(1)) {
    bits.skip(8);
    bits.ue(32);
    bits.ue(32);
    bits.skip(1);
  }
  hevcTimingReferenceSets(bits, bits.ue(64));
  if (bits.read(1)) {
    const count = bits.ue(32);
    bits.skip(count * (pocBits + 1));
  }
  bits.skip(2);
  if (!bits.read(1)) return false;
  if (bits.read(1) && bits.read(8) === 255) bits.skip(32);
  if (bits.read(1)) bits.skip(1);
  if (bits.read(1)) {
    bits.skip(4);
    if (bits.read(1)) bits.skip(24);
  }
  if (bits.read(1)) {
    bits.ue();
    bits.ue();
  }
  bits.skip(3);
  if (bits.read(1)) for (let i = 0; i < 4; i++) bits.ue();
  return !!bits.read(1);
}
function hevcTimingVps(bits) {
  bits.skip(6);
  const maxLayers = bits.read(6),
    layers = bits.read(3);
  bits.skip(17);
  hevcTimingProfile(bits, layers);
  const firstLayer = bits.read(1) ? 0 : layers;
  for (let i = firstLayer; i <= layers; i++) {
    bits.ue(16);
    bits.ue(16);
    bits.ue();
  }
  const maxLayerId = bits.read(6),
    sets = bits.ue(1023);
  if (maxLayers || maxLayerId) throw Error('HEVC 多层参数集暂不调整');
  bits.skip(sets * (maxLayerId + 1));
  return !!bits.read(1);
}
function retimeHevcParameterSet(nal, rate) {
  if (nal.length < 3 || nal.length > 65535) throw Error('HEVC 参数集长度无效');
  const bits = new HevcTimingBits(hevcTimingRbsp(nal));
  if (bits.read(1)) throw Error('HEVC NAL 头无效');
  const type = bits.read(6),
    layer = bits.read(6),
    temporal = bits.read(3);
  if (layer || !temporal) throw Error('HEVC 多层或无效 NAL 头暂不调整');
  if (!(type === 32 ? hevcTimingVps(bits) : type === 33 && hevcTimingSps(bits))) return nal;
  return scaleVuiTiming(bits, rate);
}
function scaleVuiTiming(bits, rate) {
  const at = bits.pos,
    units = bits.read(32),
    scale = bits.read(32);
  if (!units || !scale) throw Error('视频帧率声明无效');
  let denominator = units * 4,
    numerator = scale * Math.round(rate * 4);
  let a = numerator,
    b = denominator;
  while (b) [a, b] = [b, a % b];
  numerator /= a;
  denominator /= a;
  if (numerator > 0xffffffff || denominator > 0xffffffff) throw Error('视频调整帧率超限');
  bits.write32(at, denominator);
  bits.write32(at + 32, numerator);
  return hevcTimingEbsp(bits.bytes);
}
// H.264 7.3.2.1.1 / Annex E. Only visit the SPS timing fields in progressive AVC.
function retimeAvcSps(nal, rate) {
  if (nal.length > 65535 || (nal[0] & 159) !== 7) throw Error('AVC SPS 无效');
  const b = new HevcTimingBits(hevcTimingRbsp(nal));
  b.skip(8);
  const profile = b.read(8);
  b.skip(16);
  b.ue(31);
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
    const chroma = b.ue(3);
    if (chroma === 3) b.skip(1);
    b.ue(6);
    b.ue(6);
    b.skip(1);
    if (b.read(1)) {
      for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) {
        if (!b.read(1)) continue;
        let scale = 8;
        for (let j = 0; j < (i < 6 ? 16 : 64) && scale; j++) {
          const code = b.ue(256);
          scale = (scale + (code % 2 ? (code + 1) / 2 : -code / 2) + 256) % 256;
        }
      }
    }
  } else if (![66, 77, 88].includes(profile)) return nal;
  b.ue(12);
  const poc = b.ue(2);
  if (poc === 0) b.ue(12);
  if (poc === 1) {
    b.skip(1);
    b.ue();
    b.ue();
    for (let n = b.ue(255); n > 0; n--) b.ue();
  }
  b.ue(16);
  b.skip(1);
  b.ue(65535);
  b.ue(65535);
  if (!b.read(1)) return nal;
  b.skip(1);
  if (b.read(1)) for (let i = 0; i < 4; i++) b.ue();
  if (!b.read(1)) return nal;
  if (b.read(1) && b.read(8) === 255) b.skip(32);
  if (b.read(1)) b.skip(1);
  if (b.read(1)) {
    b.skip(4);
    if (b.read(1)) b.skip(24);
  }
  if (b.read(1)) {
    b.ue();
    b.ue();
  }
  if (!b.read(1)) return nal;
  return scaleVuiTiming(b, rate);
}
function retimeVideoConfig(config, rate) {
  if (rate === 1 || !/^avc[13]\./i.test(config.codec || '') || !config.description)
    return retimeHevcDecoderConfig(config, rate);
  if (!Number.isInteger(rate * 4) || rate < 0.5 || rate > 2) return config;
  const bytes = new Uint8Array(config.description);
  if (bytes.length < 7 || bytes.length > 1048576 || bytes[0] !== 1) return config;
  const out = [...bytes.subarray(0, 6)];
  let pos = 6,
    changed = false;
  for (let i = 0; i < (bytes[5] & 31); i++) {
    if (pos + 2 > bytes.length) throw Error('AVC 配置截断');
    const len = bytes[pos] * 256 + bytes[pos + 1];
    pos += 2;
    if (!len || pos + len >= bytes.length) throw Error('AVC SPS 截断');
    const nal = bytes.subarray(pos, pos + len),
      updated = retimeAvcSps(nal, rate);
    if (updated.length > 65535) throw Error('AVC SPS 超限');
    changed ||= updated !== nal;
    out.push(updated.length >> 8, updated.length & 255);
    for (const byte of updated) out.push(byte);
    pos += len;
  }
  if (!changed) return config;
  const description = new Uint8Array(out.length + bytes.length - pos);
  description.set(out);
  description.set(bytes.subarray(pos), out.length);
  return { ...config, description };
}
function retimeHevcDecoderConfig(config, rate) {
  if (rate === 1 || !/^h(?:vc1|ev1)\./i.test(config.codec || '') || !config.description)
    return config;
  if (!Number.isFinite(rate) || rate < 0.5 || rate > 2 || !Number.isInteger(rate * 4))
    throw Error('HEVC 调整倍速无效');
  const bytes = new Uint8Array(config.description);
  if (bytes.length < 23 || bytes.length > 1024 * 1024 || bytes[0] !== 1)
    throw Error('HEVC 解码配置无效');
  let offset = 23;
  let changed = false;
  const out = [...bytes.subarray(0, 23)];
  for (let i = 0; i < bytes[22]; i++) {
    if (offset + 3 > bytes.length) throw Error('HEVC 解码配置截断');
    const header = bytes[offset++],
      count = bytes[offset] * 256 + bytes[offset + 1];
    offset += 2;
    out.push(header, count >> 8, count & 255);
    for (let n = 0; n < count; n++) {
      if (offset + 2 > bytes.length) throw Error('HEVC 解码配置截断');
      const length = bytes[offset] * 256 + bytes[offset + 1];
      offset += 2;
      if (!length || offset + length > bytes.length) throw Error('HEVC 参数集截断');
      const nal = bytes.subarray(offset, offset + length),
        type = header & 63;
      if (((nal[0] >> 1) & 63) !== type) throw Error('HEVC 参数集类型不匹配');
      const result = type === 32 || type === 33 ? retimeHevcParameterSet(nal, rate) : nal;
      changed ||= result !== nal;
      if (result.length > 65535) throw Error('HEVC 参数集长度超限');
      out.push(result.length >> 8, result.length & 255);
      for (const byte of result) out.push(byte);
      offset += length;
    }
  }
  if (offset !== bytes.length) throw Error('HEVC 解码配置尾部无效');
  return changed ? { ...config, description: new Uint8Array(out) } : config;
}
function retimeHevcPacketData(data, config, rate) {
  return retimeVideoPacket(data, config, rate, false);
}
function retimeVideoPacket(data, config, rate, avc = /^avc[13]\./i.test(config.codec || '')) {
  if (rate === 1 || (!avc && !/^h(?:vc1|ev1)\./i.test(config.codec || ''))) return data;
  if (!Number.isFinite(rate) || rate < 0.5 || rate > 2 || !Number.isInteger(rate * 4))
    throw Error('HEVC 调整倍速无效');
  const description = new Uint8Array(config.description);
  if (avc && (description.length < 7 || description[0] !== 1)) return data;
  if (!avc && description.length < 23) throw Error('HEVC 缺少包长度配置');
  const lengthSize = (description[avc ? 4 : 21] & 3) + 1,
    parts = [];
  let offset = 0,
    total = 0,
    changed = false;
  while (offset < data.length) {
    if (parts.length >= 4096 || offset + lengthSize > data.length)
      throw Error('HEVC 包结构超限或截断');
    let length = 0;
    for (let i = 0; i < lengthSize; i++) length = length * 256 + data[offset++];
    if (length < (avc ? 1 : 2) || offset + length > data.length) throw Error('视频包内 NAL 截断');
    const nal = data.subarray(offset, offset + length),
      type = (nal[0] >> 1) & 63;
    const result = avc
      ? (nal[0] & 31) === 7
        ? retimeAvcSps(nal, rate)
        : nal
      : type === 32 || type === 33
        ? retimeHevcParameterSet(nal, rate)
        : nal;
    if (result.length >= 2 ** (8 * lengthSize)) throw Error('HEVC 包内参数集长度超限');
    changed ||= result !== nal;
    parts.push(result);
    total += lengthSize + result.length;
    offset += length;
  }
  if (!changed) return data;
  // 保持输入包的 Uint8Array realm，供 Mediabunny clone 的类型检查使用。
  const out = new data.constructor(total);
  offset = 0;
  for (const part of parts) {
    for (let i = lengthSize - 1; i >= 0; i--)
      out[offset++] = Math.floor(part.length / 256 ** i) & 255;
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
