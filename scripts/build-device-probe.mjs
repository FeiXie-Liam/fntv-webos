import { cp, mkdir, readFile, writeFile, realpath, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { at, cli, hash, files } from './lib/project.mjs';
import { deviceProbeClient } from './device-probe-client.mjs';
import { assFixture } from '../test/ass-fixture.mjs';
import { display, clear } from '../test/pgs-fixtures.mjs';
const root = at('work/device-probe'),
  app = root + '/app',
  service = root + '/service';
const buildManifestBytes = await readFile(at('dist/build-manifest.json'));
const buildManifest = JSON.parse(buildManifestBytes);
assert.equal(buildManifest.appId, 'org.fntv.webos');
assert.equal(hash(await readFile(at('dist/' + buildManifest.filename))), buildManifest.sha256);
// Refuse stale application/service output, including additions and deleted source files.
for (const [source, built] of [
  ['apps/tv', 'build/tv'],
  ['services/media', 'build/service'],
]) {
  const current = await files(source);
  assert.deepEqual(
    current,
    buildManifest.sources
      .map((entry) => entry.path)
      .filter((path) => path.startsWith(source + '/')),
    '源码清单已变化，请先 pnpm build',
  );
  for (const path of current) {
    const entry = buildManifest.sources.find((entry) => entry.path === path);
    const expected = hash(await readFile(at(path)));
    assert.equal(entry.sha256, expected, '源码已变化，请先 pnpm build：' + path);
    assert.equal(
      hash(await readFile(at(built + path.slice(source.length)))),
      expected,
      '构建文件不一致：' + path,
    );
  }
}
const vendors = JSON.parse(await readFile(at('config/vendor-manifest.json'), 'utf8'));
for (const entry of vendors.files) {
  assert.equal(hash(await readFile(at(entry.source))), entry.sha256);
  assert.equal(hash(await readFile(at(entry.target))), entry.sha256);
}
await mkdir(root, { recursive: true });
// Keep reusable media and recipes outside both generated package roots.
// A removed player module must not silently survive in a later test package.
for (const target of [app, service]) {
  if (!existsSync(target)) continue;
  const path = resolve(target);
  assert.ok(path === at('work/device-probe/app') || path === at('work/device-probe/service'));
  assert.equal(await realpath(path), path);
  await rm(path, { recursive: true, force: true });
}
await cp(at('build/tv'), app, { recursive: true });
await cp(at('build/service'), service, { recursive: true });
for (const folder of [app, service]) {
  // Only IDs and local probe ports differ from the verified development build.
  for (const filename of folder === app
    ? ['player.js']
    : ['service.js', 'services.json', 'package.json']) {
    let text = await readFile(folder + '/' + filename, 'utf8');
    text = text
      .replaceAll('org.fntv.webos.service', 'org.fntv.webos.verify.service')
      .replaceAll('17866', '17876');
    await writeFile(folder + '/' + filename, text);
  }
}
const appinfo = JSON.parse(await readFile(app + '/appinfo.json', 'utf8'));
appinfo.id = 'org.fntv.webos.verify';
appinfo.title = 'FNTV 真机验证';
appinfo.version = '0.0.1';
await writeFile(app + '/appinfo.json', JSON.stringify(appinfo, null, 2));
await writeFile(
  app + '/probe.js',
  'const deviceProbeAssContent=' + JSON.stringify(assFixture) + ';\n' + deviceProbeClient,
);
await writeFile(app + '/probe.ass', assFixture);
// The only change to the probe's PCM path is the destination. Inspect rendered
// samples before a zero-gain node. Fail the build if the production graph changes.
const audioEnginePath = app + '/native-audio-engine.js';
const audioEngine = await readFile(audioEnginePath, 'utf8');
const connection = 'source.connect(this.ctx.destination);';
assert.equal(audioEngine.split(connection).length, 2);
await writeFile(
  audioEnginePath,
  audioEngine.replace(connection, 'source.connect(probeAudioMeter(this.ctx));'),
);
let html = await readFile(app + '/index.html', 'utf8');
html = html.replace('</body>', '<script src="probe.js"></script></body>');
await writeFile(app + '/index.html', html);
const fixtureFolder = root + '/fixtures';
await mkdir(fixtureFolder, { recursive: true });
await writeFile(fixtureFolder + '/synthetic.sup', Buffer.concat([display(1), clear(3)]));
await writeFile(
  root + '/chapters.ffmeta',
  `;FFMETADATA1
[CHAPTER]
TIMEBASE=1/1000
START=0
END=2000
title=OP
[CHAPTER]
TIMEBASE=1/1000
START=2000
END=10000
title=正文
[CHAPTER]
TIMEBASE=1/1000
START=10000
END=12000
title=ED
`,
);
const ffmpeg = (args) => {
  const recipe = args.at(-1) + '.recipe.json';
  if (
    process.argv.includes('--reuse-fixtures') &&
    existsSync(args.at(-1)) &&
    existsSync(recipe) &&
    readFileSync(recipe, 'utf8') === JSON.stringify(args)
  )
    return;
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], {
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  writeFileSync(recipe, JSON.stringify(args));
};
ffmpeg([
  '-f',
  'lavfi',
  '-i',
  'testsrc2=size=640x360:rate=24:duration=12',
  '-f',
  'lavfi',
  '-i',
  'anullsrc=r=48000:cl=stereo:d=12',
  '-f',
  'ffmetadata',
  '-i',
  root + '/chapters.ffmeta',
  '-map',
  '0:v',
  '-map',
  '1:a',
  '-map_chapters',
  '2',
  '-c:v',
  'libx264',
  '-preset',
  'ultrafast',
  '-bf',
  '2',
  '-g',
  '48',
  '-sc_threshold',
  '0',
  '-pix_fmt',
  'yuv420p',
  '-c:a',
  'aac',
  '-ac',
  '2',
  '-shortest',
  fixtureFolder + '/avc.mp4',
]);
ffmpeg([
  '-i',
  fixtureFolder + '/avc.mp4',
  '-map',
  '0:v',
  '-map_chapters',
  '0',
  '-c',
  'copy',
  '-movflags',
  'disable_chpl+faststart',
  fixtureFolder + '/qtchapters.mp4',
]);
const chapterBytes = await readFile(fixtureFolder + '/qtchapters.mp4');
assert.ok(
  chapterBytes.includes(Buffer.from('chap')) && !chapterBytes.includes(Buffer.from('chpl')),
);
for (const codec of ['ac3', 'eac3'])
  ffmpeg([
    '-i',
    fixtureFolder + '/avc.mp4',
    '-map',
    '0:v',
    '-map',
    '0:a',
    '-c:v',
    'copy',
    '-c:a',
    codec,
    '-ac',
    '6',
    fixtureFolder + '/' + codec + '.mp4',
  ]);
for (const [id, transfer] of [
  ['hdr10', 'smpte2084'],
  ['hlg', 'arib-std-b67'],
]) {
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'color=c=black:size=3840x2160:rate=24:duration=3',
    '-c:v',
    'libx265',
    '-preset',
    'ultrafast',
    '-x265-params',
    'pools=2:frame-threads=2:log-level=error:repeat-headers=1:colorprim=bt2020:transfer=' +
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
    'hvc1',
    '-an',
    fixtureFolder + '/' + id + '.mp4',
  ]);
  const stream = JSON.parse(
    execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_streams', '-of', 'json', fixtureFolder + '/' + id + '.mp4'],
      { windowsHide: true, encoding: 'utf8' },
    ),
  ).streams[0];
  assert.equal(stream.color_transfer, transfer, '探针输入缺少 HDR 传递特性');
  assert.equal(stream.color_primaries, 'bt2020');
  assert.equal(stream.pix_fmt, 'yuv420p10le');
}
for (const [rateId, size, fps, level] of [
  ['hdr-rate', '3840x2160', 24, 5],
  ['hdr36-rate', '3840x2160', 36, 5.1],
  ['hdr1080-rate', '1920x1080', 24, 5],
]) {
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'smptebars=size=' + size + ':rate=' + fps + ':duration=36',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=48000:cl=stereo:d=36',
    '-c:v',
    'libx265',
    '-preset',
    'ultrafast',
    '-x265-params',
    'pools=2:frame-threads=2:log-level=error:keyint=24:min-keyint=24:scenecut=0:level-idc=' +
      level +
      ':colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc',
    '-pix_fmt',
    'yuv420p10le',
    '-color_primaries',
    'bt2020',
    '-color_trc',
    'smpte2084',
    '-colorspace',
    'bt2020nc',
    '-tag:v',
    'hvc1',
    '-c:a',
    'aac',
    '-ac',
    '2',
    '-shortest',
    fixtureFolder + '/' + rateId + '.mp4',
  ]);
  const rateProbeStream = JSON.parse(
    execFileSync(
      'ffprobe',
      ['-v', 'error', '-show_streams', '-of', 'json', fixtureFolder + '/' + rateId + '.mp4'],
      { windowsHide: true, encoding: 'utf8' },
    ),
  ).streams[0];
  assert.equal(rateProbeStream.level, level === 5 ? 150 : 153);
  assert.equal(rateProbeStream.color_transfer, 'smpte2084');
  assert.equal(rateProbeStream.color_primaries, 'bt2020');
  assert.equal(rateProbeStream.pix_fmt, 'yuv420p10le');
}
ffmpeg([
  '-i',
  fixtureFolder + '/hdr36-rate.mp4',
  '-c',
  'copy',
  '-bsf:v',
  'hevc_metadata=tick_rate=54',
  fixtureFolder + '/hdr36timing-rate.mp4',
]);
// 保留完整 MKV 时间轴和音频，只让重复的视频包共享存储。电视不用把
// 数百 MiB 的长片整体读入内存，仍走与真实影片一致的 Range 和解封装。
const loop = root + '/stress-loop.mp4',
  stress = root + '/stress.mkv';
ffmpeg([
  '-f',
  'lavfi',
  '-i',
  'testsrc2=size=3840x2160:rate=24:duration=1',
  '-c:v',
  'libx265',
  '-preset',
  'ultrafast',
  '-x265-params',
  'pools=2:frame-threads=2:log-level=error:keyint=24:scenecut=0:repeat-headers=1:open-gop=0:level-idc=5.1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc',
  '-b:v',
  '64000k',
  '-maxrate',
  '80000k',
  '-bufsize',
  '64000k',
  '-pix_fmt',
  'yuv420p10le',
  '-tag:v',
  'hev1',
  loop,
]);
ffmpeg([
  '-stream_loop',
  '59',
  '-i',
  loop,
  '-f',
  'lavfi',
  '-i',
  'anullsrc=r=48000:cl=stereo:d=60',
  '-f',
  'lavfi',
  '-i',
  'aevalsrc=0.04*sin(2*PI*375*t)|0.04*sin(2*PI*750*t)|0.01*sin(2*PI*187.5*t)|0|0.01*sin(2*PI*375*t)|0.01*sin(2*PI*750*t):s=48000:c=5.1:d=60',
  '-map',
  '0:v:0',
  '-map',
  '1:a:0',
  '-map',
  '2:a:0',
  '-c:v',
  'copy',
  '-c:a:0',
  'aac',
  '-c:a:1',
  'dca',
  '-strict:a:1',
  'experimental',
  '-b:a:1',
  '1536k',
  '-disposition:a:0',
  'default',
  '-disposition:a:1',
  '0',
  '-shortest',
  stress,
]);
const audioProbe = JSON.parse(
  execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'a',
      '-show_entries',
      'stream=codec_name,channels,sample_rate:stream_disposition=default',
      '-of',
      'json',
      stress,
    ],
    { encoding: 'utf8', windowsHide: true },
  ),
);
assert.deepEqual(
  audioProbe.streams.map((s) => [
    s.codec_name,
    s.channels,
    Number(s.sample_rate),
    s.disposition.default,
  ]),
  [
    ['aac', 2, 48000, 1],
    ['dts', 6, 48000, 0],
  ],
);
const probe = JSON.parse(
  execFileSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v',
      '-show_entries',
      'packet=pos,size:stream=codec_name,pix_fmt,color_primaries,color_transfer,width,height:format=duration,bit_rate',
      '-of',
      'json',
      stress,
    ],
    { encoding: 'utf8', windowsHide: true },
  ),
);
const stream = probe.streams[0];
assert.deepEqual(
  [
    stream.codec_name,
    stream.pix_fmt,
    stream.color_primaries,
    stream.color_transfer,
    stream.width,
    stream.height,
  ],
  ['hevc', 'yuv420p10le', 'bt2020', 'smpte2084', 3840, 2160],
);
assert.equal(probe.packets.length, 1440);
assert.ok(Number(probe.format.bit_rate) > 55000000 && Number(probe.format.duration) >= 60);
const original = await readFile(stress),
  parts = [],
  slices = [],
  positions = new Map();
let cursor = 0,
  stored = 0;
function storeUntil(end) {
  assert.ok(end > cursor && end <= original.length);
  const bytes = original.subarray(cursor, end);
  const key = hash(bytes);
  if (!positions.has(key)) {
    positions.set(key, stored);
    parts.push(bytes);
    stored += bytes.length;
  }
  slices.push([cursor, end, positions.get(key)]);
  cursor = end;
}
for (const packet of probe.packets) {
  // ffprobe 指向 MKV Block 头，独立保留含相对时间码的前缀。
  storeUntil(Number(packet.pos) + 16);
  storeUntil(Number(packet.pos) + Number(packet.size));
}
storeUntil(original.length);
assert.ok(stored < 24 * 1024 * 1024);
const compact = Buffer.concat(parts);
function* stressRange(bytes, spans, start, end) {
  for (const [from, to, offset] of spans) {
    if (from >= end) break;
    if (to <= start) continue;
    yield bytes.subarray(offset + Math.max(0, start - from), offset + Math.min(end, to) - from);
  }
}
// 用服务端同一个切片函数，按不对齐的区间重建并逐字节核对整个文件。
for (let i = 0; i < original.length; i += 1024 * 1024 + 13) {
  const end = Math.min(original.length, i + 1024 * 1024 + 13);
  assert.ok(
    Buffer.concat([...stressRange(compact, slices, i, end)]).equals(original.subarray(i, end)),
  );
}
await writeFile(fixtureFolder + '/stress.bin', compact);
await writeFile(fixtureFolder + '/stress.json', JSON.stringify({ slices, size: original.length }));
await mkdir(service + '/probe-fixtures', { recursive: true });
for (const name of [
  'avc.mp4',
  'qtchapters.mp4',
  'ac3.mp4',
  'eac3.mp4',
  'hdr10.mp4',
  'hlg.mp4',
  'hdr-rate.mp4',
  'hdr36-rate.mp4',
  'hdr1080-rate.mp4',
  'hdr36timing-rate.mp4',
  'synthetic.sup',
  'stress.bin',
  'stress.json',
]) {
  await cp(fixtureFolder + '/' + name, service + '/probe-fixtures/' + name);
}
await writeFile(
  app + '/probe.js',
  'const stressBitrate=' +
    Number(probe.format.bit_rate) +
    ';\n' +
    (await readFile(app + '/probe.js', 'utf8')),
);
console.log('4K PQ MKV', probe.format, 'stored', stored);
const extra = String.raw`
const stressRange=${stressRange.toString()};
let stressData;
const probeFs=require('fs'),probePath=require('path');
service.register('saveProbeReport',m=>{
  const report=m.payload.report;
  if(!report||typeof report!=='object'||JSON.stringify(report).length>65536)return m.respond({returnValue:false,errorText:'Invalid probe report'});
  probeFs.writeFileSync('/tmp/fntv-webos-verify-result.json',JSON.stringify(report,null,2));
  m.respond({returnValue:true});
});
service.register('probeRuntime',m=>m.respond({returnValue:true,node:process.version,arch:process.arch}));
const probeNas=http.createServer((req,res)=>{
  const id=req.url.split('/').pop();
  if(req.headers.authorization!=='synthetic-probe-token'||!['avc','qtchapters','ac3','eac3','hdr10','hlg','hdr-rate','hdr36-rate','hdr1080-rate','hdr36timing-rate','synthetic-sup','stress'].includes(id)){res.writeHead(403);res.end();return;}
  if(id==='stress'){
    const {size,slices}=require('./probe-fixtures/stress.json');
    if(!stressData) stressData=probeFs.readFileSync(probePath.join(__dirname,'probe-fixtures','stress.bin'));
    const range=/^bytes=([0-9]+)-([0-9]*)$/.exec(req.headers.range||'');
    const start=range?Number(range[1]):0,end=range&&range[2]?Math.min(size,Number(range[2])+1):size;
    if(start>=end){res.writeHead(416);res.end();return;}
    const headers={'Content-Type':'video/x-matroska','Content-Length':end-start,'Accept-Ranges':'bytes'};
    if(range)headers['Content-Range']='bytes '+start+'-'+(end-1)+'/'+size;
    res.writeHead(range?206:200,headers);
    const source=require('stream').Readable.from(stressRange(stressData,slices,start,end),{objectMode:false});
    res.once('close',()=>source.destroy());
    source.pipe(res);
    return;
  }
  const bytes=probeFs.readFileSync(probePath.join(__dirname,'probe-fixtures',id==='synthetic-sup'?'synthetic.sup':id+'.mp4'));
  if(id==='synthetic-sup'){res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':bytes.length});res.end(bytes);return;}
  const range=/^bytes=([0-9]+)-([0-9]*)$/.exec(req.headers.range||'');
  if(!range){res.writeHead(200,{'Content-Length':bytes.length,'Content-Type':'video/mp4'});res.end(bytes);return;}
  const start=Number(range[1]),end=Math.min(bytes.length-1,range[2]?Number(range[2]):bytes.length-1);
  if(start>end){res.writeHead(416);res.end();return;}
  res.writeHead(206,{'Content-Type':'video/mp4','Content-Range':'bytes '+start+'-'+end+'/'+bytes.length,'Content-Length':end-start+1});
  res.end(bytes.subarray(start,end+1));
});
probeNas.listen(17878,'127.0.0.1');
`;
await writeFile(service + '/service.js', (await readFile(service + '/service.js', 'utf8')) + extra);
const definition = JSON.parse(await readFile(service + '/services.json', 'utf8'));
definition.services[0].commands.push({ name: 'saveProbeReport' }, { name: 'probeRuntime' });
await writeFile(service + '/services.json', JSON.stringify(definition, null, 2));
console.log(cli('package', [app, service, '--no-minify', '-o', root]));
const filename = 'org.fntv.webos.verify_0.0.1_all.ipk';
const bytes = await readFile(root + '/' + filename);
await writeFile(
  root + '/probe-manifest.json',
  JSON.stringify(
    {
      filename,
      sha256: hash(bytes),
      bytes: bytes.length,
      appId: appinfo.id,
      isolated: true,
      syntheticOnly: true,
      productionSha256: buildManifest.sha256,
      buildManifestSha256: hash(buildManifestBytes),
      probeSources: await Promise.all(
        ['scripts/build-device-probe.mjs', 'scripts/device-probe-client.mjs'].map(async (path) => ({
          path,
          sha256: hash(await readFile(at(path))),
        })),
      ),
    },
    null,
    2,
  ),
);
console.log(JSON.stringify({ filename, bytes: bytes.length, sha256: hash(bytes) }));
