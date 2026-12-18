import http from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { at } from './lib/project.mjs';
import { mkvChapters } from '../test/chapter-fixtures.mjs';
const fixture = mkvChapters();
const nas = http.createServer((req, res) => {
  const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
  if (!match || req.headers.authorization !== 'synthetic-token') {
    res.writeHead(403);
    res.end();
    return;
  }
  const start = Number(match[1]),
    end = Number(match[2]);
  res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${fixture.length}` });
  res.end(fixture.subarray(start, end + 1));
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
let html = (await readFile(at('apps/tv/index.html'), 'utf8')).replace(
  /<script[\s\S]*?<\/script>/g,
  '',
);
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
  'chapters.js',
];
html = html.replace(
  '</body>',
  `<style>#chapterProof{position:fixed;top:32%;left:10%;font:28px sans-serif;white-space:pre-wrap;color:white;z-index:3;max-width:700px}#chapterPreviewMenu{position:fixed;left:10%;top:22%;z-index:4}</style>
${scripts.map((name) => '<script src="' + name + '"></script>').join('')}
<pre id="chapterProof">合成章节验证：不读取私人媒体。\n当前位置 00:05 · 已暂停</pre>
<button id="chapterPreviewMenu">打开影片章节</button>
<script>
state.play={v:{media_guid:'synthetic-movie',duration:1200},info:{guid:'synthetic-item',type:'Episode'},streams:{audio_streams:[]}};
prepareViewing(state.play);state.play.loaded=true;relayConfig=${JSON.stringify(config)};
configureRelay=async()=>relayConfig;$('#shell').hidden=true;$('#player').hidden=false;
video={duration:1200,currentTime:5,paused:true,seeking:false,play:async()=>{},pause(){},async seekTo(time){this.currentTime=time;$('#chapterProof').textContent='章节跳转成功：'+clock(time)+' · 仍为暂停状态';$('#chapterProof').dataset.time=String(time)}};
$('#chapterPreviewMenu').onclick=chapterPanel;$('#playingTitle').textContent='章节与遥控跳转 · 合成片源';chapterPanel();
</script></body>`,
);
const preview = http.createServer(async (req, res) => {
  const path = new URL(req.url, 'http://127.0.0.1').pathname.slice(1);
  try {
    let body,
      type = 'text/javascript; charset=utf-8';
    if (!path || path === 'preview-chapters') {
      body = html;
      type = 'text/html; charset=utf-8';
    } else if (path === 'crypto-js.js')
      body = await readFile(at('third_party/crypto-js/crypto-js.js'));
    else if (scripts.includes(path) || ['style.css', 'icon.png', 'largeIcon.png'].includes(path)) {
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
  console.log('章节验证页面：http://127.0.0.1:' + preview.address().port + '/preview-chapters'),
);
