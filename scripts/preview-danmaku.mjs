import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { at } from './lib/project.mjs';
const { DanmakuClient } = createRequire(import.meta.url)('../services/media/danmaku.js');
const client = new DanmakuClient();
const fixtures = [
  { p: '1,1,16777215,synthetic', m: '独立弹幕画布 · 原片时间同步' },
  { p: '1,5,16776960,synthetic', m: '顶部弹幕 · 颜色与透明度' },
  { p: '1,4,65535,synthetic', m: '底部弹幕 · 保留字幕区域' },
  { p: '2,1,16777215,synthetic', m: '后续弹幕保持轨道间距' },
];
let html = await readFile(at('apps/tv/index.html'), 'utf8');
html = html.replace(/<script[\s\S]*?<\/script>/g, '');
html = html.replace(
  '</body>',
  `<style>
#video{background:linear-gradient(145deg,#182536,#0c111d)}
#previewTools{position:fixed;bottom:170px;left:60px;z-index:55;max-width:1100px;font-size:20px}
#previewTools button{font-size:20px;padding:12px;margin:5px}#previewStatus{white-space:pre-wrap}
</style><script src="crypto-js.js"></script><script src="app.js"></script><script src="player.js"></script>
<script src="episodes.js"></script><script src="subtitles.js"></script><script src="speed.js"></script>
<script>
state.base=location.origin;state.token='synthetic-nas-token';
state.play={info:{guid:'synthetic',type:'Episode',parent_guid:'season',item:{tv_title:'合成测试剧',title:'合成第1集',episode_number:1}},v:{media_guid:'file'},streams:{audio_streams:[]},loaded:true};
let previewTime=2;video={get currentTime(){return previewTime},paused:true,pause(){},duration:600};
configureRelay=async()=>{relayConfig={url:location.origin,key:'synthetic-key'};relaySubscription={cancel(){}}};
loadPlayback=async()=>{};$('#shell').hidden=true;$('#player').hidden=false;$('#playingTitle').textContent='合成测试剧 · 第1集';
</script><script src="viewing.js"></script><script src="danmaku-renderer.js"></script><script src="danmaku.js"></script>
<section id="previewTools"><button id="preview2">原片 2 秒</button><button id="preview3">原片 3 秒</button>
<button id="preview20">原片 20 秒（清屏）</button><button id="previewPanel">打开弹幕菜单</button><pre id="previewStatus">正在加载…</pre></section>
<script>
const previewPixels=()=>{const c=$('#danmakuCanvas'),ctx=c.getContext('2d'),pixels=ctx.getImageData(0,0,c.width,c.height).data;
let opaque=0,bottom=0;for(let i=3;i<pixels.length;i+=4){if(pixels[i]>50){opaque++;if(Math.floor(i/4/c.width)>c.height*.76)bottom++}}
const info={time:previewTime,opaque,bottom,status:danmakuRun?.status};$('#previewStatus').textContent=JSON.stringify(info,null,2);$('#previewStatus').dataset.pass=String(previewTime<9?opaque>100&&bottom===0:opaque===0)};
async function previewSeek(t){previewTime=t;danmakuRun.dirty=true;await new Promise(r=>setTimeout(r,100));previewPixels()}
$('#preview2').onclick=()=>previewSeek(2);$('#preview3').onclick=()=>previewSeek(3);$('#preview20').onclick=()=>previewSeek(20);$('#previewPanel').onclick=danmakuPanel;
(async()=>{storeViewing('danmaku',{enabled:true,base:location.origin+'/provider'});storeViewing(danmakuMapKey(state.play),{provider:location.origin+'/provider',animeId:'42',episodeId:'43',title:'合成测试剧',episodeTitle:'第1话'});
await startDanmaku(state.play);hideControls();$('#subtitles').textContent='字幕安全区 · 弹幕不会占用这里';await previewSeek(2)})();
</script></body>`,
);
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  try {
    if (url.pathname.startsWith('/provider/api/v2/')) {
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify(
          url.pathname.includes('search/anime')
            ? {
                animes: [
                  { animeId: 42, animeTitle: '合成测试剧', typeDescription: 'TV', episodeCount: 1 },
                ],
              }
            : url.pathname.includes('/bangumi/')
              ? {
                  bangumi: {
                    animeTitle: '合成测试剧',
                    episodes: [{ episodeId: 43, episodeTitle: '第1话', episodeNumber: '1' }],
                  },
                }
              : { comments: fixtures },
        ),
      );
      return;
    }
    if (url.pathname === '/local/danmaku/config') {
      let body = '';
      for await (const chunk of request) body += chunk.toString();
      response.end(JSON.stringify(client.configure(JSON.parse(body))));
      return;
    }
    if (url.pathname === '/local/danmaku') {
      response.end(
        JSON.stringify(
          await client.read(url.searchParams.get('action'), {
            keyword: url.searchParams.get('keyword'),
            id: url.searchParams.get('id'),
          }),
        ),
      );
      return;
    }
    const allowed = new Set([
      'app.js',
      'player.js',
      'episodes.js',
      'subtitles.js',
      'speed.js',
      'viewing.js',
      'danmaku.js',
      'danmaku-renderer.js',
      'style.css',
      'icon.png',
    ]);
    const file = url.pathname.slice(1);
    let body,
      type = 'text/javascript; charset=utf-8';
    if (url.pathname === '/' || url.pathname === '/preview-danmaku') {
      body = html;
      type = 'text/html; charset=utf-8';
    } else if (file === 'crypto-js.js')
      body = await readFile(at('third_party/crypto-js/crypto-js.js'));
    else if (allowed.has(file)) {
      body = await readFile(at('apps/tv/' + file));
      if (file.endsWith('.css')) type = 'text/css';
      if (file.endsWith('.png')) type = 'image/png';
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
  console.log('弹幕验证页面：http://127.0.0.1:' + server.address().port + '/preview-danmaku'),
);
