import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { at } from './lib/project.mjs';
import { assFixture } from '../test/ass-fixture.mjs';
const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>ASS 原样排版验证</title>
<style>body{background:#151b25;color:white;font:22px sans-serif;padding:30px}.stage{position:relative;width:960px;height:540px;background:black;margin:20px 0}.assSubtitles{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;pointer-events:none}button{padding:16px;margin-right:20px;font:inherit}pre{white-space:pre-wrap}</style>
<h1>ASS 原样排版验证</h1><div id="player" class="stage"><div id="subtitles"></div></div>
<button id="seek2">原片 2 秒</button><button id="seek3">原片 3 秒</button><button id="clear">原片 6 秒（字幕结束）</button>
<pre id="status">正在初始化真正的 libass WASM 与中日韩字体…</pre>
<script>const $=s=>document.querySelector(s);const state={play:{v:{width:640,height:360},info:{guid:'synthetic'}}};
let video={currentTime:2,paused:true},subtitleOffset=0;const viewingPrefs={fit:'contain'};
function log(){}function notify(message){$('#status').textContent=message}
</script><script src="ass-subtitles.js"></script><script>
function pixels(){const c=activeAssSubtitle.canvas,d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
let red=0,opaque=0,minX=c.width,maxX=0,minY=c.height,maxY=0;
for(let i=0;i<d.length;i+=4){if(d[i+3]>50)opaque++;if(d[i]>150&&d[i+1]<100&&d[i+2]<100&&d[i+3]>100){red++;minX=Math.min(minX,i/4%c.width);maxX=Math.max(maxX,i/4%c.width);minY=Math.min(minY,Math.floor(i/4/c.width));maxY=Math.max(maxY,Math.floor(i/4/c.width))}}
const result={time:video.currentTime,red,opaque,redBounds:[minX,minY,maxX,maxY]};$('#status').textContent=JSON.stringify(result,null,2);
$('#status').dataset.pass=String(video.currentTime<5?red>50&&opaque>100:opaque===0);return result}
async function show(time){video.currentTime=time;activeAssSubtitle.render(true);await new Promise(r=>setTimeout(r,500));pixels()}
$('#seek2').onclick=()=>show(2);$('#seek3').onclick=()=>show(3);$('#clear').onclick=()=>show(6);
(async()=>{try{const content=await(await fetch('/ass-fixture.ass')).text();const prepared=await prepareAssSubtitles(content,{guid:'ass'},state.play);commitAssSubtitles(prepared);await show(2)}catch(e){$('#status').textContent=e.stack;$('#status').dataset.pass='false'}})();
</script></html>`;
const assets = new Set([
  'subtitles-octopus.js',
  'subtitles-octopus-worker.js',
  'subtitles-octopus-worker.wasm',
  'NotoSansCJKsc-Regular.otf',
]);
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  try {
    let body,
      type = 'text/javascript; charset=utf-8';
    if (path === '/' || path === '/preview-ass') {
      body = html;
      type = 'text/html; charset=utf-8';
    } else if (path === '/ass-fixture.ass') {
      body = assFixture;
      type = 'text/plain; charset=utf-8';
    } else if (['/ass-subtitles.js', '/ass-worker.js'].includes(path))
      body = await readFile(at('apps/tv' + path));
    else if (
      path.startsWith('/vendor/libass/') &&
      assets.has(path.slice('/vendor/libass/'.length))
    ) {
      body = await readFile(at('third_party/libass-wasm/' + path.slice('/vendor/libass/'.length)));
      if (path.endsWith('.wasm')) type = 'application/wasm';
      if (path.endsWith('.otf')) type = 'font/otf';
    } else {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    response.end(body);
  } catch (error) {
    response.writeHead(500);
    response.end(error.message);
  }
});
server.listen(0, '127.0.0.1', () =>
  console.log('ASS 验证页面：http://127.0.0.1:' + server.address().port + '/preview-ass'),
);
