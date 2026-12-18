'use strict';
importScripts('preview-source.js', 'vendor/mediabunny.js');
let previewInput = null,
  previewSource = null,
  previewTrack = null,
  previewSink = null,
  previewConfig = null,
  previewGeometry = null,
  previewBusy = false;
async function openPreview(url) {
  if (typeof VideoDecoder !== 'function' || typeof OffscreenCanvas !== 'function')
    throw Error('当前电视不提供独立关键帧解码');
  const parsed = new URL(url);
  if (
    parsed.protocol !== 'http:' ||
    parsed.username ||
    parsed.password ||
    parsed.hash ||
    parsed.hostname !== '127.0.0.1' ||
    !/^\/v\/api\/v1\/media\/range\/[a-zA-Z0-9_-]{1,80}$/.test(parsed.pathname) ||
    !parsed.searchParams.get('key')
  )
    throw Error('预览媒体地址无效');
  const source = new PreviewRangeSource(url);
  previewSource = source;
  previewInput = new Mediabunny.Input({
    source: new Mediabunny.CustomSource({
      getSize: () => source.getSize(),
      read: (start, end) => source.read(start, end),
      maxCacheSize: 2 * 1024 * 1024,
      prefetchProfile: 'none',
      dispose: () => source.dispose(),
      handleUnhandledError() {},
    }),
    formats: [Mediabunny.MP4, Mediabunny.QTFF, Mediabunny.MATROSKA, Mediabunny.WEBM],
  });
  previewTrack = await previewInput.getPrimaryVideoTrack();
  if (!previewTrack) throw Error('片源没有可预览的视频轨道');
  const config = await previewTrack.getDecoderConfig();
  if (!config || config.codedWidth * config.codedHeight > 4096 * 2304)
    throw Error('预览解码大小不受支持');
  previewConfig = { ...config, hardwareAcceleration: 'prefer-software', optimizeForLatency: true };
  if (!(await VideoDecoder.isConfigSupported(previewConfig)).supported)
    throw Error('当前电视不支持此编码的独立关键帧预览');
  previewSink = new Mediabunny.EncodedPacketSink(previewTrack);
  previewGeometry = {
    width: await previewTrack.getSquarePixelWidth(),
    height: await previewTrack.getSquarePixelHeight(),
    rotation: await previewTrack.getRotation(),
    flip: await previewTrack.getFlip(),
  };
}
async function decodePreview(packet) {
  let frame = null,
    decoderError = null;
  const decoder = new VideoDecoder({
    output(value) {
      if (!frame) frame = value;
      else value.close();
    },
    error(error) {
      decoderError = error;
    },
  });
  try {
    decoder.configure(previewConfig);
    decoder.decode(packet.toEncodedVideoChunk());
    await decoder.flush();
    if (decoderError || !frame) throw decoderError || Error('关键帧无法独立解码');
    const geometry = previewGeometry,
      quarter = geometry.rotation % 180 !== 0,
      width = quarter ? geometry.height : geometry.width,
      height = quarter ? geometry.width : geometry.height;
    if (!(width > 0 && height > 0) || !Number.isFinite(width / height))
      throw Error('预览画面比例无效');
    const canvas = new OffscreenCanvas(320, 180),
      context = canvas.getContext('2d', { alpha: false }),
      scale = Math.min(320 / width, 180 / height);
    context.fillStyle = '#000';
    context.fillRect(0, 0, 320, 180);
    context.translate(160, 90);
    if (geometry.flip) context.scale(-1, 1);
    context.rotate((geometry.rotation * Math.PI) / 180);
    context.drawImage(
      frame,
      (-geometry.width * scale) / 2,
      (-geometry.height * scale) / 2,
      geometry.width * scale,
      geometry.height * scale,
    );
    return { rgba: context.getImageData(0, 0, 320, 180).data.buffer, time: frame.timestamp / 1e6 };
  } finally {
    frame?.close();
    if (decoder.state !== 'closed') decoder.close();
  }
}
self.onmessage = async (event) => {
  const { id, url, time } = event.data;
  if (previewBusy || !Number.isInteger(id) || !Number.isFinite(time) || time < 0) return;
  previewBusy = true;
  try {
    if (!previewInput) await openPreview(url);
    const packet = await previewSink.getKeyPacket(time, { verifyKeyPackets: true });
    if (!packet || packet.type !== 'key' || packet.data.byteLength > 4 * 1024 * 1024)
      throw Error('当前时间没有可独立解码的关键帧');
    const { rgba, time: frameTime } = await decodePreview(packet);
    self.postMessage(
      {
        id,
        time: frameTime,
        rgba,
        width: 320,
        height: 180,
        bytes: previewSource.bytes,
        requests: previewSource.requests,
      },
      [rgba],
    );
  } catch (error) {
    self.postMessage({ id, error: String(error.message || error) });
    previewInput?.dispose();
    previewSource?.dispose();
    previewInput = null;
  } finally {
    previewBusy = false;
  }
};
