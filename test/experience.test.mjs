import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ui } from './ui-harness.mjs';

test('203 集按 30 集分组，进入时定位历史集，跳集和缩略图可用', async () => {
  const h = ui();
  try {
    h.w.episodesFixture = Array.from({ length: 203 }, (_, i) => ({
      guid: `ep-${i + 1}`,
      episode_number: i + 1,
      title: `合成剧集 ${i + 1}`,
      poster: `/synthetic/${i + 1}.jpg`,
    }));
    await h.evaluate(
      `api=async()=>window.episodesFixture; const host=document.createElement('div');document.body.appendChild(host);const navigatorForTest=createEpisodeNavigator(host,{seasons:[{guid:'season',title:'第一季'}],seasonGuid:'season',selectedGuid:'ep-137',focus:true,onPlay(){}});navigatorForTest.ready`,
    );
    assert.equal(h.w.document.querySelectorAll('[data-group]').length, 7);
    assert.equal(h.w.document.querySelectorAll('[data-episode-guid]').length, 30);
    assert.equal(h.w.document.activeElement.dataset.episodeGuid, 'ep-137');
    assert.equal(h.w.document.querySelectorAll('.episodeThumb img').length, 30);
    const jump = h.w.document.querySelector('[data-jump]');
    jump.value = '203';
    h.w.document
      .querySelector('[data-jump-form]')
      .dispatchEvent(new h.w.Event('submit', { bubbles: true, cancelable: true }));
    assert.equal(h.w.document.activeElement.dataset.episodeGuid, 'ep-203');
    assert.equal(h.w.document.querySelectorAll('[data-episode-guid]').length, 23);
    await h.w.document.querySelector('[data-locate]').onclick();
    assert.equal(h.w.document.activeElement.dataset.episodeGuid, 'ep-137');
  } finally {
    h.close();
  }
});

test('菜单聚焦当前选项，五秒关闭后返回开启按钮', async () => {
  const h = ui();
  try {
    h.evaluate(
      `$('#player').hidden=false;$('#speed').focus();playbackRate=1.5;state.play={v:{color_range_type:'SDR'}};speedPanel()`,
    );
    assert.equal(h.w.document.activeElement.dataset.speed, '1.5');
    await h.clock.tickAsync(4999);
    assert.equal(h.w.document.querySelector('#playerDialog').hidden, false);
    await h.clock.tickAsync(1);
    assert.equal(h.w.document.querySelector('#playerDialog').hidden, true);
    assert.equal(h.w.document.activeElement.id, 'speed');
  } finally {
    h.close();
  }
});

test('未刮削文件夹的普通视频可按文件夹内容选集并切换上下集', async () => {
  const h = ui();
  try {
    h.evaluate(`
      api=async(path, body)=>{
        if(path==='item/list') return {list:[
          {guid:'file-1',type:'Video',title:'第一段'},
          {guid:'file-2',type:'Video',title:'第二段'},
          {guid:'dir-ignored',type:'Directory',title:'子目录'}
        ],total:3};
        throw Error('unexpected '+path+' '+JSON.stringify(body));
      };
      state.play={info:{guid:'file-1',parent_guid:'folder-1',type:'Video',item:{parent_guid:'folder-1'}},streams:{},v:{}};
    `);
    const list = await h.evaluate('episodeList()');
    assert.deepEqual(
      [...list].map((x) => x.guid),
      ['file-1', 'file-2'],
    );
    const next = await h.evaluate('adjacentEpisode(1)');
    assert.equal(next.guid, 'file-2');
    const seasons = await h.evaluate('playerSeasons(state.play)');
    assert.equal(seasons[0].title, '文件夹内容');
  } finally {
    h.close();
  }
});

test('播放面板的下拉框上下键只移动焦点，确认键才打开原生选项', async () => {
  const h = ui();
  try {
    h.evaluate(`
      $('#player').hidden=false;
      speedPanel();
      const select=document.createElement('select');
      select.innerHTML='<option>一</option><option>二</option>';
      dialog.querySelector('.panelBody').appendChild(select);
      select.focus();
    `);
    const select = h.w.document.querySelector('#playerDialog select');
    h.w.dispatchEvent(
      new h.w.KeyboardEvent('keydown', { keyCode: 40, bubbles: true, cancelable: true }),
    );
    assert.notEqual(h.w.document.activeElement, select);
  } finally {
    h.close();
  }
});

test('隐藏控件时左右键调整播放进度，HDR 倍速选项开放', () => {
  const h = ui();
  try {
    const video = h.w.document.querySelector('#video');
    Object.defineProperty(video, 'duration', { value: 600 });
    video.currentTime = 100;
    h.evaluate(`$('#player').hidden=false;hideControls()`);
    h.w.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode: 39, bubbles: true }));
    assert.equal(video.currentTime, 100);
    assert.equal(h.evaluate('state.seekPreview.target'), 115);
    h.w.dispatchEvent(new h.w.KeyboardEvent('keyup', { keyCode: 39, bubbles: true }));
    assert.equal(video.currentTime, 115);
    h.evaluate(`state.play={v:{color_range_type:'HDR10'}};playbackRate=1;speedPanel()`);
    assert.equal(h.w.document.querySelector('[data-speed="1.5"]').disabled, false);
    assert.equal(h.w.document.querySelector('[data-speed="1"]').disabled, false);
  } finally {
    h.close();
  }
});

test('SRT 和 ASS 保留时间轴，清除样式标记', () => {
  const h = ui();
  try {
    h.w.subtitleFixture = '1\n00:00:01,200 --> 00:00:03,000\n<b>中文测试</b>\n';
    const srt = h.evaluate('parseSubtitles(window.subtitleFixture)');
    assert.equal(srt[0].start, 1.2);
    assert.equal(srt[0].text.trim(), '中文测试');
    h.w.subtitleFixture =
      '[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:02.00,0:00:04.00,Default,,0,0,0,,{\\b1}第一行\\N第二行';
    const ass = h.evaluate('parseSubtitles(window.subtitleFixture)');
    assert.equal(ass[0].start, 2);
    assert.equal(ass[0].text, '第一行\n第二行');
    h.evaluate('cancelSubtitleReads()');
    assert.equal(h.w.document.querySelector('#subtitles').textContent, '');
  } finally {
    h.close();
  }
});
