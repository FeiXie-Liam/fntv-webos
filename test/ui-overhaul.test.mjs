import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { at } from '../scripts/lib/project.mjs';
import { ui } from './ui-harness.mjs';

function browserUi() {
  const h = ui();
  h.evaluate(readFileSync(at('apps/tv/media-library.js'), 'utf8'));
  h.evaluate(readFileSync(at('apps/tv/browser.js'), 'utf8'));
  h.evaluate(`state.token='synthetic';hydrateImages=()=>{}`);
  return h;
}

function mockBox(el, left, top, width, height) {
  Object.defineProperty(el, 'offsetWidth', { value: width, configurable: true });
  el.getBoundingClientRect = () => ({
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
  });
}

test('空间遥控器导航锁定横向货架与顶栏，按轴向重叠权重跨行跳转并跳过禁用按钮', () => {
  const h = ui();
  try {
    h.evaluate(`
      $('#nav').innerHTML='<button id="n1">首页</button><button id="n2">媒体库</button>';
      $('#main').innerHTML=
        '<div class="shelfRow"><button id="s1">S1</button><button id="s2">S2</button></div>'+
        '<div class="grid"><button id="g1" disabled>禁用</button><button id="g2">对齐卡</button><button id="g3">偏移卡</button></div>';
    `);
    const doc = h.w.document;
    mockBox(doc.querySelector('#n1'), 300, 20, 120, 48);
    mockBox(doc.querySelector('#n2'), 440, 20, 120, 48);
    mockBox(doc.querySelector('#s1'), 100, 160, 320, 180);
    mockBox(doc.querySelector('#s2'), 450, 160, 320, 180);
    mockBox(doc.querySelector('#g1'), 100, 420, 200, 280);
    mockBox(doc.querySelector('#g2'), 450, 420, 200, 280);
    mockBox(doc.querySelector('#g3'), 700, 420, 200, 280);

    doc.querySelector('#s2').focus();
    doc.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode: 39, bubbles: true }));
    assert.equal(doc.activeElement.id, 's2');

    doc.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode: 37, bubbles: true }));
    assert.equal(doc.activeElement.id, 's1');

    doc.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode: 40, bubbles: true }));
    assert.equal(doc.activeElement.id, 'g2');

    doc.querySelector('#n1').focus();
    doc.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode: 39, bubbles: true }));
    assert.equal(doc.activeElement.id, 'n2');
    doc.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode: 39, bubbles: true }));
    assert.equal(doc.activeElement.id, 'n2');
  } finally {
    h.close();
  }
});

test('首页 Hero 固定展示初始精选，切卡时不重绘 Hero 与全屏背景', async () => {
  const h = browserUi();
  try {
    h.evaluate(`
      api=async(path)=>{
        if(path==='mediadb/list') return [{guid:'lib-1',title:'电影库',category:'Movie'}];
        if(path==='play/list') return [{guid:'m1',type:'Movie',title:'沙丘2',backdrop:'/bd-m1.jpg',poster:'/p-m1.jpg',ts:600,duration:3600,overview:'第一部简介',media_stream:{resolutions:['4K'],color_range_type:['HDR10']}}];
        if(path==='item/list') return {list:[{guid:'m2',type:'Movie',title:'星际穿越',backdrop:'/bd-m2.jpg',poster:'/p-m2.jpg',release_date:'2014-11-07',overview:'虫洞穿越之旅',media_stream:{resolutions:['4K'],color_range_type:['Dolby Vision']}}],total:1};
        throw Error('unexpected '+path);
      };
    `);
    await h.evaluate(`route('home')`);
    const doc = h.w.document;
    const hero = doc.querySelector('#heroBanner');
    assert.ok(hero);
    assert.equal(hero.classList.contains('card'), false);
    assert.equal(doc.querySelectorAll('[data-group="continue"] .card').length, 1);
    assert.match(hero.querySelector('.heroTitle').textContent, /沙丘2/);
    assert.equal(hero.querySelector('.heroBackdropImg').dataset.img, '/bd-m1.jpg');
    assert.equal(hero.querySelector('.heroBackdropImg').dataset.imgWidth, '960');
    assert.equal(doc.querySelector('#backdrop').classList.contains('active'), false);
    assert.equal(doc.querySelector('#backdrop img'), null);

    const recentCard = doc.querySelector('[data-group="recent"] .card');
    recentCard.dispatchEvent(new h.w.FocusEvent('focusin', { bubbles: true }));
    await h.clock.tickAsync(300);
    assert.match(hero.querySelector('.heroTitle').textContent, /沙丘2/);
    assert.equal(hero.querySelector('.heroBackdropImg').dataset.img, '/bd-m1.jpg');
    assert.equal(doc.querySelector('#backdrop img'), null);
  } finally {
    h.close();
  }
});

test('影院播放器 HUD 渲染 10 个 SVG 图标按钮、技术规格药丸与分段时长，右侧抽屉与剧场选集互斥', async () => {
  const h = ui();
  try {
    const doc = h.w.document;
    const expectedIds = [
      'previousEpisode',
      'pause',
      'nextEpisode',
      'speed',
      'episodes',
      'audio',
      'subtitle',
      'mode',
      'seek',
      'stop',
    ];
    const buttons = [...doc.querySelectorAll('#controls button.iconControl')];
    assert.deepEqual(
      buttons.map((b) => b.id),
      expectedIds,
    );
    for (const btn of buttons) {
      assert.ok(btn.querySelector('svg[viewBox="0 0 24 24"]'), `${btn.id} 缺少 SVG 图标`);
      assert.ok(btn.getAttribute('aria-label'), `${btn.id} 缺少 aria-label`);
    }

    h.evaluate(`
      $('#player').hidden=false;
      playbackRate=1.5;
      state.play={v:{width:3840,height:2160,codec_name:'hevc',color_range_type:'Dolby Vision'},decoder:'hardware'};
      updatePlayingInfo();
      renderPlayerTime(125, 3600);
    `);
    const pills = [...doc.querySelectorAll('#playingInfo .specPill')];
    assert.ok(pills.length >= 5);
    assert.ok(doc.querySelector('#playingInfo .specPill.isHdr'));
    assert.ok(doc.querySelector('#playingInfo .specPill.isAccent'));
    assert.match(doc.querySelector('#playingInfo').textContent, /1\.5×/);
    assert.equal(doc.querySelector('#time .timePlayed').textContent, '02:05');
    assert.equal(doc.querySelector('#time .timeTotal').textContent, '1:00:00');
    assert.match(doc.querySelector('#time .timeRemain').textContent, /剩余 57:55/);
    assert.ok(parseFloat(doc.querySelector('#progress').style.width) > 3);

    h.evaluate(`speedPanel()`);
    const dialog = doc.querySelector('#playerDialog');
    assert.equal(dialog.hidden, false);
    assert.equal(dialog.classList.contains('dialogTheater'), false);
    assert.ok(dialog.querySelector('.panelHeader'));
    assert.ok(dialog.querySelector('.panelBody'));
    assert.ok(dialog.querySelector('.panelFooter'));

    h.evaluate(`
      api=async(path)=>{
        if(path.startsWith('item/')) return {guid:'s1',parent_guid:'tv1',type:'Season',title:'第一季'};
        if(path.startsWith('season/list/')) return [{guid:'s1',season_number:1,title:'第一季'}];
        if(path.startsWith('episode/list/')) return [{guid:'ep1',episode_number:1,title:'序章',poster:'/ep1.jpg',ts:180,duration:1800}];
        return [];
      };
      state.play={info:{guid:'ep1',parent_guid:'s1',type:'Episode',item:{title:'序章',episode_number:1}},streams:{video_streams:[],audio_streams:[],subtitle_streams:[],files:[]},v:{}};
    `);
    await h.evaluate(`episodesPanel()`);
    assert.equal(dialog.classList.contains('dialogTheater'), true);
    assert.ok(dialog.querySelector('.panel.episodePanel'));
    assert.ok(dialog.querySelector('.episodeBadge'));
    assert.ok(dialog.querySelector('.cardProgressBar'));

    h.evaluate(`closePanel()`);
    assert.equal(dialog.hidden, true);
    assert.equal(dialog.classList.contains('dialogTheater'), false);
  } finally {
    h.close();
  }
});

test('缺少可选时钟节点时 updateClocks 与 updatePlayerClock 不报错', () => {
  const h = ui();
  try {
    h.evaluate(`
      $('#headerClock')?.remove();
      $('#playerClock')?.remove();
      updateClocks();
      updatePlayerClock();
    `);
    assert.ok(true);
  } finally {
    h.close();
  }
});

test('首页切卡零额外图片请求，同 URL 去重且详情页保留全幅柔焦背板', async () => {
  const h = ui();
  try {
    h.evaluate(readFileSync(at('apps/tv/media-library.js'), 'utf8'));
    h.evaluate(readFileSync(at('apps/tv/browser.js'), 'utf8'));
    h.evaluate(`state.base='https://example.test';state.token='synthetic';`);
    h.w.fetchedUrls = [];
    let seq = 0;
    h.w.URL.createObjectURL = () => `blob:img-${++seq}`;
    h.w.URL.revokeObjectURL = () => {};
    h.w.fetch = (url) => {
      h.w.fetchedUrls.push(url);
      return Promise.resolve({
        ok: true,
        blob: async () => ({ type: 'image/jpeg' }),
      });
    };
    h.evaluate(`
      api=async(path)=>{
        if(path==='mediadb/list') return [{guid:'lib-1',title:'电影库',category:'Movie'}];
        if(path==='play/list') return [
          {guid:'m1',type:'Movie',title:'初始片',backdrop:'/bd-shared.jpg',poster:'/bd-shared.jpg',ts:100,duration:1000},
          {guid:'m2',type:'Movie',title:'第二片',backdrop:'/bd-m2.jpg',poster:'/p-m2.jpg',ts:200,duration:1000},
          {guid:'m3',type:'Movie',title:'第三片',backdrop:'/bd-m3.jpg',poster:'/p-m3.jpg',ts:300,duration:1000},
        ];
        if(path==='item/list') return {list:[
          {guid:'m4',type:'Movie',title:'重复海报片',poster:'/bd-shared.jpg'},
        ],total:1};
        if(path==='item/m2') return {guid:'m2',type:'Movie',title:'第二片',backdrop:'/bd-m2.jpg',poster:'/p-m2.jpg',overview:'详情简介'};
        if(path==='stream/list/m2') return {files:[],video_streams:[]};
        throw Error('unexpected '+path);
      };
    `);
    await h.evaluate(`route('home')`);
    for (const img of h.w.document.querySelectorAll('[data-img]')) {
      img.getBoundingClientRect = () => ({
        left: 100,
        top: 100,
        right: 500,
        bottom: 500,
        width: 400,
        height: 400,
      });
    }
    h.evaluate(`hydrateImages()`);
    await h.clock.tickAsync(0);
    // 同 URL（/bd-shared.jpg?w=560 在继续观看与重复海报片之间）只发起一次 fetch
    assert.equal(h.w.fetchedUrls.filter((u) => u.includes('/bd-shared.jpg?w=560')).length, 1);

    const beforeFocusCount = h.w.fetchedUrls.length;
    const cards = [...h.w.document.querySelectorAll('[data-group="continue"] .card')];
    cards[1].dispatchEvent(new h.w.FocusEvent('focusin', { bubbles: true }));
    cards[2].dispatchEvent(new h.w.FocusEvent('focusin', { bubbles: true }));
    await h.clock.tickAsync(400);
    assert.equal(h.w.fetchedUrls.length, beforeFocusCount);

    await h.evaluate(`detail({guid:'m2',type:'Movie',title:'第二片'})`);
    assert.ok(h.w.document.querySelector('#backdrop').classList.contains('detailBackdrop'));
    assert.equal(h.w.document.querySelector('#backdrop img').dataset.img, '/bd-m2.jpg');
    assert.equal(h.w.document.querySelector('#backdrop img').dataset.imgWidth, '1280');
  } finally {
    h.close();
  }
});
