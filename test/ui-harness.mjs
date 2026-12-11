import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import { JSDOM } from 'jsdom';
import FakeTimers from '@sinonjs/fake-timers';
import { at } from '../scripts/lib/project.mjs';

export function ui() {
  const dom = new JSDOM(readFileSync(at('apps/tv/index.html'), 'utf8'), {
    url: 'https://example.test',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const w = dom.window;
  w.HTMLElement.prototype.scrollIntoView = function () {};
  w.HTMLMediaElement.prototype.load = function () {};
  w.HTMLMediaElement.prototype.pause = function () {};
  w.HTMLMediaElement.prototype.play = async function () {};
  w.fetch = async () => {
    throw Error('测试不得访问网络');
  };
  w.webOS = {
    deviceInfo() {},
    service: {
      request() {
        return { cancel() {} };
      },
    },
  };
  const context = dom.getInternalVMContext();
  const evaluate = (source) => new Script(source).runInContext(context);
  for (const path of [
    'third_party/crypto-js/crypto-js.js',
    'apps/tv/app.js',
    'apps/tv/player.js',
    'apps/tv/episodes.js',
    'apps/tv/speed.js',
    'apps/tv/subtitles.js',
  ])
    evaluate(readFileSync(at(path), 'utf8'));
  const clock = FakeTimers.withGlobal(w).install({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
  });
  return {
    dom,
    w,
    evaluate,
    clock,
    close() {
      clock.uninstall();
      dom.window.close();
    },
  };
}
