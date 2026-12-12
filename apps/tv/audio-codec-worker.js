'use strict';
importScripts('vendor/audio-decoder/audio-decoder.js');
let modulePromise = null,
  moduleInstance = null,
  decoder = 0,
  packetPointer = 0,
  packetCapacity = 0;
let queue = Promise.resolve(),
  nextTimestamp = null;
function combineFrames(frames) {
  const groups = [];
  let group = null;
  for (const frame of frames) {
    const samples = new Float32Array(frame.data);
    if (
      !group ||
      Math.abs(frame.timestamp - (group.timestamp + group.length / 2 / 48000)) > 0.005
    ) {
      group = { timestamp: frame.timestamp, chunks: [], length: 0 };
      groups.push(group);
    }
    group.chunks.push(samples);
    group.length += samples.length;
  }
  return groups.map((group) => {
    const pcm = new Float32Array(group.length);
    let at = 0;
    for (const chunk of group.chunks) {
      pcm.set(chunk, at);
      at += chunk.length;
    }
    return { timestamp: group.timestamp, data: pcm.buffer };
  });
}
function receive(frames) {
  for (;;) {
    const count = moduleInstance._decoder_receive(decoder);
    if (!count) break;
    if (count < 0) throw Error('音频帧解码失败：' + count);
    const pointer = moduleInstance._decoder_data(decoder),
      pcm = new Float32Array(moduleInstance.HEAPF32.buffer, pointer, count * 2).slice();
    let timestamp = moduleInstance._decoder_pts(decoder);
    if (nextTimestamp !== null && Math.abs(timestamp - nextTimestamp) < 0.05)
      timestamp = nextTimestamp;
    nextTimestamp = timestamp + count / 48000;
    frames.push({ timestamp, data: pcm.buffer });
  }
}
async function handle(data) {
  const { id, type } = data;
  try {
    if (type === 'init') {
      modulePromise =
        modulePromise ||
        FntvAudioDecoder({
          locateFile: (path) => new URL('vendor/audio-decoder/' + path, self.location.href).href,
          print: () => {},
          printErr: () => {},
        });
      moduleInstance = await modulePromise;
      const extra = new Uint8Array(data.config.description || []),
        pointer = extra.length ? moduleInstance._malloc(extra.length) : 0;
      if (pointer) moduleInstance.HEAPU8.set(extra, pointer);
      const open = moduleInstance.cwrap('decoder_open', 'number', [
        'string',
        'number',
        'number',
        'number',
        'number',
      ]);
      const codecMap = {
        dts: 'dca',
        'ac-3': 'ac3',
        'ec-3': 'eac3',
        'e-ac-3': 'eac3',
      };
      const ffmpegCodec = codecMap[String(data.codec || '').toLowerCase()] || data.codec;
      decoder = open(
        ffmpegCodec,
        data.config.sampleRate,
        data.config.numberOfChannels,
        pointer,
        extra.length,
      );
      if (pointer) moduleInstance._free(pointer);
      if (!decoder) throw Error('本地音频解码器初始化失败');
      self.postMessage({ id, ready: true });
      return;
    }
    if (!decoder) throw Error('音频解码器未初始化');
    const frames = [];
    for (const packet of data.packets || []) {
      const bytes = new Uint8Array(packet.data);
      if (bytes.length > packetCapacity) {
        if (packetPointer) moduleInstance._free(packetPointer);
        packetCapacity = bytes.length + 4096;
        packetPointer = moduleInstance._malloc(packetCapacity);
      }
      moduleInstance.HEAPU8.set(bytes, packetPointer);
      const code = moduleInstance._decoder_send(
        decoder,
        packetPointer,
        bytes.length,
        packet.timestamp,
      );
      if (code < 0) throw Error('音频包解码失败：' + code);
      receive(frames);
    }
    if (type === 'flush') {
      moduleInstance._decoder_flush(decoder);
      receive(frames);
    }
    const combined = combineFrames(frames);
    self.postMessage(
      { id, frames: combined },
      combined.map((f) => f.data),
    );
  } catch (e) {
    self.postMessage({ id, error: e.message || String(e) });
  }
}
self.onmessage = ({ data }) => {
  queue = queue.then(() => handle(data));
};
