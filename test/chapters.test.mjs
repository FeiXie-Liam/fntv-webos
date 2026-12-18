import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { at } from '../scripts/lib/project.mjs';
import { ebml } from './pgs-fixtures.mjs';
import {
  atom,
  box,
  chapterSection,
  mkvChapters,
  mp4Chapters,
  fileRead,
} from './chapter-fixtures.mjs';
import { ui } from './ui-harness.mjs';
const require = createRequire(import.meta.url);
const {
  readChapters,
  matroskaChapters,
  normalizeChapters,
} = require('../services/media/chapters.js');

test('MKV 与 MP4 chpl 章节使用原片秒数、中文标题与推导结束时间', async () => {
  for (const bytes of [mkvChapters(), mp4Chapters(0), mp4Chapters(1)]) {
    const result = await readChapters(fileRead(bytes));
    assert.deepEqual(
      result.chapters.map((entry) => [entry.start, entry.end, entry.title]),
      [
        [0, 90, 'OP'],
        [90, 1100, '正片'],
        [1100, null, 'ED'],
      ],
    );
  }
});

test('MKV 默认可见 edition、隐藏禁用与嵌套章节不改变父子时间', () => {
  const section = ebml(
    '1043a770',
    Buffer.concat([
      ebml('45b9', Buffer.concat([ebml('45bd', Buffer.from([1])), atom(0, 8, 'hidden edition')])),
      ebml('45b9', atom(0, 20, 'fallback')),
      ebml(
        '45b9',
        Buffer.concat([
          ebml('45db', Buffer.from([1])),
          atom(0, 100, '第一幕', [atom(0, 10, 'OP'), atom(10, 100, '正文')]),
          atom(100, 200, '隐藏', [ebml('98', Buffer.from([1]))]),
          atom(200, 300, '禁用', [ebml('4598', Buffer.from([0]))]),
          atom(300, null, '第二幕'),
        ]),
      ),
    ]),
  );
  const list = normalizeChapters(matroskaChapters(section));
  assert.deepEqual(
    list.map((entry) => [entry.title, entry.depth, entry.leaf]),
    [
      ['第一幕', 0, false],
      ['OP', 1, true],
      ['正文', 1, true],
      ['第二幕', 0, true],
    ],
  );
  assert.equal(list[0].end, 100);
});

test('章节大小、数量与嵌套超限有界失败，父章节隐式终点约束子章节', async () => {
  const oversized = Buffer.concat([
    box('ftyp', Buffer.from('isom\0\0\0\0isom')),
    box('moov', box('udta', box('chpl', Buffer.alloc(2 * 1024 * 1024)))),
  ]);
  const ranges = [];
  await assert.rejects(readChapters(fileRead(oversized, ranges)), /超过/);
  assert.ok(ranges.reduce((sum, [start, end]) => sum + end - start + 1, 0) < 100);
  const largeTables = Buffer.concat([
    box('ftyp', Buffer.from('isom\0\0\0\0isom')),
    box(
      'moov',
      Buffer.concat([
        box('trak', Buffer.alloc(3 * 1024 * 1024)),
        box('udta', box('chpl', Buffer.from([0, 0, 0, 0, 0]))),
      ]),
    ),
  ]);
  const tableRanges = [];
  assert.deepEqual((await readChapters(fileRead(largeTables, tableRanges))).chapters, []);
  assert.ok(
    tableRanges.reduce((sum, [start, end]) => sum + end - start + 1, 0) < 200,
    '跳过大型 MP4 样本表',
  );
  let reads = 0;
  const changing = mkvChapters();
  await assert.rejects(
    readChapters(async (start, end) => ({
      bytes: changing.subarray(start, end + 1),
      total: changing.length + reads++,
    })),
    /文件长度已变化/,
  );
  assert.throws(
    () =>
      matroskaChapters(
        chapterSection(Array.from({ length: 513 }, (_, index) => atom(index, index + 1, 'Part'))),
      ),
    /512/,
  );
  let nested = atom(0, 10, 'OP');
  for (let i = 0; i < 10; i++) nested = atom(0, 100, 'Parent', [nested]);
  assert.throws(() => matroskaChapters(chapterSection([nested])), /嵌套/);
  const list = normalizeChapters(
    matroskaChapters(
      chapterSection([atom(0, null, 'Parent', [atom(0, null, 'Child')]), atom(100, 200, 'Next')]),
    ),
  );
  assert.equal(list[1].end, 100);
});

test('有序或关联文件章节、倒置和截断数据明确拒绝，不用错误位置跳转', async () => {
  for (const section of [
    chapterSection([atom(0, 10, 'OP')], [ebml('45dd', Buffer.from([1]))]),
    chapterSection([atom(0, 10, 'OP', [ebml('6e67', Buffer.alloc(16))])]),
    chapterSection([atom(12, 5, 'OP')]),
    chapterSection([atom(12, 20, 'one'), atom(2, 10, 'two')]),
  ])
    await assert.rejects(readChapters(fileRead(mkvChapters(section))));
  const valid = mkvChapters();
  await assert.rejects(readChapters(fileRead(valid.subarray(0, valid.length - 30))));
  const malformed = mp4Chapters();
  malformed.writeUInt32BE(0xffffffff, 0);
  await assert.rejects(readChapters(fileRead(malformed)), /范围/);
});

test('Matroska SeekHead 跳过大型视频负载直接读取尾部章节，MP4 跳过 mdat', async () => {
  const prefix = ebml('1a45dfa3', ebml('4282', Buffer.from('matroska'))),
    chapter = chapterSection([atom(0, 90, 'OP')]),
    position = 1024 * 1024 * 1024;
  const seekPosition = Buffer.alloc(8);
  seekPosition.writeBigUInt64BE(BigInt(position));
  const seek = ebml(
    '114d9b74',
    ebml(
      '4dbb',
      Buffer.concat([ebml('53ab', Buffer.from('1043a770', 'hex')), ebml('53ac', seekPosition)]),
    ),
  );
  const segment = Buffer.from('185380670100000040001000', 'hex');
  const base = prefix.length + segment.length,
    total = base + 0x40001000;
  const fragments = [
      [0, Buffer.concat([prefix, segment, seek, Buffer.alloc(64)])],
      [base + position, Buffer.concat([chapter, Buffer.alloc(32)])],
    ],
    ranges = [];
  const result = await readChapters(async (start, end) => {
    ranges.push([start, end]);
    const fragment = fragments.find(
      ([offset, bytes]) => start >= offset && end < offset + bytes.length,
    );
    assert.ok(fragment, '不可读取大型视频负载');
    return { bytes: fragment[1].subarray(start - fragment[0], end - fragment[0] + 1), total };
  });
  assert.equal(result.chapters[0].end, 90);
  assert.ok(ranges.reduce((sum, [start, end]) => sum + end - start + 1, 0) < 1024);
  const mp4 = mp4Chapters(),
    reads = [];
  await readChapters(fileRead(mp4, reads));
  assert.ok(!reads.some(([start, end]) => start > 40 && start < 90 && end > 40));
});

function chapterClient() {
  const h = ui();
  h.evaluate('focusFirst=()=>{}');
  for (const path of ['media-library.js', 'browser.js', 'viewing.js', 'chapters.js'])
    h.evaluate(readFileSync(at('apps/tv/' + path), 'utf8'));
  h.evaluate(
    `state.base='https://nas.example.test';state.play={v:{media_guid:'file',duration:1200},info:{guid:'movie',type:'Episode'},streams:{audio_streams:[]}};prepareViewing(state.play);state.play.loaded=true;video=window.testVideo={currentTime:5,duration:1200,paused:false,seeking:false,play:async()=>{}};configureRelay=async()=>{};relayConfig={url:'http://local.example.test',key:'synthetic'};`,
  );
  return h;
}
const chapterResponse = () => ({
  ok: true,
  json: async () => ({
    format: 'Matroska',
    chapters: [
      { start: 0, end: 90, title: 'OP', depth: 0, leaf: true },
      { start: 90, end: 1100, title: '正片', depth: 0, leaf: true },
      { start: 1100, end: null, title: 'ED', depth: 0, leaf: true },
    ],
  }),
});

test('章节按需读取、同片复用、菜单可跳转并保留暂停，标题转义', async () => {
  const h = chapterClient();
  let calls = 0;
  h.w.fetch = async () => {
    calls++;
    return chapterResponse();
  };
  try {
    h.evaluate('tickChapters()');
    assert.equal(calls, 0, '默认关闭不产生起播请求');
    await h.evaluate('loadChapters(state.play)');
    await h.evaluate('loadChapters(state.play)');
    assert.equal(calls, 1);
    h.evaluate(
      `state.play.chapters[1].title='<img src=x onerror=alert(1)>';video.paused=true;chapterPanel()`,
    );
    await h.clock.tickAsync(0);
    assert.equal(h.w.document.querySelector('.chapterChoice img'), null);
    assert.equal(h.w.document.querySelectorAll('[data-chapter]').length, 3);
    await h.w.document.querySelector('[data-chapter="1"]').onclick();
    assert.equal(h.w.testVideo.currentTime, 90);
    assert.equal(h.w.testVideo.paused, true);
    assert.equal(h.evaluate('dialog.hidden'), true);
  } finally {
    h.close();
  }
});

test('只自动跳过明确短片头一次，手动回看不再跳过，长章节与模糊名称不猜测', async () => {
  const h = chapterClient();
  h.w.fetch = async () => chapterResponse();
  try {
    await h.evaluate('loadChapters(state.play)');
    h.evaluate('state.play.skip.chapters=true;tickChapters()');
    await h.clock.tickAsync(0);
    assert.equal(h.w.testVideo.currentTime, 90);
    h.w.testVideo.currentTime = 5;
    h.evaluate('tickChapters()');
    assert.equal(h.w.testVideo.currentTime, 5);
    assert.equal(
      h.evaluate(`chapterKind({title:'Opening battle',start:0,end:90,leaf:true},1200)`),
      '',
    );
    assert.equal(h.evaluate(`chapterKind({title:'OP',start:0,end:600,leaf:true},1200)`), '');
    assert.equal(h.evaluate(`chapterKind({title:'OP',start:0,end:90,leaf:false},1200)`), '');
  } finally {
    h.close();
  }
});

test('片尾先确认下一集；末集、暂停或查询期间手动回退不能标记完成', async () => {
  const h = chapterClient();
  h.w.fetch = async () => chapterResponse();
  let resolve;
  h.w.successor = () =>
    new Promise((done) => {
      resolve = done;
    });
  try {
    await h.evaluate('loadChapters(state.play)');
    h.evaluate(
      'state.play.skip.chapters=true;autoNext=true;adjacentEpisode=window.successor;video.currentTime=1110;tickChapters()',
    );
    resolve(null);
    await h.clock.tickAsync(0);
    assert.equal(h.evaluate('!!state.play.completed'), false);
    h.evaluate('state.play.chapterHandled.clear();tickChapters()');
    h.w.testVideo.currentTime = 100;
    resolve({ guid: 'next' });
    await h.clock.tickAsync(0);
    assert.equal(h.evaluate('!!state.play.completed'), false);
    h.evaluate(
      'video.paused=true;video.currentTime=1110;state.play.chapterHandled.clear();tickChapters()',
    );
    assert.equal(h.evaluate('state.play.chapterHandled.size'), 0);
  } finally {
    h.close();
  }
});

test('章节片尾成功切换下一集一次，手工时长优先且保存设置保留章节开关', async () => {
  const h = chapterClient();
  let nextCalls = 0;
  h.w.fetch = async () => chapterResponse();
  h.w.nextChapterEpisode = async () => {
    nextCalls++;
  };
  try {
    await h.evaluate('loadChapters(state.play)');
    h.evaluate(`state.play.skip={chapters:true,intro:60,enabled:true};tickChapters()`);
    assert.equal(h.w.testVideo.currentTime, 5, '不覆盖显式片头时长');
    h.evaluate('skipPanel()');
    h.w.document.querySelector('#skipForm').onsubmit({ preventDefault() {} });
    assert.equal(h.evaluate('state.play.skip.chapters'), true);
    h.evaluate(
      `state.play.skip.enabled=false;autoNext=true;video.currentTime=1110;adjacentEpisode=async()=>({guid:'next'});changeEpisode=window.nextChapterEpisode;tickChapters();tickChapters()`,
    );
    await h.clock.tickAsync(0);
    assert.equal(nextCalls, 1);
    assert.equal(h.evaluate('state.play.completed'), true);
    h.evaluate('tickChapters()');
    await h.clock.tickAsync(0);
    assert.equal(nextCalls, 1);
  } finally {
    h.close();
  }
});

test('关闭章节菜单和换片取消请求，迟到章节不能覆盖当前影片', async () => {
  const h = chapterClient();
  let complete, signal;
  h.w.fetch = (url, options) => {
    signal = options.signal;
    return new Promise((done) => {
      complete = done;
    });
  };
  try {
    h.evaluate('chapterPanel()');
    await h.clock.tickAsync(0);
    h.evaluate('closePanel()');
    assert.equal(signal.aborted, true);
    h.evaluate(
      `state.play={v:{media_guid:'other',duration:1200},info:{guid:'other'},streams:{audio_streams:[]}};prepareViewing(state.play)`,
    );
    complete(chapterResponse());
    await h.clock.tickAsync(0);
    assert.equal(h.evaluate('state.play.chapters'), null);
    assert.equal(h.evaluate('dialog.hidden'), true);
  } finally {
    h.close();
  }
});
