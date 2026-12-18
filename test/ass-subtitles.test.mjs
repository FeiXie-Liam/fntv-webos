import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { at } from '../scripts/lib/project.mjs';
import { ui } from './ui-harness.mjs';
import { assFixture } from './ass-fixture.mjs';

function setup() {
  const h = ui();
  h.w.Worker = class {};
  h.w.clockMessages = [];
  h.w.assOptions = [];
  h.w.trackChanges = [];
  h.w.MessageChannel = class {
    port1 = {
      onmessage: null,
      close() {},
      postMessage: (message) => {
        h.w.clockMessages.push(message);
        if (!h.w.holdAck) queueMicrotask(() => this.port1.onmessage?.({ data: message }));
      },
    };
    port2 = { close() {} };
  };
  h.w.SubtitlesOctopus = class {
    constructor(options) {
      h.w.assOptions.push(options);
      const listeners = new Set();
      this.worker = {
        terminate() {},
        addEventListener(name, callback) {
          listeners.add(callback);
        },
        removeEventListener(name, callback) {
          listeners.delete(callback);
        },
        postMessage(message) {
          if (message.target !== 'get-events') return;
          const ready = () => {
            for (const callback of listeners)
              callback({ data: { target: 'get-events', events: h.w.emptyEvents ? [] : [{}] } });
          };
          if (h.w.holdReady) h.w.finishReady = ready;
          else queueMicrotask(ready);
        },
      };
    }
    getEvents(callback) {
      if (h.w.holdReady) h.w.finishReady = callback;
      else queueMicrotask(() => callback([{}]));
    }
    setTrack(content) {
      h.w.trackChanges.push(content);
    }
    dispose() {
      this.worker = null;
      h.w.disposals = (h.w.disposals || 0) + 1;
    }
  };
  h.evaluate(readFileSync(at('apps/tv/ass-subtitles.js'), 'utf8'));
  h.w.assFixture = assFixture;
  h.w.fetch = async () => ({ ok: true, text: async () => assFixture });
  h.evaluate(`relayConfig={url:'https://relay.example.test',key:'synthetic'};state.play={info:{guid:'item'},
    v:{media_guid:'file',width:3840,height:2160},subtitleGuid:'text',streams:{subtitle_streams:[
    {guid:'ass',is_external:true,format:'ASS'},{guid:'other-ass',is_external:true,format:'ASS'},{guid:'text',is_external:true,format:'SRT'}]}};
    video.currentTime=2;subtitleCues=[{start:1,end:5,text:'原字幕'}];renderSubtitles();$('#player').hidden=false;`);
  return h;
}

test('ASS 使用原始样式/定位/动画文档，独立 Worker 画布不连接或转换视频', async () => {
  const h = setup();
  try {
    assert.equal(await h.evaluate(`loadSubtitle('ass')`), true);
    const options = h.w.assOptions[0];
    assert.equal(options.subContent, assFixture);
    assert.equal(options.video, undefined);
    assert.equal(options.dropAllAnimations, false);
    assert.equal(options.canvas.width, 1920);
    assert.equal(options.canvas.height, 1080);
    assert.ok(options.fallbackFont.endsWith('NotoSansCJKsc-Regular.otf'));
    assert.equal(h.evaluate('subtitleCues.length'), 0);
    assert.equal(h.w.document.querySelector('#subtitles').textContent, '');
    assert.equal(h.w.document.querySelectorAll('.assSubtitles').length, 1);
  } finally {
    h.evaluate('clearAssSubtitles()');
    h.close();
  }
});

test('ASS 按原片媒体时间和字幕偏移同步，Worker 缓慢时合并中间帧而不积压消息', async () => {
  const h = setup();
  try {
    h.w.holdAck = true;
    await h.evaluate(`loadSubtitle('ass')`);
    const first = h.w.clockMessages.length;
    h.evaluate(
      `video={currentTime:200,paused:false};subtitleOffset=3;activeAssSubtitle.render(true);video.currentTime=210;activeAssSubtitle.render(true)`,
    );
    assert.equal(h.w.clockMessages.length, first);
    h.evaluate(
      `activeAssSubtitle.channel.port1.onmessage({data:{sequence:activeAssSubtitle.sequence}});activeAssSubtitle.render(true)`,
    );
    assert.equal(h.w.clockMessages.at(-1).time, 207);
    assert.equal(h.w.clockMessages.length, first + 1);
  } finally {
    h.evaluate('clearAssSubtitles()');
    h.close();
  }
});

test('内嵌 ASS 更新窗口复用已加载字体与 Worker，并保留逗号、图形和原始标签', async () => {
  const h = setup();
  try {
    h.w.embeddedResult = {
      assHeader: assFixture.split('[Events]')[0],
      cues: [
        {
          start: 8.12,
          end: 10.34,
          assPacket: '0,2,Default,演员,1,2,3,,{\\pos(10,20)\\p1}m 0 0 l 20 0 20 20,保留逗号',
        },
      ],
    };
    const content = h.evaluate('embeddedAssDocument(window.embeddedResult)');
    assert.ok(
      content.includes(
        'Dialogue: 2,0:00:08.12,0:00:10.34,Default,演员,1,2,3,,{\\pos(10,20)\\p1}m 0 0 l 20 0 20 20,保留逗号',
      ),
    );
    await h.evaluate(`loadSubtitle('ass')`);
    await h.evaluate(
      `prepareAssSubtitles(embeddedAssDocument(window.embeddedResult),{guid:'ass'},state.play).then(commitAssSubtitles)`,
    );
    assert.equal(h.w.assOptions.length, 1);
    assert.equal(h.w.trackChanges.length, 1);
  } finally {
    h.evaluate('clearAssSubtitles()');
    h.close();
  }
});

test('ASS 初始化失败保留原字幕，取消迟到初始化会释放 Worker 与画布', async () => {
  const h = setup();
  try {
    h.w.holdReady = true;
    const pending = h.evaluate(`loadSubtitle('ass')`);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await h.evaluate(`loadSubtitle('_no_display_')`);
    assert.equal(await pending, false);
    assert.equal(h.w.document.querySelectorAll('.assSubtitles').length, 0);
    assert.ok(h.w.disposals >= 1);
  } finally {
    h.evaluate('clearAssSubtitles()');
    h.close();
  }
});

test('文本兼容模式不启动 ASS 引擎，关闭字幕与清理播放释放排版资源', async () => {
  const h = setup();
  try {
    h.evaluate(`const viewingPrefs={assStyle:'text',fit:'contain'}`);
    assert.equal(await h.evaluate(`loadSubtitle('ass')`), true);
    assert.equal(h.w.assOptions.length, 0);
    h.evaluate(`viewingPrefs.assStyle='original'`);
    await h.evaluate(`loadSubtitle('ass')`);
    await h.evaluate(`loadSubtitle('_no_display_')`);
    assert.equal(h.w.document.querySelectorAll('.assSubtitles').length, 0);
    assert.ok(h.w.disposals >= 1);
  } finally {
    h.close();
  }
});

test('损坏 ASS 被真实就绪屏障拒绝，初始化超时与渲染停滞均释放资源', async () => {
  const h = setup();
  try {
    h.w.emptyEvents = true;
    assert.equal(await h.evaluate(`loadSubtitle('ass')`), false);
    assert.equal(h.evaluate('state.play.subtitleGuid'), 'text');
    assert.equal(h.w.document.querySelector('#subtitles').textContent, '原字幕');
    h.w.emptyEvents = false;
    h.w.holdReady = true;
    const pending = h.evaluate(`loadSubtitle('ass')`);
    await h.clock.tickAsync(12000);
    assert.equal(await pending, false);
    assert.equal(h.w.document.querySelectorAll('.assSubtitles').length, 0);
    h.w.holdReady = false;
    h.w.holdAck = true;
    await h.evaluate(`loadSubtitle('ass')`);
    await h.clock.tickAsync(3000);
    assert.equal(h.w.document.querySelectorAll('.assSubtitles').length, 0);
    assert.match(h.w.document.querySelector('#toast').textContent, /文本兼容模式/);
  } finally {
    h.evaluate('clearAssSubtitles()');
    h.close();
  }
});

test('超大文本字幕在下载与解析前拒绝，保留上一字幕', async () => {
  const h = setup();
  try {
    let reads = 0;
    h.w.fetch = async () => ({
      ok: true,
      headers: { get: () => String(8 * 1024 * 1024 + 1) },
      text: async () => {
        reads++;
        return assFixture;
      },
    });
    assert.equal(await h.evaluate(`loadSubtitle('ass')`), false);
    assert.equal(reads, 0);
    assert.equal(h.w.document.querySelector('#subtitles').textContent, '原字幕');
  } finally {
    h.close();
  }
});
