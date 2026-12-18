import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { ui } from './ui-harness.mjs';
import { at } from '../scripts/lib/project.mjs';
const { discoverServers, question } = createRequire(import.meta.url)(
  '../services/media/discovery.js',
);
test('电视发现只验证同一子网已响应的设备与已保存地址，去重且不采信 SSDP 的 Location', async () => {
  const requests = [];
  const savedHost = '192.168.12.4';
  const results = await discoverServers(['http://' + savedHost + ':8111', 'https://example.org'], {
    interfaces: [{ address: '192.168.12.5', netmask: '255.255.255.0' }],
    identify: async (ip, port) => {
      requests.push([ip, port]);
      return !ip.endsWith('.3');
    },
    listen: async (receive) => {
      const data = question('_smb._tcp.local', 12);
      data[2] = 128;
      data[7] = 1;
      for (const address of [
        '192.168.12.2',
        '192.168.12.2',
        '192.168.12.3',
        '192.168.12.5',
        '192.168.14.9',
        '127.0.0.1',
        '192.168.12.255',
      ])
        receive(data, { address });
      receive(
        Buffer.from(
          'HTTP/1.1 200 OK\r\nST: urn:schemas-upnp-org:device:MediaServer:1\r\nLocation: http://example.org/\r\n',
        ),
        { address: '192.168.12.6' },
      );
    },
  });
  assert.deepEqual(requests, [
    ['192.168.12.4', 8111],
    ['192.168.12.2', 5666],
    ['192.168.12.3', 5666],
    ['192.168.12.6', 5666],
  ]);
  assert.equal(results.length, 3);
});
test('登录页自动发现不会覆盖输入，选择后填入地址并聚焦用户名', async () => {
  const h = ui();
  try {
    h.evaluate(
      readFileSync(at('apps/tv/connection-ui.js'), 'utf8').split('function commitNasSession')[0],
    );
    h.evaluate(
      `$('#main').innerHTML='<form id="login"><input id="server" value="my-id"><input id="username"></form>';savedConnections=()=>[];serviceCall=async()=>({servers:['http://discovery.example.test:5666']});wireServerDiscovery($('#login'),$('#server'))`,
    );
    await h.clock.tickAsync(1);
    assert.equal(h.evaluate("$('#server').value"), 'my-id');
    const navigate = (keyCode) =>
      h.w.document.activeElement.dispatchEvent(
        new h.w.KeyboardEvent('keydown', { keyCode, bubbles: true, cancelable: true }),
      );
    h.evaluate("$('#server').focus()");
    navigate(38);
    assert.equal(
      h.w.document.activeElement,
      h.w.document.querySelector('.discoveredServers button'),
    );
    navigate(39);
    assert.equal(h.w.document.activeElement.id, 'server');
    navigate(38);
    h.w.document.activeElement.click();
    assert.equal(h.evaluate("$('#server').value"), 'http://discovery.example.test:5666');
    assert.equal(h.w.document.activeElement.id, 'username');
  } finally {
    h.close();
  }
});
function setup() {
  const h = ui();
  h.evaluate(
    `$('#player').hidden=false;state.play={loaded:false,v:{duration:600},info:{item:{duration:600}}};window.jumps=[];video={currentTime:90,paused:false,readyState:4,seekTo:async time=>window.jumps.push(time)};offerResume(state.play,90)`,
  );
  return h;
}
test('详情页从头播放经过章节模块仍保留片头，普通续播和自动换集各自使用正确起点', async () => {
  const h = ui();
  try {
    h.evaluate('focusFirst=()=>{}');
    for (const path of ['media-library.js', 'browser.js', 'viewing.js', 'chapters.js'])
      h.evaluate(readFileSync(at('apps/tv/' + path), 'utf8'));
    h.evaluate(`window.record=42;api=async path=>path==='play/info'?
      {item:{duration:600,title:'Movie'},ts:window.record,guid:'film'}:
      {video_streams:[{duration:600,media_guid:'media',guid:'v'}],audio_streams:[],files:[]};
      saveProgress=async()=>{}; loadPlayback=async resume=>{window.loadedAt=resume};`);
    await h.evaluate("play('film',0,true)");
    assert.equal(h.w.loadedAt, 0);
    assert.equal(h.evaluate('state.play.explicitRestart && state.play.introHandled'), true);
    assert.equal(h.evaluate('resumeChoice'), null);
    await h.evaluate("play('film')");
    assert.equal(h.w.loadedAt, 42);
    assert.equal(h.evaluate('!!resumeChoice'), true);
    await h.evaluate("play('film',0)");
    assert.equal(h.w.loadedAt, 0);
    assert.equal(h.evaluate('state.play.introHandled'), false);
    for (const record of [0, 600, -10, null]) {
      h.w.record = record;
      await h.evaluate("play('film')");
      assert.equal(h.w.loadedAt, 0);
      assert.equal(h.evaluate('resumeChoice'), null);
    }
  } finally {
    h.close();
  }
});
test('续播提示仅在可播放时开始倒计时，默认继续，五秒后关闭且不重跳', async () => {
  const h = setup();
  try {
    await h.clock.tickAsync(6000);
    assert.equal(h.w.document.querySelector('.resumeChoice'), null);
    h.evaluate('state.play.loaded=true');
    await h.clock.tickAsync(100);
    assert.match(h.w.document.activeElement.textContent, /继续播放/);
    await h.clock.tickAsync(4999);
    assert.ok(h.w.document.querySelector('.resumeChoice'));
    await h.clock.tickAsync(1);
    assert.equal(h.w.document.querySelector('.resumeChoice'), null);
    assert.equal(h.w.jumps.length, 0);
  } finally {
    h.close();
  }
});
test('遥控器向右确认从头播放；无进度不提示，旧选择不能控制新影片', async () => {
  const h = setup();
  try {
    h.evaluate('state.play.loaded=true');
    await h.clock.tickAsync(100);
    for (const keyCode of [39, 13])
      h.w.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode, cancelable: true }));
    assert.deepEqual([...h.w.jumps], [0]);
    assert.equal(h.evaluate('state.play.introHandled && state.play.explicitRestart'), true);
    h.evaluate('offerResume(state.play,0)');
    assert.equal(h.w.document.querySelector('.resumeChoice'), null);
    h.evaluate('offerResume(state.play,55);state.play=null');
    h.w.document.querySelector('.resumeChoice button:last-child').click();
    await h.clock.tickAsync(100);
    assert.equal(h.w.jumps.length, 1);
    assert.equal(h.w.document.querySelector('.resumeChoice'), null);
  } finally {
    h.close();
  }
});
test('确认继续或按返回仅收起提示，原生播放器选择从头回到零秒', async () => {
  const h = setup();
  try {
    h.evaluate('state.play.loaded=true; delete video.seekTo');
    for (const keyCode of [13, 461]) {
      h.evaluate('offerResume(state.play,90)');
      h.w.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode, cancelable: true }));
      assert.equal(h.evaluate('video.currentTime'), 90);
      assert.equal(h.w.document.querySelector('.resumeChoice'), null);
      assert.equal(h.w.document.activeElement.id, 'pause');
    }
    h.evaluate("offerResume(state.play,90);$('.resumeChoice button:last-child').click()");
    assert.equal(h.evaluate('video.currentTime'), 0);
    for (const invalid of [0, -1, 600, 900, NaN, Infinity]) {
      h.evaluate('offerResume(state.play,' + invalid + ')');
      assert.equal(h.evaluate('resumeChoice'), null);
    }
  } finally {
    h.close();
  }
});
