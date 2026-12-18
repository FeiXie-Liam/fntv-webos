'use strict';
const temporaryCertificates = new Map();
function certificateOrigin(address) {
  try {
    const url = new URL(address);
    return url.protocol === 'https:' && !url.username && !url.password ? url.origin : '';
  } catch (error) {
    return '';
  }
}
function savedCertificates() {
  try {
    const list = JSON.parse(localStorage.getItem('fntv.certificates') || '[]');
    if (!Array.isArray(list)) return [];
    return list
      .filter(
        (entry) =>
          entry &&
          certificateOrigin(entry.origin) === entry.origin &&
          /^[a-f0-9]{64}$/.test(entry.fingerprint || ''),
      )
      .slice(0, 32);
  } catch (error) {
    return [];
  }
}
function certificateTrustFor(address) {
  const origin = certificateOrigin(address);
  return (
    temporaryCertificates.get(origin) ||
    savedCertificates().find((entry) => entry.origin === origin) ||
    null
  );
}
function rememberCertificate(certificate, persistent) {
  if (
    certificateOrigin(certificate.origin) !== certificate.origin ||
    !/^[a-f0-9]{64}$/.test(certificate.fingerprint || '')
  )
    throw Error('证书指纹或服务器地址无效');
  if (
    !Number.isFinite(certificate.validFrom) ||
    !Number.isFinite(certificate.validTo) ||
    Date.now() < certificate.validFrom ||
    Date.now() >= certificate.validTo
  )
    throw Error('请先更新尚未生效或过期的 NAS 证书');
  const entry = {
    origin: certificate.origin,
    fingerprint: certificate.fingerprint,
    validFrom: certificate.validFrom,
    validTo: certificate.validTo,
    addedAt: Date.now(),
  };
  if (persistent) {
    if (
      savedCertificates().length >= 32 &&
      !savedCertificates().some((record) => record.origin === entry.origin)
    )
      throw Error('最多保存 32 个服务器指纹，请先撤销不再使用的记录');
    const records = [
      entry,
      ...savedCertificates().filter((value) => value.origin !== entry.origin),
    ].slice(0, 32);
    localStorage.setItem('fntv.certificates', JSON.stringify(records));
    temporaryCertificates.delete(entry.origin);
  } else {
    if (temporaryCertificates.size >= 32 && !temporaryCertificates.has(entry.origin))
      throw Error('本次最多信任 32 个服务器，请先撤销不再使用的记录');
    temporaryCertificates.set(entry.origin, entry);
  }
}
async function disconnectCertificateOrigin(origin) {
  for (const controller of nasFetchControllers)
    if (controller.nasOrigin === origin) controller.abort();
  for (const [base, promise] of nasSessionCache) {
    if (certificateOrigin(base) !== origin) continue;
    promise.then((session) => session.cancelSubscription?.()).catch(() => {});
    nasSessionCache.delete(base);
  }
  const revoked = serviceCall('revokeCertificateTrust', { origin });
  let stopping = Promise.resolve();
  if (certificateOrigin(state.base) === origin) {
    relaySubscription?.cancel();
    relaySubscription = null;
    relayConfig = null;
    relayPending = null;
    relayIdentity = '';
    if (state.play) stopping = stop();
  }
  try {
    await revoked;
  } finally {
    await stopping;
  }
}
async function revokeCertificate(origin) {
  localStorage.setItem(
    'fntv.certificates',
    JSON.stringify(savedCertificates().filter((entry) => entry.origin !== origin)),
  );
  temporaryCertificates.delete(origin);
  await disconnectCertificateOrigin(origin);
}
function certificateDate(value) {
  return Number.isFinite(value) && value > 0 ? new Date(value).toLocaleString() : '未知';
}
async function inspectServerCertificate(address, context = {}) {
  const opener = context.opener || document.activeElement;
  let result;
  try {
    result = await serviceCall('inspectCertificate', { base: address });
  } catch (error) {
    if (!context.form || context.form.isConnected) notify(error.message);
    return;
  }
  if (context.form && (!context.form.isConnected || context.server.value.trim() !== address))
    return;
  const cert = result.certificate;
  if (
    !cert ||
    certificateOrigin(result.base) !== cert.origin ||
    !/^[a-f0-9]{64}$/.test(cert.fingerprint || '')
  ) {
    notify('证书读取结果无效，请重试');
    return;
  }
  const trusted = certificateTrustFor(result.base),
    changed = trusted && trusted.fingerprint !== cert.fingerprint;
  const valid =
    Number.isFinite(cert.validFrom) &&
    Number.isFinite(cert.validTo) &&
    Date.now() >= cert.validFrom &&
    Date.now() < cert.validTo;
  panel(
    '核对 HTTPS 证书',
    '<p>' +
      esc(cert.origin) +
      '</p><p class="help">' +
      esc(
        changed
          ? '已信任的证书发生变化。请先在 NAS 管理页核对新指纹；不确定时取消连接。'
          : cert.authorized
            ? '系统已验证此证书，可返回登录。保存指纹后，证书更换时仍需重新核对。'
            : '系统无法验证此证书。请通过可信的 NAS 管理页核对下面的 SHA-256 指纹，再决定是否信任。',
      ) +
      '</p><dl class="certificateDetails"><dt>证书名称</dt><dd>' +
      esc(cert.subject) +
      '</dd><dt>签发者</dt><dd>' +
      esc(cert.issuer) +
      '</dd><dt>适用名称</dt><dd>' +
      esc(cert.names) +
      '</dd><dt>有效期</dt><dd>' +
      esc(certificateDate(cert.validFrom) + ' — ' + certificateDate(cert.validTo)) +
      '</dd><dt>SHA-256 指纹</dt><dd class="certificateFingerprint">' +
      esc(cert.fingerprint.match(/../g).join(':').toUpperCase()) +
      '</dd></dl>' +
      '<p class="help">信任仅适用于此 HTTPS 地址及端口上的这个证书，覆盖登录、图片、字幕、音频和视频。更新信任会断开此服务器的当前连接。' +
      (!valid ? ' 证书尚未生效或已过期，请先更新 NAS 证书。' : '') +
      '</p>' +
      '<button id="cancelCertificate">取消</button><button id="trustCertificateOnce"' +
      (!valid ? ' disabled' : '') +
      '>本次信任此指纹</button><button id="trustCertificateSaved" class="primary"' +
      (!valid ? ' disabled' : '') +
      '>保存并信任此指纹</button>',
    false,
  );
  const host = $('#cancelCertificate').closest('.panel');
  host.classList.add('certificatePanel');
  if (opener?.isConnected && !dialog.contains(opener)) panelOpener = opener;
  host.querySelector('.panelBody').dataset.remoteScroll = 'true';
  const footer = document.createElement('div');
  footer.className = 'panelFooter';
  for (const id of ['cancelCertificate', 'trustCertificateOnce', 'trustCertificateSaved'])
    footer.appendChild($('#' + id));
  const hint = document.createElement('p');
  hint.className = 'help certificateNavigation';
  hint.textContent = '左右选择 · 上下翻阅详情 · 返回取消';
  host.appendChild(hint);
  host.appendChild(footer);
  $('#cancelCertificate').onclick = () => {
    closePanel();
    if (opener?.isConnected) focusNoScroll(opener);
  };
  const commit = async (persistent) => {
    if (
      !host.isConnected ||
      (context.form && (!context.form.isConnected || context.server.value.trim() !== address))
    )
      return;
    host.querySelectorAll('button').forEach((button) => (button.disabled = true));
    try {
      rememberCertificate(cert, persistent);
      await disconnectCertificateOrigin(cert.origin);
      if (context.form?.isConnected) context.server.value = result.base;
      if (host.isConnected) closePanel();
      notify(
        persistent ? '已保存证书指纹，可继续登录' : '已在本次应用会话中信任此指纹，可继续登录',
      );
      if (opener?.isConnected) focusNoScroll(opener);
    } catch (error) {
      if (host.isConnected)
        host.querySelectorAll('button').forEach((button) => (button.disabled = false));
      notify(error.message);
    }
  };
  $('#trustCertificateOnce').onclick = () => commit(false);
  $('#trustCertificateSaved').onclick = () => commit(true);
  focusNoScroll($('#cancelCertificate'));
}
function wireCertificateLogin(form, server) {
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'inspectLoginCertificate';
  button.textContent = '核对 HTTPS 证书';
  form.appendChild(button);
  button.onclick = async () => {
    if (button.disabled || form.dataset.connecting) return;
    const address = server.value.trim();
    button.disabled = true;
    try {
      await inspectServerCertificate(address, { form, server, opener: button });
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  };
}
function certificateManager() {
  const combined = new Map(
    savedCertificates().map((entry) => [entry.origin, { ...entry, persistent: true }]),
  );
  for (const entry of temporaryCertificates.values())
    combined.set(entry.origin, { ...entry, persistent: false });
  const list = [...combined.values()];
  panel(
    '证书信任管理',
    '<p class="help">只信任经过核对的 SHA-256 指纹。撤销后会立即断开该服务器的连接，重新连接将恢复系统证书校验。当前影片使用此服务器时会退出播放。</p>' +
      (list.length
        ? list
            .map(
              (entry, i) =>
                '<section class="panelSection"><p>' +
                esc(entry.origin + ' · ' + (entry.persistent ? '已保存' : '本次信任')) +
                '</p><p class="certificateFingerprint">' +
                esc(entry.fingerprint.match(/../g).join(':').toUpperCase()) +
                '</p><div class="row"><button data-inspect-certificate="' +
                i +
                '">重新核对</button><button data-revoke-certificate="' +
                i +
                '">撤销此服务器信任</button></div></section>',
            )
            .join('')
        : '<p>没有保存或临时信任的证书。</p>'),
  );
  const host = dialog.querySelector('.panelBody');
  host
    .querySelectorAll('[data-inspect-certificate]')
    .forEach(
      (button) =>
        (button.onclick = () =>
          inspectServerCertificate(list[Number(button.dataset.inspectCertificate)].origin)),
    );
  host.querySelectorAll('[data-revoke-certificate]').forEach(
    (button) =>
      (button.onclick = async () => {
        if (button.disabled) return;
        button.disabled = true;
        try {
          await revokeCertificate(list[Number(button.dataset.revokeCertificate)].origin);
          if (host.isConnected) certificateManager();
          notify('已撤销证书指纹');
        } catch (error) {
          if (button.isConnected) button.disabled = false;
          notify(error.message);
        }
      }),
  );
}
function wireCertificateSettings() {
  const beforeSettings = settings;
  settings = function () {
    beforeSettings();
    const card = document.createElement('section');
    card.className = 'settingsCard';
    card.innerHTML =
      '<h2>HTTPS 证书</h2><p class="help">查看已核对的证书指纹，或撤销指定服务器的信任。</p><button id="manageCertificates">证书信任管理</button>';
    ($('#main .settingsGrid') || $('#main')).appendChild(card);
    $('#manageCertificates').onclick = certificateManager;
  };
  const beforeDiagnostics = diagnosticsPanel;
  diagnosticsPanel = function () {
    beforeDiagnostics();
    const p = state.play,
      host = dialog.querySelector('.panelBody');
    const status = document.createElement('p');
    status.className = 'help';
    host.appendChild(status);
    const button = document.createElement('button');
    button.textContent = '核对当前服务器证书';
    button.onclick = () => inspectServerCertificate(state.base);
    host.appendChild(button);
    serviceCall('status')
      .then((result) => {
        if (status.isConnected && state.play === p && result.certificateError)
          status.textContent = '最近的证书错误：' + result.certificateError.message;
      })
      .catch(() => {});
  };
}
