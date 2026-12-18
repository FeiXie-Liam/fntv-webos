import http from 'node:http';
import https from 'node:https';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { at } from './lib/project.mjs';
import { testCertificate } from '../test/certificate-fixture.mjs';
const serviceRequire = createRequire(new URL('../services/media/service.js', import.meta.url));
const seen = [];
const certificateMode = process.argv.includes('--certificate');
const fixtureCertificate = certificateMode ? testCertificate() : null;
const createNas = certificateMode
  ? (handler) => https.createServer(fixtureCertificate, handler)
  : (handler) => http.createServer(handler);
const nas = createNas(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk.toString();
  seen.push({
    path: request.url,
    cookie: !!request.headers.cookie,
    authorization: !!request.headers.authorization,
  });
  if (request.url === '/access_code_verify') {
    if (request.headers['x-access-code'] !== Buffer.from('synthetic-code').toString('base64')) {
      response.writeHead(403);
      response.end();
      return;
    }
    response.writeHead(204, {
      'Set-Cookie': 'os-access-code=synthetic-grant; Path=/; Max-Age=600',
    });
    response.end();
    return;
  }
  if (!request.headers.cookie?.includes('os-access-code=synthetic-grant')) {
    response.setHeader('Content-Type', 'text/html');
    response.end('<html>synthetic access-code gate</html>');
    return;
  }
  if (request.url.includes('/sys/img/')) {
    response.setHeader('Content-Type', 'image/png');
    response.end(Buffer.from([1, 2, 3]));
    return;
  }
  if (request.url.includes('/media/range/')) {
    response.writeHead(206, { 'Content-Range': 'bytes 0-3/4' });
    response.end('data');
    return;
  }
  if (request.url.includes('/loginByPassword')) {
    const payload = JSON.parse(body || '{}');
    if (
      payload.username !== 'synthetic-user' ||
      payload.password !== createHash('sha256').update('synthetic-password').digest('hex')
    ) {
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ code: -15, msg: 'synthetic credentials rejected' }));
      return;
    }
  }
  const data = request.url.includes('/loginByPassword')
    ? { token: 'synthetic-media-token' }
    : { username: 'synthetic-user' };
  response.setHeader('Content-Type', 'application/json');
  response.end(JSON.stringify({ code: 0, data }));
});
nas.listen(0, '127.0.0.1');
await once(nas, 'listening');
const nasBase =
  (certificateMode ? 'https' : 'http') + '://127.0.0.1:' + nas.address().port + '/prefix';
let relay, methods;
class FakeService {
  constructor() {
    methods = new Map();
  }
  register(name, callback) {
    methods.set(name, callback);
  }
}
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
    name === 'http' ? fakeHttp : name === 'webos-service' ? FakeService : serviceRequire(name),
  URL,
  URLSearchParams,
  Buffer,
  setTimeout,
  clearTimeout,
  setImmediate,
});
await once(relay, 'listening');
const relayBase = 'http://127.0.0.1:' + relay.address().port;
let html = await readFile(at('apps/tv/index.html'), 'utf8');
html = html.replace(/<script[\s\S]*?<\/script>/g, '');
html = html.replace(
  '</body>',
  `<style>#connectionProof{position:fixed;right:50px;top:130px;max-width:650px;white-space:pre-wrap;font:22px sans-serif;z-index:6}#verifyPaths{font:24px sans-serif;padding:20px}</style>
<pre id="connectionProof">合成 NAS 连接验证：使用页面所示的测试地址和凭据，不访问私人服务器。</pre>
<script>window.webOS={deviceInfo(){},service:{request(endpoint,options){let cancelled=false;
fetch('/luna',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({method:options.method,parameters:options.parameters,subscribe:options.subscribe})}).then(r=>r.json()).then(result=>{if(!cancelled)options.onSuccess(result)}).catch(e=>{if(!cancelled)options.onFailure({errorText:e.message})});return {cancel(){cancelled=true}}}}};</script>
<script src="crypto-js.js"></script><script src="app.js"></script><script src="player.js"></script><script src="nas-connection.js"></script>
<script src="certificates.js"></script>
<script src="episodes.js"></script><script src="media-library.js"></script><script src="browser.js"></script><script src="subtitles.js"></script><script src="viewing.js"></script><script src="connection-ui.js"></script>
<script>
route=async()=>{$('#main').innerHTML='<h1>合成 NAS 登录成功</h1><p>继续验证同一会话中的 API、图片与媒体 Range。</p><button id="verifyPaths">验证三类请求</button>';
$('#verifyPaths').onclick=async()=>{try{await api('user/info');const image=await fetchNas(state.base+'/v/api/v1/sys/img/poster.png',{headers:{Authorization:state.token}});await image.arrayBuffer();await configureRelay();const media=await fetch(mediaUrl('/v/api/v1/media/range/synthetic-file'),{headers:{Range:'bytes=0-3'}});const text=await media.text();
$('#connectionProof').textContent=JSON.stringify({loggedIn:!!state.token,base:state.base,api:true,image:image.ok,range:media.status===206&&text==='data',accessCodeStored:JSON.stringify(localStorage).includes('synthetic-code')},null,2);$('#connectionProof').dataset.pass='true'}catch(e){$('#connectionProof').textContent=e.message;$('#connectionProof').dataset.pass='false'}}};
login();$('#server').value=${JSON.stringify(nasBase)};$('#username').value='synthetic-user';$('#password').value='synthetic-password';$('#nasAccessCode').value='synthetic-code';
</script></body>`,
);
const scripts = new Set([
  'app.js',
  'player.js',
  'nas-connection.js',
  'certificates.js',
  'episodes.js',
  'media-library.js',
  'browser.js',
  'subtitles.js',
  'viewing.js',
  'connection-ui.js',
  'style.css',
  'icon.png',
  'largeIcon.png',
]);
const preview = http.createServer(async (request, response) => {
  const path = new URL(request.url, 'http://127.0.0.1').pathname;
  try {
    if (path === '/luna') {
      let body = '';
      for await (const chunk of request) body += chunk.toString();
      const input = JSON.parse(body),
        method = methods.get(input.method);
      if (!method) throw Error('Unknown synthetic Luna method');
      await method({
        payload: input.parameters || {},
        isSubscription: !!input.subscribe,
        respond(result) {
          response.setHeader('Content-Type', 'application/json');
          response.end(JSON.stringify({ ...result, ...(result.url ? { url: relayBase } : {}) }));
        },
      });
      return;
    }
    if (path === '/preview-state') {
      response.end(JSON.stringify({ requests: seen }));
      return;
    }
    let body,
      type = 'text/javascript; charset=utf-8';
    const filename = path.slice(1);
    if (path === '/' || path === '/preview-connection') {
      body = html;
      type = 'text/html; charset=utf-8';
    } else if (filename === 'crypto-js.js')
      body = await readFile(at('third_party/crypto-js/crypto-js.js'));
    else if (scripts.has(filename)) {
      body = await readFile(at('apps/tv/' + filename));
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
preview.listen(0, '127.0.0.1', () =>
  console.log('连接验证页面：http://127.0.0.1:' + preview.address().port + '/preview-connection'),
);
