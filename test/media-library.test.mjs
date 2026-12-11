import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { at } from '../scripts/lib/project.mjs';
import { ui } from './ui-harness.mjs';

function browser() {
  const h = ui();
  h.evaluate(readFileSync(at('apps/tv/media-library.js'), 'utf8'));
  h.evaluate(readFileSync(at('apps/tv/browser.js'), 'utf8'));
  h.evaluate(`state.token='synthetic';hydrateImages=()=>{}`);
  return h;
}
function fixtures(h) {
  h.w.historyFixture = [
    {
      guid: 'ep-new',
      type: 'Episode',
      parent_guid: 'season-2',
      title: '新的一集',
      season_number: 2,
      episode_number: 3,
      ts: 120,
    },
    { guid: 'movie', type: 'Movie', title: '电影', ts: 90 },
    {
      guid: 'ep-old',
      type: 'Episode',
      parent_guid: 'season-1',
      title: '旧的一集',
      season_number: 1,
      episode_number: 9,
      ts: 900,
    },
    {
      guid: 'ep-other',
      type: 'Episode',
      parent_guid: 'other-season',
      title: '另一部剧',
      episode_number: 1,
      ts: 30,
    },
  ];
  h.w.metadataFixture = {
    'season-2': { guid: 'season-2', type: 'Season', parent_guid: 'tv' },
    'season-1': { guid: 'season-1', type: 'Season', parent_guid: 'tv' },
    'other-season': { guid: 'other-season', type: 'Season', parent_guid: 'other-tv' },
    tv: { guid: 'tv', type: 'TV', title: '同名电视剧', posters: '/series-poster.jpg' },
    'other-tv': { guid: 'other-tv', type: 'TV', title: '同名电视剧', posters: '/other-poster.jpg' },
  };
  h.evaluate(`api=async(path)=>{
    if(path==='play/list')return window.historyFixture;
    if(path==='mediadb/list')return [];
    if(path==='item/list')return {list:[],total:0};
    const item=window.metadataFixture[path.slice(5)];
    if(item)return item;
    throw Error('未知测试请求：'+path);
  };play=async(guid,start)=>{window.lastPlayed={guid,start}}`);
}

test('媒体库在服务端排除单集和季，保留筛选后的总数与翻页', async () => {
  const h = browser();
  try {
    h.w.requests = [];
    h.evaluate(
      `api=async(path,body)=>{window.requests.push({path,body});return {list:[{guid:'tv',type:'TV',title:'电视剧'}],total:49}}`,
    );
    await h.evaluate(`route('library',{container:{guid:'library',title:'剧集库',library:true}})`);
    assert.deepEqual(Array.from(h.w.requests[0].body.tags.type), [
      'Movie',
      'TV',
      'Video',
      'Directory',
    ]);
    assert.equal(h.w.requests[0].body.ancestor_guid, 'library');
    assert.equal(h.w.requests[0].body.exclude_grouped_video, 1);
    assert.match(h.w.document.querySelector('#main').textContent, /1 \/ 3 · 共 49 项/);
    await h.w.document.querySelector('#nextPage').onclick();
    assert.equal(h.w.requests[1].body.page, 2);
    assert.equal(h.w.requests[1].body.exclude_grouped_video, 1);
    const filter = h.w.document.querySelector('#typeFilter');
    filter.value = 'TV';
    await filter.onchange();
    assert.deepEqual(Array.from(h.w.requests[2].body.tags.type), ['TV']);
    assert.equal(h.w.requests[2].body.page, 1);
    assert.equal(h.w.requests[2].body.exclude_grouped_video, 1);
  } finally {
    h.close();
  }
});

test('媒体库与全部影片只展示文件夹集合，集合内视频不占外层卡片和分页总数', async () => {
  const h = browser();
  try {
    h.w.libraryFixture = [
      { guid: 'folder', type: 'Directory', title: '视频集合' },
      ...Array.from({ length: 24 }, (_, i) => ({
        guid: 'video-' + i,
        type: 'Video',
        title: '独立视频 ' + i,
      })),
      ...Array.from({ length: 30 }, (_, i) => ({
        guid: 'grouped-' + i,
        type: 'Video',
        title: '集合内视频 ' + i,
        parent_guid: 'folder',
      })),
    ];
    h.evaluate(`api=async(path,body)=>{
      if(path!=='item/list')throw Error('未知测试请求：'+path);
      const items=window.libraryFixture.filter(item=>
        (!body.exclude_grouped_video||item.parent_guid!=='folder')&&
        (!body.tags?.type||body.tags.type.includes(item.type)));
      const start=(body.page-1)*body.page_size;
      return {list:items.slice(start,start+body.page_size),total:items.length};
    }`);
    for (const container of [
      `{guid:'library',title:'影视库',library:true}`,
      `{title:'全部影片',all:true}`,
    ]) {
      await h.evaluate(`route('library',{container:${container}})`);
      const main = h.w.document.querySelector('#main');
      assert.equal(main.querySelectorAll('.card').length, 24);
      assert.equal(main.querySelectorAll('.card .title')[0].textContent, '视频集合');
      assert.doesNotMatch(main.textContent, /集合内视频/);
      assert.match(main.textContent, /1 \/ 2 · 共 25 项/);
      await main.querySelector('#nextPage').onclick();
      assert.equal(main.querySelectorAll('.card').length, 1);
      assert.match(main.textContent, /独立视频 23/);
      assert.match(main.textContent, /2 \/ 2 · 共 25 项/);
      assert.equal(main.querySelector('#nextPage').disabled, true);
    }
    const filter = h.w.document.querySelector('#typeFilter');
    filter.value = 'Video';
    await filter.onchange();
    assert.equal(h.w.document.querySelectorAll('#main .card').length, 24);
    assert.doesNotMatch(h.w.document.querySelector('#main').textContent, /集合内视频|视频集合/);
    assert.match(h.w.document.querySelector('.pageInfo').textContent, /1 \/ 1 · 共 24 项/);
  } finally {
    h.close();
  }
});

test('打开文件夹及嵌套目录展示直属内容，保留单集并可进入视频详情', async () => {
  const h = browser();
  try {
    h.w.requests = [];
    h.w.directoryFixture = {
      folder: [
        { guid: 'video', type: 'Video', title: '集合内视频' },
        { guid: 'nested', type: 'Directory', title: '子文件夹' },
        { guid: 'episode', type: 'Episode', title: '集合内单集' },
      ],
      nested: [{ guid: 'nested-video', type: 'Video', title: '嵌套视频' }],
    };
    h.evaluate(`api=async(path,body)=>{
      window.requests.push({path,body});
      if(path==='item/list'){
        const items=body.parent_guid
          ?body.exclude_grouped_video?[]:window.directoryFixture[body.parent_guid]
          :[{guid:'folder',type:'Directory',title:'视频集合'}];
        const list=items.filter(item=>!body.tags?.type||body.tags.type.includes(item.type));
        return {list,total:list.length};
      }
      if(path==='item/video')return {guid:'video',type:'Video',title:'集合内视频'};
      if(path==='stream/list/video')return {files:[],video_streams:[]};
      throw Error('未知测试请求：'+path);
    }`);
    await h.evaluate(`route('library',{container:{guid:'library',title:'影视库',library:true}})`);
    await h.w.document.querySelector('#main .card').onclick();
    assert.equal(h.w.requests[1].body.parent_guid, 'folder');
    assert.equal('ancestor_guid' in h.w.requests[1].body, false);
    assert.equal('exclude_grouped_video' in h.w.requests[1].body, false);
    assert.equal('tags' in h.w.requests[1].body, false);
    assert.deepEqual(
      [...h.w.document.querySelectorAll('#main .card .title')].map((el) => el.textContent),
      ['集合内视频', '子文件夹', '集合内单集'],
    );
    await h.w.document.querySelectorAll('#main .card')[1].onclick();
    assert.equal(h.w.requests[2].body.parent_guid, 'nested');
    assert.equal('exclude_grouped_video' in h.w.requests[2].body, false);
    assert.equal(h.w.document.querySelector('#main .card .title').textContent, '嵌套视频');
    h.w.document.querySelector('#browseBack').onclick();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(h.w.document.querySelector('#main h1').textContent, '视频集合');
    await h.w.document.querySelector('#main .card').onclick();
    assert.equal(h.w.requests.at(-2).path, 'item/video');
    assert.equal(h.w.document.querySelector('.detail h1').textContent, '集合内视频');
  } finally {
    h.close();
  }
});

test('历史跨季按电视剧合并，保留最近一集，同名不同剧及电影分别展示', async () => {
  const h = browser();
  try {
    fixtures(h);
    await h.evaluate(`route('history')`);
    const cards = [...h.w.document.querySelectorAll('#main .card')];
    assert.equal(cards.length, 3);
    assert.deepEqual(
      cards.map((b) => b.querySelector('.title').textContent),
      ['同名电视剧', '电影', '同名电视剧'],
    );
    assert.equal(cards[0].querySelector('img').dataset.img, '/series-poster.jpg');
    assert.match(cards[0].querySelector('.meta').textContent, /第 2 季 · 第 3 集 · 新的一集.*2:00/);
    await cards[0].onclick();
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.lastPlayed)), { guid: 'ep-new', start: 120 });
    await cards[1].onclick();
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.lastPlayed)), { guid: 'movie', start: 90 });
  } finally {
    h.close();
  }
});

test('首页继续观看按剧聚合，自动下一集后退出更新同一卡片并恢复焦点', async () => {
  const h = browser();
  try {
    fixtures(h);
    await h.evaluate(`route('home')`);
    const cards = [...h.w.document.querySelectorAll('[data-group="continue"] .card')];
    assert.equal(cards.length, 3);
    await cards[0].onclick();
    h.evaluate(
      `state.play={info:{guid:'ep-next',item:{type:'Episode',season_number:2,episode_number:4,title:'下一集'}},loaded:false};$('#player').hidden=false;$('#shell').hidden=true`,
    );
    h.w.document.querySelector('#video').currentTime = 47;
    await h.evaluate('stop()');
    assert.equal(h.w.document.activeElement, cards[0]);
    assert.match(cards[0].querySelector('.meta').textContent, /第 4 集 · 下一集.*0:47/);
    await cards[0].onclick();
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.lastPlayed)), { guid: 'ep-next', start: 47 });
  } finally {
    h.close();
  }
});

test('历史元数据查询失败仍可续播原集，切换页面不会被迟到结果覆盖', async () => {
  const h = browser();
  try {
    fixtures(h);
    h.w.historyFixture = [
      {
        guid: 'ep',
        type: 'Episode',
        parent_guid: 'missing',
        tv_title: '剧名',
        title: '单集',
        ts: 22,
      },
    ];
    await h.evaluate(`route('history')`);
    const card = h.w.document.querySelector('#main .card');
    assert.equal(card.querySelector('.title').textContent, '剧名');
    await card.onclick();
    assert.equal(h.w.lastPlayed.guid, 'ep');
    h.evaluate(
      `mediaItemCache.clear();api=async(path)=>path==='play/list'?window.historyFixture:new Promise(resolve=>{window.resolveMetadata=resolve})`,
    );
    const pending = h.evaluate(`route('history')`);
    await new Promise((resolve) => setImmediate(resolve));
    await h.evaluate(`route('search')`);
    h.w.resolveMetadata({ guid: 'tv', type: 'TV', title: '迟到的剧名' });
    await pending;
    assert.ok(h.w.document.querySelector('#searchForm'));
    assert.equal(h.w.document.querySelector('#main .card'), null);
  } finally {
    h.close();
  }
});

test('服务器同时返回电视剧与单集时不重复，电视剧记录可解析续播目标', async () => {
  const h = browser();
  try {
    fixtures(h);
    h.w.historyFixture.push({ guid: 'tv', type: 'TV', title: '同名电视剧' });
    const list = await h.evaluate('historyCards(window.historyFixture)');
    assert.equal(list.length, 3);
    h.w.historyFixture = [{ guid: 'tv', type: 'TV', title: '同名电视剧' }];
    h.evaluate(`seriesResume=async()=>({guid:'ep-resume',ts:37})`);
    await h.evaluate(`route('history')`);
    await h.w.document.querySelector('#main .card').onclick();
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.lastPlayed)), { guid: 'ep-resume', start: 37 });
  } finally {
    h.close();
  }
});
