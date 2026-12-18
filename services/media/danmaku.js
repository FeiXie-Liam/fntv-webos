'use strict';
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { requestMedia } = require('./upstream');
const DEFAULT_DANMAKU_URL = 'https://danmaku-api.152468.xyz';
const MAX_COMMENTS = 50000;
// webOS JS service runtimes need not expose the browser AbortController global.
function createCancellation() {
  const events = new EventEmitter();
  const signal = {
    aborted: false,
    addEventListener: (name, listener) => events.on(name, listener),
    removeEventListener: (name, listener) => events.removeListener(name, listener),
  };
  return {
    signal,
    abort() {
      if (signal.aborted) return;
      signal.aborted = true;
      events.emit('abort');
      events.removeAllListeners();
    },
  };
}
function providerConfig(input) {
  const url = new URL(input.base || DEFAULT_DANMAKU_URL);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.href.length > 1000
  )
    throw Error('弹幕服务地址应为 HTTP / HTTPS 地址，可包含路径前缀');
  const appId = String(input.appId || '').trim(),
    secret = String(input.secret || '');
  if (appId.length > 120 || secret.length > 512 || /[\r\n]/.test(appId))
    throw Error('弹幕服务凭据格式无效');
  if (!!appId !== !!secret) throw Error('官方服务需要同时填写 AppId 和 AppSecret');
  if (url.hostname === 'api.dandanplay.net' && (!appId || !secret || url.protocol !== 'https:'))
    throw Error('弹弹play 官方服务需要 HTTPS、AppId 和 AppSecret');
  return { base: url.href.replace(/\/+$/, ''), appId, secret };
}
function danmakuHeaders(config, url, now = Date.now()) {
  const headers = { Accept: 'application/json', 'Accept-Encoding': 'identity' };
  if (config.appId && config.secret) {
    const timestamp = String(Math.floor(now / 1000));
    headers['X-AppId'] = config.appId;
    headers['X-Timestamp'] = timestamp;
    headers['X-Signature'] = crypto
      .createHash('sha256')
      .update(config.appId + timestamp + url.pathname + config.secret)
      .digest('base64');
  }
  return headers;
}
function identifier(value) {
  const id = String(value ?? '');
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw Error('弹幕作品或分集 ID 无效');
  return id;
}
function text(value, limit = 180) {
  return String(value ?? '')
    .replace(/\p{Cc}/gu, ' ')
    .trim()
    .slice(0, limit);
}
function normalizeComments(value) {
  if (!Array.isArray(value)) throw Error('弹幕服务没有返回 comments 列表');
  const comments = [],
    seen = new Set();
  for (const raw of value) {
    if (comments.length >= MAX_COMMENTS) break;
    if (typeof raw?.p !== 'string' || typeof raw?.m !== 'string') continue;
    const p = raw.p.split(','),
      time = Number(p[0]),
      mode = Number(p[1]),
      color = Number(p[2]);
    const message = text(raw.m);
    if (
      !Number.isFinite(time) ||
      time < 0 ||
      time > 7 * 86400 ||
      ![1, 4, 5].includes(mode) ||
      !message
    )
      continue;
    const key = Math.round(time * 10) + '|' + mode + '|' + message;
    if (seen.has(key)) continue;
    seen.add(key);
    comments.push({
      time,
      mode,
      color:
        Number.isInteger(color) && color >= 0 && color <= 0xffffff
          ? '#' + color.toString(16).padStart(6, '0')
          : '#ffffff',
      text: message,
    });
  }
  return comments.sort((a, b) => a.time - b.time);
}
function normalizeResult(action, result) {
  if (result?.success === false || Number(result?.errorCode || 0) !== 0)
    throw Error('弹幕服务拒绝请求，请检查服务配置、凭据或稍后重试');
  if (action === 'comments') return { comments: normalizeComments(result?.comments) };
  const list = action === 'search' ? result?.animes : result?.bangumi?.episodes;
  if (!Array.isArray(list)) throw Error('弹幕服务返回了无法识别的作品或分集列表');
  if (action === 'search')
    return {
      animes: list.slice(0, 100).flatMap((entry) => {
        try {
          return [
            {
              id: identifier(entry.animeId),
              title: text(entry.animeTitle),
              type: text(entry.typeDescription, 40),
              count: Math.max(0, Number(entry.episodeCount) || 0),
            },
          ];
        } catch (e) {
          return [];
        }
      }),
    };
  return {
    title: text(result.bangumi.animeTitle),
    episodes: list.slice(0, 2000).flatMap((entry) => {
      try {
        return [
          {
            id: identifier(entry.episodeId),
            title: text(entry.episodeTitle),
            number: text(entry.episodeNumber, 30),
          },
        ];
      } catch (e) {
        return [];
      }
    }),
  };
}
class DanmakuClient {
  constructor(transport = requestMedia) {
    this.transport = transport;
    this.config = null;
    this.active = new Set();
    this.cache = new Map();
  }
  clear() {
    this.config = null;
    for (const controller of this.active) controller.abort();
    this.active.clear();
    this.cache.clear();
  }
  configure(input) {
    const next = providerConfig(input);
    this.clear();
    this.config = next;
    return { configured: true };
  }
  async read(action, params, signal) {
    const config = this.config;
    if (!config) throw Error('请先配置弹幕服务');
    let path;
    if (action === 'search') {
      const keyword = text(params.keyword, 120);
      if (!keyword) throw Error('请输入作品名称');
      path = '/api/v2/search/anime?keyword=' + encodeURIComponent(keyword);
    } else if (action === 'episodes') path = '/api/v2/bangumi/' + identifier(params.id);
    else if (action === 'comments')
      path = '/api/v2/comment/' + identifier(params.id) + '?withRelated=true&chConvert=0';
    else throw Error('不支持的弹幕操作');
    if (signal?.aborted) throw Error('弹幕请求已取消');
    const cached = this.cache.get(path);
    if (cached && Date.now() - cached.at < 600000) return cached.value;
    if (this.active.size >= 4) throw Error('弹幕服务正忙，请稍后重试');
    const controller = createCancellation(),
      abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    this.active.add(controller);
    const timer = setTimeout(abort, 15000);
    const url = new URL(config.base + path);
    try {
      const value = await new Promise((resolve, reject) => {
        let chunks = [],
          size = 0;
        const request = this.transport(
          url,
          { headers: danmakuHeaders(config, url), timeout: 12000, redirects: false },
          (response) => {
            if (
              response.statusCode !== 200 ||
              Number(response.headers['content-length']) > 16 * 1024 * 1024 ||
              (response.headers['content-encoding'] &&
                response.headers['content-encoding'] !== 'identity')
            ) {
              request.destroy(
                Error('弹幕服务请求失败（' + response.statusCode + '），或响应超过限制'),
              );
              return;
            }
            response.on('data', (chunk) => {
              size += chunk.length;
              if (size > 16 * 1024 * 1024) {
                request.destroy(Error('弹幕响应超过 16 MiB 限制'));
                return;
              }
              chunks.push(chunk);
            });
            response.on('error', reject);
            response.on('end', () => {
              try {
                resolve(
                  normalizeResult(action, JSON.parse(Buffer.concat(chunks).toString('utf8'))),
                );
              } catch (error) {
                reject(error instanceof SyntaxError ? Error('弹幕服务没有返回有效 JSON') : error);
              }
              chunks = [];
            });
          },
        );
        const cancel = () => request.destroy(Error('弹幕请求已取消'));
        controller.signal.addEventListener('abort', cancel, { once: true });
        request.on('error', reject);
        request.end();
      });
      if (controller.signal.aborted || this.config !== config) throw Error('弹幕请求已取消');
      this.cache.set(path, { at: Date.now(), value });
      while (this.cache.size > 4) this.cache.delete(this.cache.keys().next().value);
      return value;
    } finally {
      clearTimeout(timer);
      this.active.delete(controller);
      signal?.removeEventListener('abort', abort);
    }
  }
}
module.exports = {
  DEFAULT_DANMAKU_URL,
  DanmakuClient,
  providerConfig,
  danmakuHeaders,
  normalizeComments,
  normalizeResult,
  createCancellation,
};
