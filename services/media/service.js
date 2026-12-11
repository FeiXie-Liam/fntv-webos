'use strict';
const http = require('http'),
  https = require('https'),
  crypto = require('crypto');
const Service = require('webos-service');
const service = new Service('org.fntv.webos.service');
let audioBytes = 0,
  audioRequests = 0;
let target = null,
  token = '',
  key = crypto.randomBytes(24).toString('hex'),
  bytes = 0,
  requests = 0;
const { MatroskaReader } = require('./matroska');
const { MatroskaAudioReader, encodeAudioChunk } = require('./matroska-audio');
const subtitleReaders = new Map(),
  audioReaders = new Map();
const rangeHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 4, maxFreeSockets: 2 }),
  rangeHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 4, maxFreeSockets: 2 });
function readRange(guid, start, end, kind) {
  return new Promise((resolve, reject) => {
    const url = new URL('/v/api/v1/media/range/' + guid, target);
    let size = 0,
      chunks = [];
    requests++;
    if (kind === 'audio') audioRequests++;
    const req = (url.protocol === 'https:' ? https : http).get(
      url,
      {
        agent: url.protocol === 'https:' ? rangeHttpsAgent : rangeHttpAgent,
        headers: { Authorization: token, Range: 'bytes=' + start + '-' + end },
        timeout: 12000,
      },
      (r) => {
        if (r.statusCode !== 206) {
          r.destroy();
          const error = Error('Range request failed (' + r.statusCode + ')');
          error.statusCode = r.statusCode;
          return reject(error);
        }
        r.on('data', (d) => {
          size += d.length;
          bytes += d.length;
          if (kind === 'audio') audioBytes += d.length;
          if (size > 16 * 1024 * 1024) {
            req.destroy(Error('Range too large'));
            return;
          }
          chunks.push(d);
        });
        r.on('end', () => resolve(Buffer.concat(chunks)));
        r.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(Error('Media range request timed out')));
    req.on('error', reject);
  });
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Headers': 'Range,Content-Type',
      'Access-Control-Allow-Methods': 'GET,HEAD,OPTIONS',
    });
    return res.end();
  }
  let u;
  try {
    u = new URL(req.url, 'http://127.0.0.1');
  } catch (e) {
    res.writeHead(400);
    return res.end();
  }
  if (!target || u.searchParams.get('key') !== key) {
    res.writeHead(403);
    return res.end();
  }
  if (u.pathname === '/local/audio') {
    const guid = u.searchParams.get('media'),
      track = Number(u.searchParams.get('track')),
      time = Number(u.searchParams.get('time')),
      seconds = Number(u.searchParams.get('seconds') || 0.9),
      raw = u.searchParams.get('cursor');
    let cursor = null;
    try {
      if (raw) {
        if (raw.length > 1024) throw Error('cursor');
        cursor = JSON.parse(raw);
      }
    } catch (e) {
      res.writeHead(400);
      return res.end();
    }
    if (
      !/^[a-zA-Z0-9_-]{1,80}$/.test(guid || '') ||
      !Number.isInteger(track) ||
      track < 0 ||
      track > 100 ||
      !Number.isFinite(time) ||
      time < 0 ||
      !Number.isFinite(seconds) ||
      seconds < 0.2 ||
      seconds > 2
    ) {
      res.writeHead(400);
      return res.end();
    }
    if (!audioReaders.has(guid)) {
      audioReaders.set(
        guid,
        new MatroskaAudioReader(new MatroskaReader((s, e) => readRange(guid, s, e, 'audio'))),
      );
      while (audioReaders.size > 2) audioReaders.delete(audioReaders.keys().next().value);
    }
    let closed = false;
    res.on('close', () => (closed = true));
    audioReaders
      .get(guid)
      .chunk(track, time, seconds, cursor, () => closed)
      .then((chunk) => {
        if (closed) return;
        const body = encodeAudioChunk(chunk);
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': body.length,
        });
        res.end(body);
      })
      .catch((e) => {
        if (closed) return;
        res.writeHead(422, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      });
    return;
  }
  if (u.pathname === '/local/subtitles') {
    const guid = u.searchParams.get('media'),
      track = Number(u.searchParams.get('track')),
      time = Number(u.searchParams.get('time'));
    if (
      !/^[a-zA-Z0-9_-]{1,80}$/.test(guid || '') ||
      !Number.isInteger(track) ||
      track < 0 ||
      track > 100 ||
      !Number.isFinite(time) ||
      time < 0
    ) {
      res.writeHead(400);
      return res.end();
    }
    if (!subtitleReaders.has(guid)) {
      subtitleReaders.set(guid, new MatroskaReader((s, e) => readRange(guid, s, e)));
      while (subtitleReaders.size > 2) subtitleReaders.delete(subtitleReaders.keys().next().value);
    }
    subtitleReaders
      .get(guid)
      .indexedSubtitles(track, time)
      .then((result) => {
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(JSON.stringify(result));
      })
      .catch((e) => {
        res.writeHead(422, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      });
    return;
  }
  if (
    !/^\/v\/api\/v1\/(media\/range\/[a-zA-Z0-9_-]+|subtitle\/dl\/[a-zA-Z0-9_-]+)$/.test(
      u.pathname,
    ) &&
    !/^\/v\/media\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+$/.test(u.pathname)
  ) {
    res.writeHead(404);
    return res.end();
  }
  const dest = new URL(u.pathname, target),
    headers = { Authorization: token };
  if (req.headers.range) headers.Range = req.headers.range;
  requests++;
  const up = (dest.protocol === 'https:' ? https : http).request(
    dest,
    { method: req.method === 'HEAD' ? 'HEAD' : 'GET', headers, timeout: 30000 },
    (r) => {
      let h = {
        'Content-Type': u.pathname.endsWith('.m3u8')
          ? 'application/vnd.apple.mpegurl'
          : u.pathname.endsWith('.ts')
            ? 'video/mp2t'
            : u.pathname.includes('/media/range/')
              ? 'video/mp4'
              : r.headers['content-type'] || 'application/octet-stream',
        'Access-Control-Allow-Origin': '*',
      };
      if (u.pathname.endsWith('.m3u8') && r.statusCode === 200) {
        let chunks = [];
        r.on('data', (d) => chunks.push(d));
        r.on('end', () => {
          let text = Buffer.concat(chunks).toString('utf8');
          text = text
            .split('\n')
            .map((line) => {
              if (!line || line.startsWith('#')) return line;
              let path = new URL(line, 'http://127.0.0.1' + u.pathname).pathname;
              return path + '?key=' + key;
            })
            .join('\n');
          res.writeHead(200, h);
          res.end(text);
        });
        return;
      }
      ['content-length', 'content-range', 'accept-ranges', 'last-modified'].forEach((k) => {
        if (r.headers[k]) h[k] = r.headers[k];
      });
      res.writeHead(r.statusCode, h);
      r.on('data', (d) => (bytes += d.length));
      r.pipe(res);
      r.on('error', () => res.destroy());
    },
  );
  up.on('timeout', () => up.destroy());
  up.on('error', () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  res.on('close', () => up.destroy());
  up.end();
});
server.listen(17866, '127.0.0.1');
service.register(
  'configure',
  (m) => {
    try {
      let u = new URL(m.payload.base);
      if (!['http:', 'https:'].includes(u.protocol) || !m.payload.token)
        throw Error('Invalid connection');
      if (target !== u.origin || token !== m.payload.token) {
        subtitleReaders.clear();
        audioReaders.clear();
        key = crypto.randomBytes(24).toString('hex');
      }
      target = u.origin;
      token = m.payload.token;
      m.respond({
        returnValue: true,
        subscribed: m.isSubscription,
        features: { indexedAudio: 1 },
        url: 'http://127.0.0.1:17866',
        key,
      });
    } catch (e) {
      m.respond({ returnValue: false, errorText: e.message });
    }
  },
  () => {},
);
service.register('status', (m) =>
  m.respond({
    returnValue: true,
    configured: !!target,
    bytes,
    requests,
    audioBytes,
    audioRequests,
    build: '0.7.0',
  }),
);
service.register('clear', (m) => {
  target = null;
  token = '';
  subtitleReaders.clear();
  audioReaders.clear();
  key = crypto.randomBytes(24).toString('hex');
  m.respond({ returnValue: true });
});
