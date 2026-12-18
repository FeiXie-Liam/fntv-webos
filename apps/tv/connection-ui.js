'use strict';
function wireServerDiscovery(form, server) {
  const box = document.createElement('section');
  box.className = 'serverDiscovery';
  box.innerHTML =
    '<div><strong>局域网服务器</strong><button type="button" id="discoverAgain">重新搜索</button></div><p role="status" class="help"></p><div class="discoveredServers"></div>';
  const page = form.closest('.login');
  if (page) {
    const sidebar = document.createElement('aside');
    sidebar.className = 'loginSources';
    const saved = page.querySelector('section');
    sidebar.append(box);
    if (saved) sidebar.append(saved);
    form.after(sidebar);
  } else form.prepend(box);
  const refresh = box.querySelector('button'),
    status = box.querySelector('p'),
    list = box.querySelector('.discoveredServers');
  // Inputs reserve Left/Right for moving the caret on the webOS keyboard.
  server.addEventListener('keydown', (event) => {
    if (event.keyCode !== 38 || event.isComposing) return;
    const target = list.firstElementChild || (!refresh.disabled && refresh);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    target.focus();
  });
  box.addEventListener('keydown', (event) => {
    if (event.keyCode !== 39) return;
    event.preventDefault();
    event.stopPropagation();
    server.focus();
  });
  async function discover() {
    if (refresh.disabled || form.dataset.connecting) return;
    const refocus = document.activeElement === refresh;
    refresh.disabled = true;
    list.replaceChildren();
    status.textContent = '正在查找同一网络中的飞牛影视…';
    try {
      const saved = [...new Set([state.base, ...savedConnections().map((s) => s.base)])].filter(
        Boolean,
      );
      const response = await serviceCall('discoverServers', { saved });
      if (!form.isConnected) return;
      const servers = Array.isArray(response.servers) ? response.servers : [];
      for (const base of servers) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = new URL(base).host + (base === state.base ? ' · 上次使用' : '');
        button.onclick = () => {
          if (form.dataset.connecting) return;
          server.value = base;
          server.dispatchEvent(new Event('input', { bubbles: true }));
          status.textContent = '已选择 ' + new URL(base).host;
          $('#username').focus();
        };
        list.appendChild(button);
      }
      status.textContent = servers.length
        ? '请核对地址后选择，局域网连接使用 HTTP'
        : '未发现服务器，可输入 FN ID 或地址';
    } catch {
      if (form.isConnected) status.textContent = '搜索暂不可用，可输入 FN ID 或地址';
    } finally {
      refresh.disabled = false;
      if (refocus && form.isConnected && document.activeElement === document.body)
        (list.firstElementChild || refresh).focus();
    }
  }
  refresh.onclick = discover;
  discover();
}
function commitNasSession(session, token, username) {
  state.base = session.base;
  state.token = token;
  localStorage.setItem('fntv.account', username);
  localStorage.setItem('fntv.server', state.base);
  localStorage.setItem('fntv.token', state.token);
  localStorage.setItem('fntv.gateway.' + state.base, '1');
  nasLoginCandidate = session;
  try {
    connectionChanged(username);
  } finally {
    nasLoginCandidate = null;
  }
  nasSessionCache.set(session.base, Promise.resolve(session));
}
const loginBeforeConnections = login;
login = function () {
  loginBeforeConnections();
  const server = $('#server'),
    form = $('#login');
  if (!server || !form) return;
  server.type = 'text';
  server.placeholder = '按 ↑ 选择局域网服务器，或输入 FN ID / 地址';
  const label = document.createElement('label');
  label.innerHTML =
    '连接访问码（可选，仅本次会话）<input id="nasAccessCode" type="password" maxlength="256" autocomplete="off">';
  server.closest('form').querySelector('label').textContent = '服务器地址或 FN ID';
  const password = $('#password');
  password.insertAdjacentElement('afterend', label);
  const help = document.createElement('p');
  help.className = 'help';
  help.textContent = '使用飞牛影视账号登录。通过 FN ID 连接时，仅在 NAS 开启访问码后填写。';
  label.insertAdjacentElement('afterend', help);
  $('#username').value = localStorage.getItem('fntv.account') || '';
  if (state.token && needsNasSession(state.base)) {
    const recover = document.createElement('button');
    recover.type = 'button';
    recover.id = 'recoverNasSession';
    recover.textContent = '用已保存登录恢复访问码连接';
    help.insertAdjacentElement('afterend', recover);
    recover.onclick = async () => {
      if (recover.disabled || form.dataset.connecting) return;
      const base = state.base,
        token = state.token,
        username = localStorage.getItem('fntv.account') || '';
      let candidate = null,
        committed = false;
      try {
        if (server.value.trim() !== base)
          throw Error('恢复入口仅用于原服务器；更换地址请使用账号密码登录');
        const accessCode = $('#nasAccessCode').value.trim();
        if (!accessCode) throw Error('请先填写连接访问码');
        recover.disabled = true;
        form.dataset.connecting = '1';
        candidate = await getNasSession(base, accessCode, true);
        if (!form.isConnected || state.base !== base || state.token !== token) return;
        if (candidate.base !== base)
          throw Error('验证后地址已变化，请核对新地址并用账号密码重新登录');
        await api('user/info', undefined, undefined, { base, token, session: candidate });
        if (!form.isConnected || state.base !== base || state.token !== token) return;
        password.value = '';
        $('#nasAccessCode').value = '';
        commitNasSession(candidate, token, username);
        committed = true;
        await route('home');
      } catch (error) {
        if (form.isConnected) notify(error.message);
      } finally {
        if (candidate && !committed) {
          candidate.cancelSubscription?.();
          serviceCall('discardConnection', { session: candidate.session }).catch(() => {});
        }
        if (recover.isConnected) {
          recover.disabled = false;
          delete form.dataset.connecting;
        }
      }
    };
  }
  const directSubmit = form.onsubmit;
  if (typeof wireCertificateLogin === 'function') wireCertificateLogin(form, server);
  wireServerDiscovery(form, server);
  form.onsubmit = async (event) => {
    if (form.dataset.connecting) {
      event.preventDefault();
      return;
    }
    const address = server.value.trim(),
      accessCode = $('#nasAccessCode').value.trim();
    if (!accessCode && !needsNasSession(address)) {
      form.dataset.connecting = '1';
      try {
        return await directSubmit(event);
      } finally {
        delete form.dataset.connecting;
      }
    }
    event.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    if (button.disabled) return;
    button.disabled = true;
    form.dataset.connecting = '1';
    let candidate = null,
      committed = false;
    try {
      const username = $('#username').value.trim(),
        passwordHash = C.SHA256(password.value).toString();
      const session = await getNasSession(address, accessCode, true);
      candidate = session;
      if (!form.isConnected) return;
      const result = await api(
        'v2/user/loginByPassword',
        { username, password: passwordHash },
        undefined,
        { base: session.base, token: '', session },
      );
      if (!form.isConnected) return;
      if (!result?.token) throw Error('服务器未返回影视登录令牌');
      password.value = '';
      $('#nasAccessCode').value = '';
      commitNasSession(session, result.token, username);
      committed = true;
      await route('home');
    } catch (error) {
      if (form.isConnected) fail(error);
    } finally {
      if (candidate && !committed) {
        candidate.cancelSubscription?.();
        serviceCall('discardConnection', { session: candidate.session }).catch(() => {});
      }
      if (button.isConnected) {
        button.disabled = false;
        delete form.dataset.connecting;
      }
    }
  };
};
const connectionBeforeSessions = connectionChanged;
connectionChanged = function (username) {
  clearNasClientSessions();
  relaySubscription?.cancel();
  relaySubscription = null;
  relayConfig = null;
  relayIdentity = '';
  relayPending = null;
  serviceCall('releaseConnections', { keep: nasLoginCandidate?.session || '' }).catch(() => {});
  return connectionBeforeSessions(username);
};
const forgetBeforeSessions = forgetConnection;
forgetConnection = function () {
  clearNasClientSessions();
  return forgetBeforeSessions();
};
if (!state.token) login();
if (typeof wireCertificateSettings === 'function') wireCertificateSettings();
