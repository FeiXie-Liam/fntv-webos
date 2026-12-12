import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { at } from '../scripts/lib/project.mjs';
import { ui } from './ui-harness.mjs';

function mockBox(el, left, top, width, height, counter) {
  Object.defineProperty(el, 'offsetWidth', { value: width, configurable: true });
  el.getBoundingClientRect = () => {
    if (counter) counter.reads++;
    return {
      x: left,
      y: top,
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
    };
  };
}

test('CSS 交互层移除实时 backdrop-filter 以避免 webOS GPU 读回掉帧', () => {
  const css = readFileSync(at('apps/tv/style.css'), 'utf8');
  assert.equal(/backdrop-filter\s*:/i.test(css), false, 'style.css 不应包含高开销 backdrop-filter');
});

test('横向货架与顶栏使用 O(1) 兄弟导航且 60 卡片 2D 网格单次读盒小于 10ms', () => {
  const h = ui();
  try {
    h.evaluate(`
      $('#nav').innerHTML = '<button id="n1">首页</button><button id="n2">媒体库</button><button id="n3">搜索</button>';
      $('#main').innerHTML =
        '<div class="shelfRow"><button id="s1">S1</button><button id="s2">S2</button><button id="s3">S3</button></div>' +
        '<div class="grid">' +
        Array.from({ length: 60 }, (_, i) => '<button class="card" id="c' + i + '">片 ' + i + '</button>').join('') +
        '</div>';
    `);
    const doc = h.w.document;
    const gridCounter = { reads: 0 };
    mockBox(doc.querySelector('#n1'), 100, 20, 120, 48);
    mockBox(doc.querySelector('#n2'), 240, 20, 120, 48);
    mockBox(doc.querySelector('#n3'), 380, 20, 120, 48);
    mockBox(doc.querySelector('#s1'), 100, 140, 320, 180);
    mockBox(doc.querySelector('#s2'), 440, 140, 320, 180);
    mockBox(doc.querySelector('#s3'), 780, 140, 320, 180);
    for (let i = 0; i < 60; i++) {
      const col = i % 6,
        row = Math.floor(i / 6);
      mockBox(doc.querySelector('#c' + i), 80 + col * 280, 400 + row * 340, 240, 300, gridCounter);
    }

    doc.querySelector('#s1').focus();
    doc.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode: 39, bubbles: true }));
    assert.equal(doc.activeElement.id, 's2');
    assert.equal(gridCounter.reads, 0, '横向货架快路径不应测量网格卡片布局');

    doc.querySelector('#c0').focus();
    gridCounter.reads = 0;
    doc.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode: 40, bubbles: true }));
    assert.equal(doc.activeElement.id, 'c6');
    assert.ok(
      gridCounter.reads <= 10,
      `60 卡片网格 O(1) 导航不应全量读盒（实际 ${gridCounter.reads} 次）`,
    );
  } finally {
    h.close();
  }
});

test('播放器时间轴与字幕复用 DOM 节点并在隐栏时跳过无关重绘，抽屉 focusin 不阻塞触发图片加载', () => {
  const h = ui();
  try {
    const doc = h.w.document;
    h.evaluate(`
      $('#player').hidden = false;
      $('#hud').classList.remove('hide');
      renderPlayerTime(65, 3600);
    `);
    const playedNode = doc.querySelector('#time .timePlayed');
    const remainNode = doc.querySelector('#time .timeRemain');
    assert.equal(playedNode.textContent, '01:05');

    h.evaluate(`renderPlayerTime(66.2, 3600)`);
    assert.equal(
      doc.querySelector('#time .timePlayed'),
      playedNode,
      'timeupdate 不应重建 #time 内部 span',
    );
    assert.equal(playedNode.textContent, '01:06');
    assert.match(remainNode.textContent, /剩余 58:53/);

    h.evaluate(`
      $('#hud').classList.add('hide');
      renderPlayerTime(120, 3600);
    `);
    assert.equal(playedNode.textContent, '01:06', 'HUD 隐藏且非预览时应跳过时间文本更新');

    h.evaluate(`
      video.currentTime = 120;
      Object.defineProperty(video, 'duration', { value: 3600, configurable: true });
      hud();
    `);
    assert.equal(playedNode.textContent, '02:00', '唤出 HUD 时应立即同步最新时间');

    h.evaluate(`
      subtitleCues = [
        { start: 10, end: 15, text: '第一句' },
        { start: 20, end: 25, text: '第二句' },
      ];
      video.currentTime = 12;
      renderSubtitles();
    `);
    assert.equal(doc.querySelector('#subtitles').textContent, '第一句');
    h.evaluate(`
      video.currentTime = 22;
      renderSubtitles();
    `);
    assert.equal(doc.querySelector('#subtitles').textContent, '第二句');

    h.evaluate(`
      window.__hydrateCalls = 0;
      hydrateImages = () => { window.__hydrateCalls++; };
      speedPanel();
      window.__hydrateCalls = 0;
      const choice = dialog.querySelector('.choice');
      choice.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    `);
    assert.equal(h.w.__hydrateCalls, 0, '抽屉 focusin 不应同步阻塞执行 hydrateImages');
  } finally {
    h.close();
  }
});

test('剧集分组切换保留头部 DOM 不重建，缓存季加载不闪烁加载占位', async () => {
  const h = ui();
  try {
    h.evaluate(`
      api = async (path) => {
        if (path === 'episode/list/s1') {
          return Array.from({ length: 65 }, (_, i) => ({
            guid: 'ep-' + (i + 1),
            episode_number: i + 1,
            title: '第' + (i + 1) + '话',
            poster: '/ep' + (i + 1) + '.jpg',
          }));
        }
        return [];
      };
      $('#main').innerHTML = '<div id="epHost"></div>';
      window.__nav = createEpisodeNavigator($('#epHost'), {
        seasons: [{ guid: 's1', season_number: 1, title: '第一季' }],
        seasonGuid: 's1',
        selectedGuid: 'ep-1',
        onPlay: () => {},
      });
    `);
    await h.evaluate(`window.__nav.ready`);
    const doc = h.w.document;
    const headerBefore = doc.querySelector('#epHost .episodeNavigationHeader');
    assert.ok(headerBefore);
    assert.equal(doc.querySelectorAll('#epHost .episodeCard').length, 30);

    doc.querySelector('#epHost [data-group="1"]').click();
    assert.equal(
      doc.querySelector('#epHost .episodeNavigationHeader'),
      headerBefore,
      '切换分组不应销毁重建头部工具栏 DOM',
    );
    assert.equal(doc.querySelectorAll('#epHost .episodeCard').length, 30);
    assert.equal(doc.querySelector('#epHost .episodeCard').dataset.episodeGuid, 'ep-31');

    let sawLoadingFlash = false;
    const host = doc.querySelector('#epHost');
    const origInnerHtml = Object.getOwnPropertyDescriptor(h.w.Element.prototype, 'innerHTML');
    Object.defineProperty(host, 'innerHTML', {
      configurable: true,
      get() {
        return origInnerHtml.get.call(this);
      },
      set(v) {
        if (String(v).includes('正在加载剧集')) sawLoadingFlash = true;
        origInnerHtml.set.call(this, v);
      },
    });
    await h.evaluate(`createEpisodeNavigator($('#epHost'), {
      seasons: [{ guid: 's1', season_number: 1, title: '第一季' }],
      seasonGuid: 's1',
      selectedGuid: 'ep-1',
      onPlay: () => {},
    }).ready`);
    assert.equal(sawLoadingFlash, false, '命中季缓存时不应闪烁“正在加载剧集”占位');
  } finally {
    h.close();
  }
});

test('影视库聚焦缩放卡片时仍垂直上下导航、滚动时不误跳顶栏，且筛选项间可自由左右上下切换', () => {
  const h = ui();
  try {
    h.evaluate(`
      $('#nav').innerHTML = '<button id="n1">首页</button><button id="n2">媒体库</button>';
      $('#main').innerHTML =
        '<div class="row browseFilters">' +
        '<label>类型 <select id="typeFilter"><option value="">全部</option><option value="Movie">电影</option></select></label>' +
        '<label>排序 <select id="sortField"><option value="create_time">入库时间</option></select></label>' +
        '<select id="sortOrder"><option value="DESC">降序</option></select>' +
        '</div>' +
        '<div class="grid">' +
        Array.from({ length: 18 }, (_, i) => '<button class="card" id="m' + i + '">影片' + i + '</button>').join('') +
        '</div>';
    `);
    const doc = h.w.document;
    mockBox(doc.querySelector('#n1'), 100, 20, 120, 48);
    mockBox(doc.querySelector('#n2'), 240, 20, 120, 48);
    // 模拟已向下滚动，筛选栏在固定顶栏上方（负数坐标）
    mockBox(doc.querySelector('#typeFilter'), 80, -40, 180, 48);
    mockBox(doc.querySelector('#sortField'), 300, -40, 180, 48);
    mockBox(doc.querySelector('#sortOrder'), 520, -40, 140, 48);
    // 模拟 m0 聚焦放大 1.045 倍导致 top 向上偏移 10px（centerY 不变）
    for (let i = 0; i < 18; i++) {
      const col = i % 6,
        row = Math.floor(i / 6),
        top = 40 + row * 340,
        height = i === 0 ? 320 : 300,
        adjustedTop = i === 0 ? top - 10 : top;
      mockBox(doc.querySelector('#m' + i), 80 + col * 280, adjustedTop, 240, height);
    }

    doc.querySelector('#m0').focus();
    doc.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode: 40, bubbles: true }));
    assert.equal(doc.activeElement.id, 'm6', '聚焦放大不应破坏 6 列识别，向下应垂直落到 m6');
    doc.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode: 40, bubbles: true }));
    assert.equal(doc.activeElement.id, 'm12', '继续向下应垂直落到 m12');
    doc.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode: 38, bubbles: true }));
    assert.equal(doc.activeElement.id, 'm6', '向上应垂直回到 m6');
    doc.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode: 38, bubbles: true }));
    assert.equal(doc.activeElement.id, 'm0', '继续向上应垂直回到 m0');

    // 从第一行 m0 继续向上，应先落到 #main 内的筛选栏，而不是跳过筛选栏误跳到固定顶栏 #nav
    doc.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode: 38, bubbles: true }));
    assert.equal(doc.activeElement.id, 'typeFilter', '向上应优先留在 #main 筛选栏而非误跳顶栏');

    // 在 <select> 筛选栏之间左右切换应畅通
    doc.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode: 39, bubbles: true }));
    assert.equal(doc.activeElement.id, 'sortField', '从类型筛选按右键应切到排序字段');
    doc.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode: 39, bubbles: true }));
    assert.equal(doc.activeElement.id, 'sortOrder', '从排序字段按右键应切到升降序');
    doc.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode: 37, bubbles: true }));
    assert.equal(doc.activeElement.id, 'sortField', '按左键应返回排序字段');
    doc.dispatchEvent(new h.w.KeyboardEvent('keydown', { keyCode: 40, bubbles: true }));
    assert.equal(doc.activeElement.id, 'm1', '从筛选栏按下键应回到下方海报网格');
  } finally {
    h.close();
  }
});
