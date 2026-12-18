import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { at } from './lib/project.mjs';
const { DanmakuClient, DEFAULT_DANMAKU_URL } = createRequire(import.meta.url)(
  '../services/media/danmaku.js',
);
// This CLI check sends only a fixed, public title. It never reads NAS/device credentials.
for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'])
  assert.equal(process.env[name], 'http://127.0.0.1:7890', `${name} 必须使用指定本地代理`);
assert.equal(process.env.NO_PROXY || '', '', '不可绕过代理');
const client = new DanmakuClient();
try {
  client.configure({ base: DEFAULT_DANMAKU_URL });
  const search = await client.read('search', { keyword: '夏目友人帐' });
  const anime = search.animes.find((entry) => entry.title === '夏目友人帐');
  assert.ok(anime, '真实接口应返回精确作品');
  const bangumi = await client.read('episodes', { id: anime.id });
  const episode = bangumi.episodes.find((entry) => entry.number === '1');
  assert.ok(episode, '真实接口应返回明确的第 1 集');
  const result = await client.read('comments', { id: episode.id });
  assert.ok(result.comments.length > 0);
  assert.ok(
    result.comments.every((entry, i) => i === 0 || entry.time >= result.comments[i - 1].time),
  );
  const summary = {
    checkedAt: new Date().toISOString(),
    provider: DEFAULT_DANMAKU_URL,
    searchResults: search.animes.length,
    animeId: anime.id,
    episodes: bangumi.episodes.length,
    episodeId: episode.id,
    comments: result.comments.length,
    sorted: true,
  };
  await mkdir(at('work/danmaku-verification'), { recursive: true });
  await writeFile(
    at('work/danmaku-verification/live-summary.json'),
    JSON.stringify(summary, null, 2) + '\n',
  );
  console.log(JSON.stringify(summary, null, 2));
} finally {
  client.clear();
}
