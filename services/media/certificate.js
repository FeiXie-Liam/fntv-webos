'use strict';
const https = require('https'),
  crypto = require('crypto');
function normalizeFingerprint(value) {
  const fingerprint = String(value || '')
    .replace(/:/g, '')
    .toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(fingerprint)) throw Error('证书 SHA-256 指纹无效');
  return fingerprint;
}
function certificateInfo(socket, address) {
  const peer = socket.getPeerCertificate(true);
  if (!peer?.raw?.length) throw Error('服务器没有提供可核对的证书');
  const url = new URL(address),
    expires = Date.parse(peer.valid_to),
    starts = Date.parse(peer.valid_from);
  return {
    origin: url.origin,
    fingerprint: crypto.createHash('sha256').update(peer.raw).digest('hex'),
    subject: String(peer.subject?.CN || ''),
    issuer: String(peer.issuer?.CN || ''),
    names: String(peer.subjectaltname || ''),
    validFrom: Number.isFinite(starts) ? starts : 0,
    validTo: Number.isFinite(expires) ? expires : 0,
    authorized: !!socket.authorized,
    authorizationError: socket.authorizationError ? String(socket.authorizationError) : '',
  };
}
function checkCertificatePin(socket, policy, destination, now = Date.now()) {
  if (new URL(destination).origin !== policy.origin) throw Error('证书信任不适用于该服务器');
  const info = certificateInfo(socket, destination),
    expected = normalizeFingerprint(policy.fingerprint);
  if (!crypto.timingSafeEqual(Buffer.from(info.fingerprint, 'hex'), Buffer.from(expected, 'hex'))) {
    const error = Error('服务器证书已变化，请停止连接并重新核对 SHA-256 指纹');
    error.code = 'CERTIFICATE_CHANGED';
    throw error;
  }
  if (!info.validFrom || !info.validTo || now < info.validFrom || now >= info.validTo) {
    const error = Error('服务器证书尚未生效或已过期，请先更新 NAS 证书');
    error.code = 'CERTIFICATE_EXPIRED';
    throw error;
  }
  return info;
}
function pinnedCertificatePolicy(base, fingerprint) {
  const url = new URL(base);
  if (url.protocol !== 'https:') throw Error('证书信任仅适用于 HTTPS 地址');
  return {
    origin: url.origin,
    fingerprint: normalizeFingerprint(fingerprint),
    agent: new https.Agent({
      keepAlive: true,
      maxSockets: 6,
      maxFreeSockets: 2,
      maxCachedSessions: 0,
      proxyEnv: process.env,
      rejectUnauthorized: false,
    }),
  };
}
function inspectCertificate(address) {
  return new Promise((resolve, reject) => {
    const url = new URL(address);
    if (url.protocol !== 'https:' || url.username || url.password) {
      reject(Error('请使用 HTTPS 地址核对证书'));
      return;
    }
    const agent = new https.Agent({
      keepAlive: false,
      maxCachedSessions: 0,
      proxyEnv: process.env,
      rejectUnauthorized: false,
    });
    let settled = false,
      request;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      request?.destroy();
      agent.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(Error('证书读取超时，请检查 HTTPS 地址与网络')), 10000);
    request = https.request(url.origin + '/', { agent, rejectUnauthorized: false, method: 'HEAD' });
    request.on('error', (error) => finish(error));
    request.on('socket', (socket) => {
      const inspect = () => {
        try {
          finish(null, certificateInfo(socket, url));
        } catch (error) {
          finish(error);
        }
      };
      if (socket.encrypted && !socket.connecting && !socket.secureConnecting) inspect();
      else socket.once('secureConnect', inspect);
    });
    // Deliberately never end/flush the HTTP request: this probe sends no NAS request or credentials.
  });
}
module.exports = {
  normalizeFingerprint,
  certificateInfo,
  checkCertificatePin,
  pinnedCertificatePolicy,
  inspectCertificate,
};
