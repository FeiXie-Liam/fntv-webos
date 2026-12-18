'use strict';
const http = require('http'),
  https = require('https');
const { EventEmitter } = require('events');
const { checkCertificatePin } = require('./certificate');
const agents = {
  'http:': new http.Agent({
    keepAlive: true,
    maxSockets: 6,
    maxFreeSockets: 2,
    proxyEnv: process.env,
  }),
  'https:': new https.Agent({
    keepAlive: true,
    maxSockets: 6,
    maxFreeSockets: 2,
    proxyEnv: process.env,
  }),
};

// Only NAS-generated redirects are followed. Never forward the NAS token to a CDN.
function requestMedia(url, options, onResponse) {
  const handle = new EventEmitter();
  let active = null,
    response = null,
    closed = false,
    started = false,
    deadline = null;
  const fail = (error) => {
    if (closed) return;
    closed = true;
    clearTimeout(deadline);
    if (active) active.destroy();
    if (response) response.destroy();
    handle.emit('error', error);
  };
  function open(destination, headers, redirects) {
    if (closed) return;
    let current;
    try {
      current = new URL(destination);
      if (!agents[current.protocol] || current.username || current.password)
        throw Error('Unsupported media redirect');
    } catch (error) {
      fail(error);
      return;
    }
    const pinned = current.protocol === 'https:' && options.certificate?.origin === current.origin;
    active = (current.protocol === 'https:' ? https : http).request(
      current,
      {
        method: options.method || 'GET',
        headers,
        agent: pinned ? options.certificate.agent : agents[current.protocol],
        ...(current.protocol === 'https:' ? { rejectUnauthorized: !pinned } : {}),
        timeout: options.timeout || 30000,
      },
      (incoming) => {
        response = incoming;
        if (closed) {
          incoming.destroy();
          return;
        }
        if ([301, 302, 303, 307, 308].includes(incoming.statusCode)) {
          if (options.redirects === 'manual') {
            clearTimeout(deadline);
            onResponse(incoming);
            return;
          }
          incoming.destroy();
          if (options.redirects === false) {
            fail(Error('Upstream redirect is not allowed'));
            return;
          }
          if (redirects >= 5 || !incoming.headers.location) {
            fail(Error('Media redirect limit exceeded or missing location'));
            return;
          }
          let next;
          try {
            next = new URL(incoming.headers.location, current);
          } catch (error) {
            fail(error);
            return;
          }
          const nextHeaders = { ...headers };
          if (next.origin !== current.origin) {
            for (const name of Object.keys(nextHeaders))
              if (
                /^(authorization|cookie|authx|x-appid|x-signature|x-timestamp|x-api-key)$/i.test(
                  name,
                )
              )
                delete nextHeaders[name];
          }
          open(next, nextHeaders, redirects + 1);
          return;
        }
        clearTimeout(deadline);
        onResponse(incoming);
      },
    );
    active.on('timeout', () => fail(Error('Media request timed out')));
    active.on('error', fail);
    if (!pinned) active.end(options.body);
    else {
      const pending = active;
      pending.on('socket', (socket) => {
        const verified = () => {
          if (closed || active !== pending) return;
          try {
            checkCertificatePin(socket, options.certificate, current);
            pending.end(options.body);
          } catch (error) {
            fail(error);
          }
        };
        if (socket.encrypted && !socket.connecting && !socket.secureConnecting) verified();
        else socket.once('secureConnect', verified);
      });
    }
  }
  handle.end = () => {
    if (started || closed) return;
    started = true;
    deadline = setTimeout(() => fail(Error('Media response timed out')), options.timeout || 30000);
    open(url, { ...options.headers }, 0);
  };
  handle.destroy = (error) => {
    if (error && !closed) {
      fail(error);
      return;
    }
    closed = true;
    clearTimeout(deadline);
    if (active) active.destroy();
    if (response) response.destroy();
  };
  return handle;
}
module.exports = { requestMedia };
