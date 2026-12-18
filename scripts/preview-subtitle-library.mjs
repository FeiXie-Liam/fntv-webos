import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { at } from './lib/project.mjs';
let html = await readFile(at('apps/tv/index.html'), 'utf8');
html = html.replace(/<script[\s\S]*?<\/script>/g, '');
const track = {
  guid: 'synthetic-subtitle',
  media_guid: 'synthetic-file',
  title: '合成中文字幕.srt',
  is_external: 1,
  is_bitmap: 0,
  format: 'srt',
  trim_id: 'synthetic-trim',
  language: 'zho',
};
let saved = false,
  writes = 0;
html = html.replace(
  '</body>',
  `<script src="crypto-js.js"></script><script src="app.js"></script>
<script src="player.js"></script><script src="episodes.js"></script><script src="subtitles.js"></script><script src="speed.js"></script>
<script src="media-library.js"></script><script src="browser.js"></script>
<script>
state.base=location.origin;state.token='synthetic-nas-token';
state.play={info:{guid:'synthetic-item',type:'Episode',parent_guid:'synthetic-season',item:{tv_title:'合成测试剧',title:'第1集',episode_number:1}},
v:{media_guid:'synthetic-file'},subtitleGuid:'_no_display_',streams:{audio_streams:[],subtitle_streams:[]},loaded:true};
video={currentTime:2,duration:600,paused:true,pause(){},play:async()=>{}};
configureRelay=async()=>{relayConfig={url:location.origin,key:'synthetic-key'};relaySubscription={cancel(){}}};
relayConfig={url:location.origin,key:'synthetic-key'};relaySubscription={cancel(){}};
$('#shell').hidden=true;$('#player').hidden=false;$('#playingTitle').textContent='合成测试剧 · 在线与 NAS 字幕验证';
</script><script src="viewing.js"></script><script src="subtitle-library.js"></script>
<style>#video{background:linear-gradient(145deg,#182536,#0c111d)}#previewTools{position:fixed;top:100px;left:65px;z-index:55;font:24px sans-serif;max-width:750px}#previewTools button{font:inherit;margin:8px;padding:16px}#previewStatus{white-space:pre-wrap}</style>
<section id="previewTools"><p>合成 NAS：不会读取或修改私人文件</p><button id="previewOnline">搜索在线字幕</button><button id="previewNas">从 NAS 选择字幕</button><button id="previewMenu">字幕菜单</button><pre id="previewStatus"></pre></section>
<script>
$('#previewOnline').onclick=onlineSubtitlePanel;$('#previewNas').onclick=()=>nasSubtitlePanel();$('#previewMenu').onclick=subtitlePanel;
function previewStatus(){const subtitle=$('#subtitles').textContent;$('#previewStatus').textContent=JSON.stringify({selected:state.play.subtitleGuid,subtitle},null,2);$('#previewStatus').dataset.pass=String(subtitle==='合成字幕：搜索、下载与切换成功')}
setInterval(previewStatus,200);hideControls();previewStatus();
</script></body>`,
);
const scripts = new Set([
  'app.js',
  'player.js',
  'episodes.js',
  'subtitles.js',
  'speed.js',
  'media-library.js',
  'browser.js',
  'viewing.js',
  'subtitle-library.js',
  'style.css',
  'icon.png',
  'largeIcon.png',
]);
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  try {
    if (url.pathname.startsWith('/v/api/')) {
      if (request.headers.authorization !== 'synthetic-nas-token' || !request.headers.authx) {
        response.writeHead(401);
        response.end();
        return;
      }
      let data,
        body = '';
      for await (const chunk of request) body += chunk.toString();
      const payload = body ? JSON.parse(body) : {};
      if (url.pathname.endsWith('/subtitle/search'))
        data = {
          lan: payload.lan,
          subtitles: [
            {
              filename: '合成测试剧.S01E01.2160p.zh-CN.srt',
              format: 'srt',
              source: '合成字幕库',
              download: 42,
              trim_id: 'synthetic-trim',
            },
          ],
        };
      else if (
        url.pathname.endsWith('/subtitle/download') ||
        url.pathname.endsWith('/subtitle/mark')
      ) {
        if (
          payload.media_guid !== 'synthetic-file' ||
          (url.pathname.endsWith('/mark') && request.method !== 'PUT')
        )
          throw Error('Invalid synthetic request');
        saved = true;
        writes++;
        data = track;
      } else if (url.pathname.endsWith('/getAppAuthorizedDir'))
        data = { authDirList: [{ path: '/synthetic', comment: '合成 NAS 字幕库' }] };
      else if (url.pathname.endsWith('/server/path'))
        data =
          payload.path === '/synthetic'
            ? [{ filename: 'Subtitles', is_dir: true }]
            : [
                { filename: '合成中文字幕.srt', is_dir: false },
                { filename: 'movie.mkv', is_dir: false },
              ];
      else if (url.pathname.includes('/stream/list/'))
        data = { subtitle_streams: saved ? [track] : [] };
      else if (url.pathname.endsWith('/subtitle/predownload')) {
        writes++;
        data = true;
      } else data = [];
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ code: 0, data }));
      return;
    }
    if (url.pathname === '/media-subtitle') {
      response.end('1\n00:00:01,000 --> 00:00:08,000\n合成字幕：搜索、下载与切换成功\n');
      return;
    }
    let body,
      type = 'text/javascript; charset=utf-8';
    const filename = url.pathname.slice(1);
    if (url.pathname === '/' || url.pathname === '/preview-subtitle-library') {
      body = html;
      type = 'text/html; charset=utf-8';
    } else if (url.pathname === '/preview-state') {
      body = JSON.stringify({ saved, writes });
      type = 'application/json';
    } else if (filename === 'crypto-js.js')
      body = await readFile(at('third_party/crypto-js/crypto-js.js'));
    else if (scripts.has(filename)) {
      body = await readFile(at('apps/tv/' + filename));
      // Keep the API and UI implementation intact, suppress only automatic startup routing in this fixture.
      if (filename === 'browser.js') body = body.toString().replace(/route\('home'\);\s*$/, '');
      if (filename.endsWith('.css')) type = 'text/css';
      if (filename.endsWith('.png')) type = 'image/png';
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
// Subtitle bytes normally come from the authenticated relay, not the JSON NAS API.
html = html.replace(
  'setInterval(previewStatus,200);',
  `const originalMediaUrl=mediaUrl;mediaUrl=function(path){return path.includes('/subtitle/dl/')?location.origin+'/media-subtitle':originalMediaUrl(path)};setInterval(previewStatus,200);`,
);
server.listen(0, '127.0.0.1', () =>
  console.log(
    '字幕库验证页面：http://127.0.0.1:' + server.address().port + '/preview-subtitle-library',
  ),
);
