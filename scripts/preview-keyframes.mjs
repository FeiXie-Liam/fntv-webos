import http from 'node:http';
import { once } from 'node:events';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { at } from './lib/project.mjs';
await mkdir(at('work/keyframe-verification'), { recursive: true });
const fixtures = new Map(),
  reference = [];
for (const [id, extension, codec] of [
  ['mp4', 'mp4', 'libx264'],
  ['mkv', 'mkv', 'libx264'],
  ['webm', 'webm', 'libvpx-vp9'],
]) {
  const filename = at('work/keyframe-verification/synthetic.' + extension);
  execFileSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=24:duration=10',
      '-c:v',
      codec,
      ...(codec === 'libx264'
        ? ['-preset', 'ultrafast', '-bf', '2']
        : ['-deadline', 'realtime', '-cpu-used', '8']),
      '-g',
      '48',
      '-keyint_min',
      '48',
      '-sc_threshold',
      '0',
      '-pix_fmt',
      'yuv420p',
      '-an',
      filename,
    ],
    { windowsHide: true },
  );
  fixtures.set(id, await readFile(filename));
  const result = JSON.parse(
    execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-skip_frame',
        'nokey',
        '-show_frames',
        '-show_entries',
        'frame=key_frame,best_effort_timestamp_time',
        '-of',
        'json',
        filename,
      ],
      { encoding: 'utf8', windowsHide: true },
    ),
  );
  const times = result.frames
    .filter((frame) => frame.key_frame === 1)
    .map((frame) => Number(frame.best_effort_timestamp_time));
  reference.push({
    id,
    target: 7,
    keyframe: Math.max(...times.filter((time) => time <= 7)),
    times,
  });
}
await writeFile(
  at('work/keyframe-verification/reference.json'),
  JSON.stringify(reference, null, 2),
);
const requests = [];
let active = 0;
const nas = http.createServer((req, res) => {
  const id = req.url.split('/').pop(),
    bytes = fixtures.get(id),
    range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
  if (!bytes || req.headers.authorization !== 'synthetic-token' || !range) {
    res.writeHead(403);
    res.end();
    return;
  }
  const start = Number(range[1]),
    end = Math.min(bytes.length - 1, range[2] ? Number(range[2]) : bytes.length - 1);
  if (start > end) {
    res.writeHead(416);
    res.end();
    return;
  }
  requests.push({ id, start, end });
  active++;
  res.on('close', () => active--);
  res.writeHead(206, {
    'Content-Range': `bytes ${start}-${end}/${bytes.length}`,
    'Content-Length': end - start + 1,
  });
  res.end(bytes.subarray(start, end + 1));
});
nas.listen(0, '127.0.0.1');
await once(nas, 'listening');
let relay, methods;
class FakeService {
  constructor() {
    methods = new Map();
  }
  register(name, callback) {
    methods.set(name, callback);
  }
}
const require = createRequire(new URL('../services/media/service.js', import.meta.url));
const fakeHttp = {
  ...http,
  createServer(callback) {
    relay = http.createServer(callback);
    const listen = relay.listen.bind(relay);
    relay.listen = () => listen(0, '127.0.0.1');
    return relay;
  },
};
runInNewContext(await readFile(at('services/media/service.js'), 'utf8'), {
  require: (name) =>
    name === 'http' ? fakeHttp : name === 'webos-service' ? FakeService : require(name),
  URL,
  URLSearchParams,
  Buffer,
  setTimeout,
  clearTimeout,
  setImmediate,
});
await once(relay, 'listening');
let config;
methods.get('configure')({
  payload: { base: 'http://127.0.0.1:' + nas.address().port, token: 'synthetic-token' },
  isSubscription: true,
  respond(value) {
    config = value;
  },
});
config.url = 'http://127.0.0.1:' + relay.address().port;
const scripts = [
  'crypto-js.js',
  'app.js',
  'player.js',
  'episodes.js',
  'media-library.js',
  'browser.js',
  'subtitles.js',
  'speed.js',
  'viewing.js',
  'seek-thumbnails.js',
];
let html = (await readFile(at('apps/tv/index.html'), 'utf8')).replace(
  /<script[\s\S]*?<\/script>/g,
  '',
);
html = html.replace(
  '</body>',
  `<style>#previewProof{position:fixed;left:60px;top:100px;font:22px monospace;white-space:pre-wrap;color:white;z-index:65;max-width:700px}#previewActions{position:fixed;left:60px;top:35px;z-index:65}</style>
${scripts.map((name) => '<script src="' + name + '"></script>').join('')}
<div id="previewActions"><button id="verifyKeyframes">验证三种容器</button><button id="previewHold">预览 7 秒附近</button><button id="previewRelease">松手跳转</button></div>
<pre id="previewProof">合成片源与真实关键帧解码验证，不读取私人媒体。</pre>
<script>
state.play={v:{media_guid:'mp4',duration:10},info:{guid:'synthetic-item'},streams:{audio_streams:[]}};prepareViewing(state.play);state.play.loaded=true;relayConfig=${JSON.stringify(config)};
$('#shell').hidden=true;$('#player').hidden=false;$('#playingTitle').textContent='关键帧预览 · 合成片源';
video={duration:10,currentTime:1,paused:false,pause(){this.paused=true},async play(){this.paused=false},async seekTo(time){this.currentTime=time;$('#previewProof').textContent='已跳转到 '+time+' 秒；预览解码器已停止'}};
let holdTimer=null;
$('#previewHold').onclick=()=>{seekBy(6);clearInterval(holdTimer);holdTimer=setInterval(()=>seekBy(0),160)};
$('#previewRelease').onclick=()=>{clearInterval(holdTimer);holdTimer=null;commitSeekPreview()};
$('#verifyKeyframes').onclick=async()=>{
clearInterval(holdTimer);cancelSeekPreview();const summary=[];
for(const entry of ${JSON.stringify(reference)}){
const worker=new Worker('preview-worker.js'),start=performance.now();
try{const result=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('worker timeout')),6000);worker.onmessage=e=>{clearTimeout(timer);resolve(e.data)};worker.onerror=e=>{clearTimeout(timer);reject(Error(e.message))};worker.postMessage({id:1,time:entry.target,url:mediaUrl('/v/api/v1/media/range/'+entry.id)})});
if(result.error)throw Error(result.error);const rgba=new Uint8Array(result.rgba),colored=rgba.some((value,index)=>index%4!==3&&value>80);if(Math.abs(result.time-entry.keyframe)>0.05||!colored)throw Error('时间或画面与 ffprobe 不符：实际 '+result.time+'，预期 '+entry.keyframe+'，有画面 '+colored);
const canvas=document.createElement('canvas');canvas.width=320;canvas.height=180;canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(result.rgba),320,180),0,0);document.querySelector('#previewProof').appendChild(canvas);
summary.push({id:entry.id,time:result.time,expected:entry.keyframe,bytes:result.bytes,requests:result.requests,ms:Math.round(performance.now()-start),pass:true});
}catch(e){summary.push({id:entry.id,pass:false,error:e.message})}finally{worker.terminate()}
}
$('#previewProof').textContent=JSON.stringify(summary,null,2);$('#previewProof').dataset.pass=String(summary.every(x=>x.pass));
await fetch('/verification-result',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(summary)});
};
</script></body>`,
);
const extra = new Set([
  'preview-worker.js',
  'preview-source.js',
  'style.css',
  'icon.png',
  'largeIcon.png',
]);
const preview = http.createServer(async (req, res) => {
  const path = new URL(req.url, 'http://127.0.0.1').pathname.slice(1);
  try {
    if (path === 'verification-result' && req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      if (body.length > 8192) throw Error('Result too large');
      await writeFile(
        at('work/keyframe-verification/browser-result.json'),
        JSON.stringify({ results: JSON.parse(body), requests, active }, null, 2),
      );
      res.end('saved');
      return;
    }
    let body,
      type = 'text/javascript; charset=utf-8';
    if (!path || path === 'preview-keyframes') {
      body = html;
      type = 'text/html; charset=utf-8';
    } else if (path === 'crypto-js.js')
      body = await readFile(at('third_party/crypto-js/crypto-js.js'));
    else if (path === 'vendor/mediabunny.js')
      body = await readFile(at('third_party/mediabunny/mediabunny.js'));
    else if (scripts.includes(path) || extra.has(path)) {
      body = await readFile(at('apps/tv/' + path));
      if (path === 'browser.js') body = body.toString().replace(/route\('home'\);\s*$/, '');
      if (path.endsWith('.css')) type = 'text/css';
      if (path.endsWith('.png')) type = 'image/png';
    } else {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(body);
  } catch (error) {
    res.writeHead(500);
    res.end(error.message);
  }
});
preview.listen(0, '127.0.0.1', () =>
  console.log('关键帧验证页面：http://127.0.0.1:' + preview.address().port + '/preview-keyframes'),
);
