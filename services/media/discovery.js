'use strict';
// TV-only discovery. Use replies from local service advertisements, never a
// sweep of addresses. No session, password, access code or token is needed.
const dgram = require('dgram');
const os = require('os');
const net = require('net');
const http = require('http');
function localHost(address, interfaces) {
  if (!net.isIPv4(address) || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address))
    return false;
  const number = (s) => s.split('.').reduce((n, x) => (n << 8) | Number(x), 0);
  return interfaces.some(({ address: ip, netmask }) => {
    if (!net.isIPv4(ip) || !net.isIPv4(netmask) || ip === address) return false;
    const mask = number(netmask),
      host = number(address);
    return (
      mask !== 0 &&
      (host & mask) === (number(ip) & mask) &&
      (host & ~mask) !== 0 &&
      (host & ~mask) !== ~mask
    );
  });
}
function question(name, type) {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(1, 4);
  const fields = Buffer.from([0, 0, type, 128, 1]);
  return Buffer.concat([
    header,
    ...name.split('.').map((part) => Buffer.from(String.fromCharCode(part.length) + part)),
    fields,
  ]);
}
function advertised(data) {
  if (!Buffer.isBuffer(data) || data.length > 8192 || data.length < 12) return false;
  if (data.toString('ascii', 0, 5) === 'HTTP/')
    return (
      /^HTTP\/1\.[01] 200\b/i.test(data.toString('ascii')) &&
      /\r\nST:\s*urn:schemas-upnp-org:device:MediaServer:\d+/i.test(data.toString('ascii'))
    );
  return (
    !!(data[2] & 128) &&
    data.readUInt16BE(6) > 0 &&
    ['_smb', '_http', '_https', '_workstation', '_fnos', 'fnos', 'fnnas'].some((name) =>
      data.includes(Buffer.from(name + (name.startsWith('_') ? '\x04_tcp' : '\x05local'))),
    )
  );
}
function identify(address, port = 5666) {
  return new Promise((resolve) => {
    const req = http.get(
      {
        hostname: address,
        port,
        path: '/v/api/v1/user/info',
        agent: false,
        headers: { Accept: 'application/json' },
      },
      (res) => {
        let length = 0;
        const parts = [];
        res.on('data', (chunk) => {
          length += chunk.length;
          if (length > 4096) req.destroy(Error('response too large'));
          else parts.push(chunk);
        });
        res.on('error', () => finish(false));
        res.on('end', () => {
          try {
            const data = JSON.parse(Buffer.concat(parts).toString());
            finish(res.statusCode === 200 && data.code === 5000 && data.msg === 'invalid sign');
          } catch {
            finish(false);
          }
        });
      },
    );
    const timer = setTimeout(() => {
      req.destroy();
      finish(false);
    }, 1250);
    function finish(ok) {
      clearTimeout(timer);
      resolve(ok);
    }
    req.on('error', () => finish(false));
  });
}
async function discoverServers(saved = [], options = {}) {
  const interfaces =
    options.interfaces ||
    Object.values(os.networkInterfaces())
      .flat()
      .filter((entry) => !entry.internal && net.isIPv4(entry.address));
  const candidates = new Map(),
    found = [];
  function consider(ip, port = 5666) {
    const base = 'http://' + ip + ':' + port;
    if (!localHost(ip, interfaces) || candidates.has(base) || candidates.size >= 16) return;
    candidates.set(
      base,
      (options.identify || identify)(ip, port)
        .then((ok) => {
          if (ok) found.push(base);
        })
        .catch(() => {}),
    );
  }
  for (const raw of saved.slice(0, 8)) {
    try {
      const url = new URL(raw);
      if (
        url.protocol === 'http:' &&
        url.pathname === '/' &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      )
        consider(url.hostname, Number(url.port || 80));
    } catch {
      continue;
    }
  }
  const onMessage = (data, peer) => {
    if (advertised(data)) consider(peer.address);
  };
  if (options.listen) await options.listen(onMessage);
  else if (interfaces.length) {
    await new Promise((resolve) => {
      const socket = dgram.createSocket('udp4');
      const finish = () => {
        clearTimeout(timer);
        try {
          socket.close();
        } catch {
          /* Already closed after a socket error. */
        }
        resolve();
      };
      const timer = setTimeout(finish, 2300);
      socket.on('error', finish);
      socket.on('message', onMessage);
      socket.bind(0, () => {
        try {
          socket.setMulticastTTL(1);
          for (const name of [
            '_http._tcp.local',
            '_https._tcp.local',
            '_smb._tcp.local',
            '_workstation._tcp.local',
            '_fnos._tcp.local',
            'fnos.local',
            'fnnas.local',
          ])
            socket.send(
              question(name, name.startsWith('_') ? 12 : 1),
              5353,
              '224.0.0.251',
              () => {},
            );
          socket.send(
            Buffer.from(
              'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 1\r\nST: urn:schemas-upnp-org:device:MediaServer:1\r\n\r\n',
            ),
            1900,
            '239.255.255.250',
            () => {},
          );
        } catch {
          finish();
        }
      });
    });
  }
  await Promise.all(candidates.values());
  return found.sort();
}
module.exports = { discoverServers, localHost, advertised, question };
