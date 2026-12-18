'use strict';
const nasSessionCache = new Map(),
  nasFetchControllers = new Set();
let nasLoginCandidate = null;
function needsNasSession(base) {
  try {
    const url = new URL(base);
    return (
      /(^|\.)(5ddd\.com|fnos\.net)$/i.test(url.hostname) ||
      url.pathname.replace(/\/+$/, '') !== '' ||
      (typeof certificateTrustFor === 'function' && !!certificateTrustFor(base)) ||
      localStorage.getItem('fntv.gateway.' + base) === '1'
    );
  } catch (error) {
    return true;
  }
}
function nasUrl(base, logicalPath) {
  const url = new URL(base.replace(/\/+$/, '') + logicalPath);
  if (url.origin !== new URL(base).origin) throw Error('服务器请求地址无效');
  return url;
}
async function getNasSession(base, accessCode, fresh = false) {
  if (!fresh && nasSessionCache.has(base)) return nasSessionCache.get(base);
  const previous = fresh ? await nasSessionCache.get(state.base)?.catch(() => null) : null;
  const promise = serviceCall(
    'prepareConnection',
    {
      base,
      ...(accessCode ? { accessCode } : {}),
      ...(previous ? { preserve: previous.session } : {}),
      ...(typeof certificateTrustFor === 'function' && certificateTrustFor(base)
        ? { fingerprint: certificateTrustFor(base).fingerprint }
        : {}),
    },
    true,
  );
  if (!fresh) nasSessionCache.set(base, promise);
  try {
    const session = await promise;
    if (!session.session || !session.base) throw Error('本地连接服务返回了无效会话');
    return session;
  } catch (error) {
    if (nasSessionCache.get(base) === promise) nasSessionCache.delete(base);
    throw error;
  }
}
async function fetchNas(rawUrl, init = {}, connection = {}) {
  const base = connection.base || state.base;
  if (!connection.session && !needsNasSession(base)) return fetch(rawUrl, init);
  const controller = new AbortController(),
    abort = () => controller.abort();
  nasFetchControllers.add(controller);
  controller.nasOrigin = new URL(base).origin;
  if (init.signal?.aborted) abort();
  else init.signal?.addEventListener('abort', abort, { once: true });
  try {
    if (controller.signal.aborted) throw new DOMException('请求已取消', 'AbortError');
    const session = connection.session || (await getNasSession(base));
    if (controller.signal.aborted) throw new DOMException('请求已取消', 'AbortError');
    const original = new URL(rawUrl),
      prefix = new URL(base).pathname.replace(/\/+$/, '');
    if (
      original.origin !== new URL(base).origin ||
      !original.pathname.startsWith(prefix + '/v/api/')
    )
      throw Error('请求不属于当前 NAS');
    const path = original.pathname.slice(prefix.length);
    const endpoint = new URL(session.url + '/connection' + path + original.search);
    endpoint.searchParams.set('session', session.session);
    const response = await fetch(endpoint.href, {
      ...init,
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!response.ok) {
      let body;
      try {
        body = await response.json();
      } catch (error) {
        body = {};
      }
      const error = Error(body.error || 'HTTP ' + response.status);
      error.code = body.errorCode;
      if (body.errorCode === 'SESSION_EXPIRED') {
        nasSessionCache
          .get(base)
          ?.then((value) => value.cancelSubscription?.())
          .catch(() => {});
        nasSessionCache.delete(base);
      }
      throw error;
    }
    return response;
  } finally {
    nasFetchControllers.delete(controller);
    init.signal?.removeEventListener('abort', abort);
  }
}
function clearNasClientSessions() {
  for (const controller of nasFetchControllers) controller.abort();
  nasFetchControllers.clear();
  for (const promise of nasSessionCache.values())
    promise.then((session) => session.cancelSubscription?.()).catch(() => {});
  nasSessionCache.clear();
}
window.addEventListener('pagehide', clearNasClientSessions);
