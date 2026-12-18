import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { at, hash } from './lib/project.mjs';
import { ui } from '../test/ui-harness.mjs';

// Independent container/decoder verification only; this cannot establish TV throughput or HDR signaling.
const root = at('work/hardware-rate-verification');
await mkdir(root, { recursive: true });
const command = (name, args) =>
  execFileSync(name, args, {
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
const ffmpeg = (args) => command('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
const B = new Function(
  (await readFile(at('third_party/mediabunny/mediabunny.js'), 'utf8')) + '\nreturn Mediabunny;',
)();
const summary = [];
function stableNals(data, config) {
  const lengthSize = (new Uint8Array(config.description)[21] & 3) + 1,
    parts = [];
  for (let offset = 0; offset < data.length; ) {
    let length = 0;
    for (let i = 0; i < lengthSize; i++) length = length * 256 + data[offset++];
    assert.ok(length >= 2 && offset + length <= data.length);
    const bytes = data.subarray(offset, offset + length),
      type = (bytes[0] >> 1) & 63;
    if (type !== 32 && type !== 33) parts.push(bytes);
    offset += length;
  }
  return Buffer.concat(parts);
}
for (const inband of [false, true]) {
  for (const [range, transfer] of [
    ['hdr10', 'smpte2084'],
    ['hlg', 'arib-std-b67'],
  ]) {
    const variant = range + (inband ? '-inband' : '');
    const mp4 = root + '/' + variant + '.mp4';
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=320x180:rate=24000/1001:duration=4',
      '-c:v',
      'libx265',
      '-preset',
      'ultrafast',
      '-x265-params',
      'pools=1:frame-threads=1:log-level=error:keyint=24:min-keyint=24:scenecut=0:bframes=4:open-gop=1:repeat-headers=' +
        Number(inband) +
        ':colorprim=bt2020:transfer=' +
        transfer +
        ':colormatrix=bt2020nc',
      '-pix_fmt',
      'yuv420p10le',
      '-color_primaries',
      'bt2020',
      '-color_trc',
      transfer,
      '-colorspace',
      'bt2020nc',
      '-tag:v',
      inband ? 'hev1' : 'hvc1',
      mp4,
    ]);
    const originalProbe = JSON.parse(
      command('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', mp4]),
    ).streams[0];
    assert.equal(originalProbe.color_transfer, transfer, '合成输入必须真正写入 HDR 传递特性');
    assert.equal(originalProbe.color_primaries, 'bt2020');
    const mkv = root + '/' + variant + '.mkv';
    ffmpeg(['-i', mp4, '-c', 'copy', mkv]);
    for (const [filename, wrapper] of [
      [mp4, 'mp4'],
      [mkv, 'mkv'],
    ]) {
      const input = new B.Input({
        source: new B.BufferSource(await readFile(filename)),
        formats: B.ALL_FORMATS,
      });
      try {
        const track = await input.getPrimaryVideoTrack(),
          config = await track.getDecoderConfig(),
          sink = new B.EncodedPacketSink(track);
        for (const position of [0, 2.1]) {
          const first = await sink.getKeyPacket(position),
            original = [];
          for await (const packet of sink.packets(first))
            if (packet.timestamp >= first.timestamp - 0.000001) original.push(packet);
          let decodedReference;
          for (const rate of [1, 1.25, 1.5, 2]) {
            const h = ui();
            let remuxed;
            try {
              h.evaluate(await readFile(at('apps/tv/software.js'), 'utf8'));
              h.evaluate('let nativeAudioBridge=null;');
              h.evaluate(await readFile(at('apps/tv/hevc-timing.js'), 'utf8'));
              h.evaluate(await readFile(at('apps/tv/playback-policy.js'), 'utf8'));
              h.evaluate(await readFile(at('apps/tv/hardware-speed.js'), 'utf8'));
              h.w.verification = { rate, position, wrapper };
              h.evaluate(
                `playbackRate=window.verification.rate;state.play={v:{duration:4,bps:64000000,wrapper:window.verification.wrapper,r_frame_rate:'23.98 fps'}};window.engine=new HardwareRatePlayback(state.play,window.verification.position)`,
              );
              const engine = h.w.engine,
                target = new B.BufferTarget(),
                source = new B.EncodedVideoPacketSource(track.codec);
              engine.origin = first.timestamp;
              engine.mediaSource = { readyState: 'open', endOfStream() {} };
              engine.output = new B.Output({
                format: new B.Mp4OutputFormat({
                  fastStart: 'fragmented',
                  minimumFragmentDuration: 0.4,
                }),
                target,
              });
              engine.output.addVideoTrack(source);
              await engine.output.start();
              await engine.pump(sink, first, source, config);
              const output =
                root + '/' + variant + '-' + wrapper + '-' + position + '-' + rate + '.mp4';
              await writeFile(output, new Uint8Array(target.buffer));
              remuxed = new B.Input({
                source: new B.BufferSource(target.buffer),
                formats: B.ALL_FORMATS,
              });
              const outTrack = await remuxed.getPrimaryVideoTrack(),
                outConfig = await outTrack.getDecoderConfig(),
                packets = [];
              for await (const packet of new B.EncodedPacketSink(outTrack).packets())
                packets.push(packet);
              assert.equal(packets.length, original.length);
              assert.equal(
                hash(Buffer.from(outConfig.description)),
                hash(Buffer.from(h.evaluate('retimeHevcDecoderConfig')(config, rate).description)),
                'HEVC 解码配置只能进行明确的帧率调整',
              );
              assert.deepEqual(outConfig.colorSpace, config.colorSpace);
              for (let i = 0; i < packets.length; i++) {
                if (!inband)
                  assert.equal(
                    hash(packets[i].data),
                    hash(original[i].data),
                    '无包内参数集时压缩包不变',
                  );
                assert.equal(
                  hash(stableNals(packets[i].data, outConfig)),
                  hash(stableNals(original[i].data, config)),
                  '图像压缩片段、HDR SEI 与其他 NAL 字节不应改变',
                );
                assert.ok(
                  Math.abs(
                    packets[i].timestamp - (original[i].timestamp - first.timestamp) / rate,
                  ) < 0.001,
                );
              }
              const probe = JSON.parse(
                command('ffprobe', [
                  '-v',
                  'error',
                  '-count_frames',
                  '-show_streams',
                  '-of',
                  'json',
                  output,
                ]),
              ).streams[0];
              assert.equal(probe.color_transfer, transfer);
              assert.equal(probe.color_primaries, 'bt2020');
              assert.equal(probe.pix_fmt, 'yuv420p10le');
              const decoded = ffmpeg([
                '-i',
                output,
                '-map',
                '0:v',
                '-fps_mode',
                'passthrough',
                '-f',
                'framemd5',
                '-',
              ])
                .toString()
                .split('\n')
                .filter((line) => line && !line.startsWith('#'))
                .map((line) => line.split(',').at(-1).trim());
              assert.equal(decoded.length, packets.length, '独立解码不能丢帧');
              if (decodedReference)
                assert.deepEqual(decoded, decodedReference, '不同倍速的解码像素序列必须相同');
              else decodedReference = decoded;
              summary.push({
                range,
                inband,
                wrapper,
                position,
                rate,
                frames: decoded.length,
                transfer: probe.color_transfer,
                codec: probe.codec_name,
              });
            } finally {
              remuxed?.dispose();
              h.close();
            }
          }
        }
      } finally {
        input.dispose();
      }
    }
  }
}
await writeFile(
  root + '/result.json',
  JSON.stringify(
    {
      evidence:
        'offline container and decoder interoperability; TV output and performance unverified',
      checks: summary,
    },
    null,
    2,
  ) + '\n',
);
console.log(
  JSON.stringify({
    checks: summary.length,
    passed: true,
    report: 'work/hardware-rate-verification/result.json',
  }),
);
