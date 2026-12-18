'use strict';
const { requestMedia } = require('./upstream');
const { pinnedCertificatePolicy } = require('./certificate');
function isRelayHost(host) {
  return /(^|\.)(5ddd\.com|fnos\.net)$/i.test(host);
}
function normalizeNasAddress(value) {
  let input = String(value || '').trim();
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input) && !/^https?:\/\//i.test(input))
    throw Error('仅支持 HTTP / HTTPS NAS 地址');
  if (/^[a-zA-Z0-9][a-zA-Z0-9-]{4,28}[a-zA-Z0-9]$/.test(input))
    input = 'https://' + input + '.fnos.net';
  else if (!/^https?:\/\//i.test(input)) input = 'https://' + input;
  const url = new URL(input);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.href.length > 2048
  )
    throw Error('请输入不含用户名、密码、查询或片段的 HTTP / HTTPS 服务器地址或有效 FN ID');
  if (['5ddd.com', 'fnos.net'].includes(url.hostname.toLowerCase()) && url.pathname !== '/') {
    const id = url.pathname.replace(/^\/|\/$/g, '');
    if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{4,28}[a-zA-Z0-9]$/.test(id))
      throw Error('FN Connect 地址中的 FN ID 无效');
    return 'https://' + id.toLowerCase() + '.fnos.net';
  }
  if (['5ddd.com', 'fnos.net'].includes(url.hostname.toLowerCase()))
    throw Error('请输入包含 FN ID 的 FN Connect 地址');
  if (isRelayHost(url.hostname) && url.protocol !== 'https:') throw Error('FN Connect 需要 HTTPS');
  return url.href.replace(/\/+$/, '');
}
function nasAddress(base, path) {
  if (!path.startsWith('/v/') || path.startsWith('//') || /[\r\n\\]/.test(path))
    throw Error('NAS 请求路径无效');
  const root = new URL(base),
    url = new URL(base.replace(/\/+$/, '') + path);
  if (
    url.origin !== root.origin ||
    !url.pathname.startsWith(root.pathname.replace(/\/$/, '') + '/v/')
  )
    throw Error('NAS 请求超出连接范围');
  return url;
}
class NasConnection {
  constructor(base, transport = requestMedia, fingerprint = '') {
    this.base = normalizeNasAddress(base);
    this.transport = transport;
    this.certificate = fingerprint ? pinnedCertificatePolicy(this.base, fingerprint) : null;
    this.grant = '';
    this.expires = 0;
    this.closed = false;
    this.active = new Set();
    this.certificateError = null;
  }
  url(path) {
    return nasAddress(this.base, path);
  }
  headers(headers = {}) {
    const result = { ...headers };
    const cookies = [];
    if (isRelayHost(new URL(this.base).hostname)) cookies.push('mode=relay');
    if (this.grant && (!this.expires || Date.now() < this.expires)) cookies.push(this.grant);
    if (cookies.length) result.Cookie = cookies.join('; ');
    return result;
  }
  request(path, options, callback) {
    if (this.closed) throw Error('NAS 连接已关闭');
    const request = this.transport(
      this.url(path),
      { ...options, headers: this.headers(options.headers), certificate: this.certificate },
      (response) => {
        response.on('end', () => this.active.delete(request));
        response.on('error', () => this.active.delete(request));
        response.on('close', () => this.active.delete(request));
        callback(response);
      },
    );
    this.active.add(request);
    request.on('error', (error) => {
      this.active.delete(request);
      if (
        /^(CERT|ERR_TLS|DEPTH_|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER)/.test(
          error.code || '',
        )
      )
        this.certificateError = { code: error.code, message: error.message };
    });
    const destroy = request.destroy.bind(request);
    request.destroy = (...args) => {
      this.active.delete(request);
      return destroy(...args);
    };
    return request;
  }
  close() {
    this.closed = true;
    this.grant = '';
    this.expires = 0;
    for (const request of this.active) request.destroy(Error('NAS 连接已关闭'));
    this.active.clear();
    this.certificate?.agent.destroy();
  }
  async verifyAccessCode(raw) {
    const code = String(raw || '').trim();
    if (!code || code.length > 256) throw Error('访问码长度应为 1–256 个字符');
    let current = new URL('/access_code_verify', this.base);
    const initial = current;
    const started = Date.now();
    let grant = '',
      expires = 0;
    for (let redirects = 0; redirects <= 5; redirects++) {
      if (this.closed) throw Error('NAS 连接已关闭');
      const remaining = Math.min(10000, 15000 - (Date.now() - started));
      if (remaining <= 0) throw Error('访问码验证超时');
      const response = await new Promise((resolve, reject) => {
        let request;
        const timer = setTimeout(() => request.destroy(Error('访问码验证超时')), remaining);
        const headers = this.headers();
        if (grant) headers.Cookie = [headers.Cookie, grant].filter(Boolean).join('; ');
        request = this.transport(
          current,
          {
            redirects: 'manual',
            certificate: this.certificate,
            timeout: remaining,
            headers: {
              ...headers,
              'x-access-code': Buffer.from(code, 'utf8').toString('base64'),
              'x-access-source': 'web',
            },
          },
          (incoming) => {
            incoming.resume();
            resolve({ status: incoming.statusCode, headers: incoming.headers });
            clearTimeout(timer);
            this.active.delete(request);
            incoming.destroy();
          },
        );
        this.active.add(request);
        request.on('error', (error) => {
          clearTimeout(timer);
          this.active.delete(request);
          reject(error);
        });
        request.end();
      });
      if ([401, 403, 429].includes(response.status))
        throw Error(
          response.status === 429 ? '访问码验证过于频繁，请稍后重试' : '访问码错误或无权访问',
        );
      for (const rawCookie of response.headers['set-cookie'] || []) {
        const match = /^os-access-code=([^;\r\n]{1,4096})(?:;|$)/i.exec(rawCookie);
        if (!match) continue;
        grant = 'os-access-code=' + match[1];
        const age = /;\s*max-age=(-?\d+)/i.exec(rawCookie),
          date = /;\s*expires=([^;]+)/i.exec(rawCookie);
        expires = age ? Date.now() + Number(age[1]) * 1000 : date ? Date.parse(date[1]) : 0;
        if (!Number.isFinite(expires)) expires = 0;
      }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        if (redirects === 5 || !response.headers.location) throw Error('访问码验证重定向过多');
        const next = new URL(response.headers.location, current);
        if (
          !['http:', 'https:'].includes(next.protocol) ||
          next.username ||
          next.password ||
          next.hostname !== initial.hostname ||
          (current.protocol === 'https:' && next.protocol !== 'https:')
        )
          throw Error('访问码验证跳转到其他主机，请核对最终 NAS 地址后重新连接');
        // A redirect is verified independently. Never carry a grant from a different port/origin.
        if (next.origin !== current.origin) {
          grant = '';
          expires = 0;
        }
        current = next;
        continue;
      }
      if (response.status < 200 || response.status >= 300)
        throw Error('访问码服务返回 HTTP ' + response.status);
      if (!grant || (expires && expires <= Date.now()))
        throw Error('访问码验证未建立有效会话，请检查地址与访问码');
      if (this.closed) throw Error('NAS 连接已关闭');
      const previous = new URL(this.base);
      this.base = current.origin + previous.pathname.replace(/\/$/, '');
      this.grant = grant;
      this.expires = expires;
      return;
    }
  }
}
async function forwardNasRequest(connection, req, res, url) {
  let request = null;
  let rejectPending = null;
  const cancel = () => {
    request?.destroy();
    rejectPending?.(Error('NAS 请求已取消'));
  };
  res.on('close', cancel);
  const timer = setTimeout(() => {
    request?.destroy(Error('NAS 请求超时'));
    if (!res.headersSent) res.writeHead(504);
    res.end();
  }, 30000);
  try {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) throw Error('NAS 请求内容超过 4 MiB 上限');
      chunks.push(chunk);
    }
    if (res.destroyed) return;
    const body = Buffer.concat(chunks);
    if (!['GET', 'POST', 'PUT', 'DELETE', 'HEAD'].includes(req.method))
      throw Error('NAS 请求方法无效');
    const path = url.pathname.slice('/connection'.length);
    if (!/^\/v\/api\/v[12]\/[a-zA-Z0-9_/.%~-]+$/.test(path)) throw Error('NAS API 路径无效');
    const query = new URLSearchParams(url.search);
    query.delete('session');
    const queryText = query.toString();
    const headers = {
      Accept: path.startsWith('/v/api/v1/sys/img') ? 'image/*' : 'application/json',
      'Accept-Encoding': 'identity',
    };
    for (const name of ['authorization', 'authx', 'content-type'])
      if (req.headers[name]) headers[name] = req.headers[name];
    if (body.length) headers['Content-Length'] = body.length;
    await new Promise((resolve, reject) => {
      rejectPending = reject;
      request = connection.request(
        path + (queryText ? '?' + queryText : ''),
        {
          method: req.method,
          body: body.length ? body : undefined,
          redirects: false,
          timeout: 20000,
          headers,
        },
        (incoming) => {
          const type = incoming.headers['content-type'] || '';
          if (!path.startsWith('/v/api/v1/sys/img') && /text\/html/i.test(type)) {
            incoming.destroy();
            const error = Error('连接需要有效访问码或 NAS 登录授权，请重新连接');
            error.code = 'ACCESS_CODE_REQUIRED';
            reject(error);
            return;
          }
          const data = [];
          let length = 0;
          incoming.on('data', (chunk) => {
            length += chunk.length;
            if (length > 16 * 1024 * 1024) {
              request.destroy(Error('NAS 响应超过 16 MiB 上限'));
              return;
            }
            data.push(chunk);
          });
          incoming.on('error', reject);
          incoming.on('end', () => {
            if (res.destroyed) {
              resolve();
              return;
            }
            res.writeHead(incoming.statusCode, {
              'Content-Type': type || 'application/json',
              'Cache-Control': 'no-store',
            });
            res.end(Buffer.concat(data));
            resolve();
          });
        },
      );
      request.on('error', reject);
      request.end();
    });
  } catch (error) {
    if (!res.destroyed && !res.headersSent) {
      res.writeHead(422, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(
        JSON.stringify({ error: error.message, errorCode: error.code || 'NAS_CONNECTION_FAILED' }),
      );
    }
  } finally {
    clearTimeout(timer);
    res.removeListener('close', cancel);
  }
}
module.exports = { isRelayHost, normalizeNasAddress, nasAddress, NasConnection, forwardNasRequest };
