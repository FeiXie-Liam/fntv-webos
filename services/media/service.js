'use strict';
const http = require('http'),
  crypto = require('crypto');
const { NasConnection, normalizeNasAddress, forwardNasRequest } = require('./nas-connection');
const { inspectCertificate } = require('./certificate');
const { readChapters } = require('./chapters');
const { discoverServers } = require('./discovery');
let chapterJobs = 0;
const nasSessions = new Map();
let activeNasConnection = null;
function releaseNasSessions(keep) {
  for (const [id, entry] of nasSessions) {
    if (id === keep) continue;
    entry.connection.close();
    nasSessions.delete(id);
  }
}
const Service = require('webos-service');
const service = new Service('org.fntv.webos.service');
let discovering = null;
service.register('discoverServers', async (m) => {
  try {
    if (!discovering)
      discovering = discoverServers(Array.isArray(m.payload?.saved) ? m.payload.saved : []).finally(
        () => {
          discovering = null;
        },
      );
    m.respond({ returnValue: true, servers: await discovering });
  } catch {
    m.respond({ returnValue: false, errorText: '局域网发现暂不可用，请重试或填写 FN ID' });
  }
});
let audioBytes = 0,
  audioRequests = 0;
let target = null,
  token = '',
  key = crypto.randomBytes(24).toString('hex'),
  bytes = 0,
  requests = 0;
const { MatroskaReader } = require('./matroska');
const { MatroskaAudioReader, encodeAudioChunk } = require('./matroska-audio');
const { parseSup, pgsWindow } = require('./pgs');
const { MatroskaFonts } = require('./matroska-fonts');
const { DanmakuClient, createCancellation } = require('./danmaku');
const danmaku = new DanmakuClient();
const subtitleReaders = new Map(),
  audioReaders = new Map(),
  supReaders = new Map();
let fontReadTail = Promise.resolve();
function readFontQueued(fonts, index, cancelled) {
  const read = fontReadTail.then(() => fonts.read(index, cancelled));
  fontReadTail = read.catch(() => {});
  return read;
}
function clearSupReaders() {
  for (const entry of supReaders.values()) if (!entry.complete && entry.cancel) entry.cancel();
  supReaders.clear();
}
function downloadSup(guid, cancelled, register) {
  return new Promise((resolve, reject) => {
    let length = 0,
      chunks = [];
    const request = activeNasConnection.request(
      '/v/api/v1/subtitle/dl/' + guid,
      { headers: { Authorization: token }, timeout: 15000 },
      (response) => {
        if (
          response.statusCode !== 200 ||
          Number(response.headers['content-length']) > 64 * 1024 * 1024
        ) {
          response.destroy();
          reject(Error('SUP download failed or exceeds 64 MiB limit'));
          return;
        }
        response.on('data', (chunk) => {
          length += chunk.length;
          if ((cancelled && cancelled()) || length > 64 * 1024 * 1024) {
            request.destroy(Error('SUP download cancelled or exceeds limit'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('error', reject);
        response.on('end', () => {
          const bytes = Buffer.concat(chunks);
          chunks = [];
          parseSup(bytes, cancelled).then(resolve, reject);
        });
      },
    );
    request.on('error', reject);
    register(() => request.destroy(Error('SUP read cancelled')));
    request.end();
  });
}
function subtitleReader(guid) {
  if (!subtitleReaders.has(guid)) {
    const connection = { base: target, token, nas: activeNasConnection };
    subtitleReaders.set(
      guid,
      new MatroskaReader((s, e) => readRange(guid, s, e, 'subtitle', connection)),
    );
    while (subtitleReaders.size > 2) subtitleReaders.delete(subtitleReaders.keys().next().value);
  }
  return subtitleReaders.get(guid);
}
function readRange(
  guid,
  start,
  end,
  kind,
  connection = { base: target, token, nas: activeNasConnection },
  control = {},
) {
  return new Promise((resolve, reject) => {
    let size = 0,
      chunks = [];
    requests++;
    if (kind === 'audio') audioRequests++;
    const req = connection.nas.request(
      '/v/api/v1/media/range/' + guid,
      {
        headers: { Authorization: connection.token, Range: 'bytes=' + start + '-' + end },
        timeout: 12000,
      },
      (r) => {
        if (r.statusCode !== 206) {
          r.destroy();
          const error = Error('Range request failed (' + r.statusCode + ')');
          error.statusCode = r.statusCode;
          return reject(error);
        }
        if (control.onRange) {
          const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(r.headers['content-range'] || '');
          if (
            !range ||
            Number(range[1]) !== start ||
            Number(range[2]) !== end ||
            Number(range[3]) <= end
          ) {
            r.destroy();
            return reject(Error('章节范围响应无效'));
          }
          control.onRange(Number(range[3]));
        }
        r.on('data', (d) => {
          size += d.length;
          bytes += d.length;
          if (kind === 'audio') audioBytes += d.length;
          if (size > (control.onRange ? end - start + 1 : 16 * 1024 * 1024)) {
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
    if (control.register) control.register(() => req.destroy(Error('章节读取已取消')));
    req.end();
  });
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Headers': 'Range,Content-Type,Authorization,authx',
      'Access-Control-Allow-Methods': 'GET,HEAD,POST,PUT,DELETE,OPTIONS',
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
  if (u.pathname.startsWith('/connection/')) {
    const session = nasSessions.get(u.searchParams.get('session'));
    if (!session || session.connection.closed || Date.now() - session.at > 8 * 60 * 60 * 1000) {
      if (session) session.connection.close();
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: '连接会话已过期，请重新连接并填写访问码',
          errorCode: 'SESSION_EXPIRED',
        }),
      );
      return;
    }
    forwardNasRequest(session.connection, req, res, u);
    return;
  }
  if (
    !target ||
    !activeNasConnection ||
    activeNasConnection.closed ||
    u.searchParams.get('key') !== key
  ) {
    res.writeHead(403);
    return res.end();
  }
  if (u.pathname === '/local/chapters') {
    const guid = u.searchParams.get('media');
    if (req.method !== 'GET' || !/^[a-zA-Z0-9_-]{1,80}$/.test(guid || '')) {
      res.writeHead(400);
      return res.end();
    }
    if (chapterJobs >= 2) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: '章节读取正忙，请稍后重试' }));
    }
    chapterJobs++;
    const connection = { base: target, token, nas: activeNasConnection },
      originalKey = key,
      cancellations = new Set();
    let closed = false;
    const cancel = () => {
      closed = true;
      for (const destroy of cancellations) destroy();
      cancellations.clear();
    };
    const timer = setTimeout(() => {
      if (!closed) {
        res.writeHead(504, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: '章节读取超时，请稍后重试' }));
      }
      cancel();
    }, 15000);
    res.on('close', cancel);
    readChapters(async (start, end) => {
      if (closed || key !== originalKey) throw Error('章节读取已取消');
      let total;
      const bytes = await readRange(guid, start, end, 'chapter', connection, {
        register: (destroy) => cancellations.add(destroy),
        onRange: (size) => (total = size),
      });
      if (closed || key !== originalKey) throw Error('章节读取已取消');
      return { bytes, total };
    })
      .then((result) => {
        if (closed || key !== originalKey) return;
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(result));
      })
      .catch((error) => {
        if (closed) return;
        res.writeHead(422, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: error.message }));
      })
      .finally(() => {
        clearTimeout(timer);
        chapterJobs--;
        cancel();
      });
    return;
  }
  if (u.pathname === '/local/danmaku/config' || u.pathname === '/local/danmaku') {
    const controller = createCancellation(),
      originalKey = key;
    res.on('close', () => controller.abort());
    const respond = (status, result) => {
      if (controller.signal.aborted) return;
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(result));
    };
    if (u.pathname.endsWith('/config') && req.method === 'POST') {
      let chunks = [],
        size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > 8192) {
          respond(413, { error: '弹幕配置过大' });
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('error', () => {});
      req.on('end', () => {
        try {
          if (originalKey !== key) throw Error('账号已切换，请重试');
          respond(200, danmaku.configure(JSON.parse(Buffer.concat(chunks).toString('utf8'))));
          chunks = [];
        } catch (error) {
          respond(400, { error: error.message });
        }
      });
    } else if (u.pathname === '/local/danmaku' && req.method === 'GET') {
      danmaku
        .read(
          u.searchParams.get('action'),
          {
            keyword: u.searchParams.get('keyword'),
            id: u.searchParams.get('id'),
          },
          controller.signal,
        )
        .then(
          (result) => respond(200, result),
          (error) => respond(422, { error: error.message }),
        );
    } else respond(405, { error: '不支持的请求方法' });
    return;
  }
  if (u.pathname === '/local/subtitle-fonts' || u.pathname === '/local/subtitle-font') {
    const guid = u.searchParams.get('media'),
      index = Number(u.searchParams.get('index'));
    if (
      !/^[a-zA-Z0-9_-]{1,80}$/.test(guid || '') ||
      (u.pathname.endsWith('-font') && (!Number.isInteger(index) || index < 0 || index >= 8))
    ) {
      res.writeHead(400);
      return res.end();
    }
    let closed = false;
    res.on('close', () => (closed = true));
    const metadata = subtitleReader(guid);
    if (!metadata.fonts) metadata.fonts = new MatroskaFonts(metadata);
    const binary = u.pathname.endsWith('-font');
    const promise = binary
      ? readFontQueued(metadata.fonts, index, () => closed)
      : metadata.fonts.list(() => closed);
    promise
      .then((value) => {
        if (closed) return;
        const body = binary
          ? value
          : Buffer.from(
              JSON.stringify({
                fonts: value.map((font) => ({
                  index: font.index,
                  name: font.name,
                  size: font.size,
                })),
              }),
            );
        res.writeHead(200, {
          'Content-Type': binary ? 'application/octet-stream' : 'application/json',
          'Content-Length': body.length,
        });
        res.end(body);
      })
      .catch((error) => {
        if (closed) return;
        res.writeHead(422, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: error.message }));
      });
    return;
  }
  if (u.pathname === '/local/subtitle-bitmap') {
    const guid = u.searchParams.get('subtitle'),
      time = Number(u.searchParams.get('time'));
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(guid || '') || !Number.isFinite(time) || time < 0) {
      res.writeHead(400);
      return res.end();
    }
    let closed = false;
    if (!supReaders.has(guid)) {
      const entry = { promise: null, consumers: new Set([res]), complete: false, cancel: null };
      entry.promise = downloadSup(
        guid,
        () => !entry.consumers.size,
        (cancel) =>
          (entry.cancel = () => {
            entry.consumers.clear();
            cancel();
          }),
      )
        .then((frames) => {
          entry.complete = true;
          return frames;
        })
        .catch((error) => {
          if (supReaders.get(guid) === entry) supReaders.delete(guid);
          throw error;
        });
      supReaders.set(guid, entry);
      while (supReaders.size > 1) {
        const oldest = supReaders.keys().next().value,
          previous = supReaders.get(oldest);
        if (!previous.complete && previous.cancel) previous.cancel();
        supReaders.delete(oldest);
      }
    }
    const entry = supReaders.get(guid);
    entry.consumers.add(res);
    res.on('close', () => {
      closed = true;
      entry.consumers.delete(res);
      if (!entry.consumers.size && !entry.complete && entry.cancel) entry.cancel();
    });
    entry.promise
      .then((frames) => {
        if (closed) return;
        const result = pgsWindow(frames, time);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      })
      .catch((error) => {
        if (closed) return;
        res.writeHead(422, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: error.message }));
      });
    return;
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
      const connection = { base: target, token, nas: activeNasConnection };
      audioReaders.set(
        guid,
        new MatroskaAudioReader(
          new MatroskaReader((s, e) => readRange(guid, s, e, 'audio', connection)),
        ),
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
    let closed = false;
    res.on('close', () => (closed = true));
    subtitleReader(guid)
      .indexedSubtitles(track, time, () => closed)
      .then((result) => {
        if (closed) return;
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
        });
        res.end(JSON.stringify(result));
      })
      .catch((e) => {
        if (closed) return;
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
  const headers = { Authorization: token };
  if (req.headers.range) headers.Range = req.headers.range;
  requests++;
  const up = activeNasConnection.request(
    u.pathname,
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
        'Access-Control-Expose-Headers': 'Content-Range,Content-Length,Accept-Ranges',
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
      const base = normalizeNasAddress(m.payload.base);
      const candidate = m.payload.session && nasSessions.get(m.payload.session)?.connection;
      if (m.payload.session && (!candidate || candidate.closed || candidate.base !== base))
        throw Error('NAS connection session expired');
      if (
        target !== base ||
        token !== m.payload.token ||
        (candidate && candidate !== activeNasConnection)
      ) {
        danmaku.clear();
        subtitleReaders.clear();
        audioReaders.clear();
        clearSupReaders();
        key = crypto.randomBytes(24).toString('hex');
      }
      if (
        !activeNasConnection ||
        activeNasConnection.closed ||
        activeNasConnection.base !== base ||
        candidate
      ) {
        if (
          activeNasConnection &&
          activeNasConnection !== candidate &&
          ![...nasSessions.values()].some((entry) => entry.connection === activeNasConnection)
        )
          activeNasConnection.close();
        activeNasConnection = candidate || new NasConnection(base);
      }
      target = base;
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
    configured: !!target && !!activeNasConnection && !activeNasConnection.closed,
    bytes,
    requests,
    audioBytes,
    audioRequests,
    build: '0.8.0',
    certificateError: activeNasConnection?.certificateError || null,
  }),
);
service.register('clear', (m) => {
  releaseNasSessions('');
  activeNasConnection?.close();
  activeNasConnection = null;
  danmaku.clear();
  target = null;
  token = '';
  subtitleReaders.clear();
  audioReaders.clear();
  clearSupReaders();
  key = crypto.randomBytes(24).toString('hex');
  m.respond({ returnValue: true });
});
service.register(
  'prepareConnection',
  async (m) => {
    let id;
    try {
      const connection = new NasConnection(m.payload.base, undefined, m.payload.fingerprint || '');
      id = crypto.randomBytes(24).toString('hex');
      while (nasSessions.size >= 4) {
        const oldest = [...nasSessions].find(
          ([candidateId, entry]) =>
            candidateId !== m.payload.preserve && entry.connection !== activeNasConnection,
        );
        if (!oldest) throw Error('连接正忙，请稍后重试');
        oldest[1].connection.close();
        nasSessions.delete(oldest[0]);
      }
      nasSessions.set(id, { connection, at: Date.now() });
      if (m.payload.accessCode) await connection.verifyAccessCode(m.payload.accessCode);
      if (connection.closed) throw Error('连接已取消');
      m.respond({
        returnValue: true,
        base: connection.base,
        session: id,
        url: 'http://127.0.0.1:17866',
        subscribed: m.isSubscription,
      });
    } catch (error) {
      if (id) {
        nasSessions.get(id)?.connection.close();
        nasSessions.delete(id);
      }
      m.respond({ returnValue: false, errorText: error.message, errorCode: error.code });
    }
  },
  () => {},
);
service.register('releaseConnections', (m) => {
  releaseNasSessions(m.payload?.keep || '');
  if (activeNasConnection && activeNasConnection !== nasSessions.get(m.payload?.keep)?.connection) {
    activeNasConnection.close();
    activeNasConnection = null;
  }
  if (!activeNasConnection || activeNasConnection.closed) {
    target = null;
    token = '';
    key = crypto.randomBytes(24).toString('hex');
    subtitleReaders.clear();
    audioReaders.clear();
    clearSupReaders();
  }
  m.respond({ returnValue: true });
});
service.register('discardConnection', (m) => {
  const entry = nasSessions.get(m.payload.session);
  if (entry?.connection === activeNasConnection) {
    activeNasConnection = null;
    target = null;
    token = '';
    key = crypto.randomBytes(24).toString('hex');
  }
  if (entry) {
    entry.connection.close();
    nasSessions.delete(m.payload.session);
  }
  m.respond({ returnValue: true });
});
let certificateProbes = 0;
service.register('inspectCertificate', async (m) => {
  if (certificateProbes >= 2) {
    m.respond({ returnValue: false, errorText: '证书读取正忙，请稍后重试' });
    return;
  }
  certificateProbes++;
  try {
    const base = normalizeNasAddress(m.payload.base);
    const certificate = await inspectCertificate(base);
    m.respond({ returnValue: true, base, certificate });
  } catch (error) {
    m.respond({ returnValue: false, errorText: error.message, errorCode: error.code });
  } finally {
    certificateProbes--;
  }
});
service.register('revokeCertificateTrust', (m) => {
  try {
    const url = new URL(m.payload.origin);
    if (url.protocol !== 'https:' || url.origin !== m.payload.origin)
      throw Error('证书服务器地址无效');
    for (const [id, entry] of nasSessions) {
      if (new URL(entry.connection.base).origin !== url.origin) continue;
      entry.connection.close();
      nasSessions.delete(id);
    }
    if (activeNasConnection && new URL(activeNasConnection.base).origin === url.origin) {
      activeNasConnection.close();
      activeNasConnection = null;
      target = null;
      token = '';
      key = crypto.randomBytes(24).toString('hex');
      subtitleReaders.clear();
      audioReaders.clear();
      clearSupReaders();
    }
    m.respond({ returnValue: true });
  } catch (error) {
    m.respond({ returnValue: false, errorText: error.message });
  }
});
