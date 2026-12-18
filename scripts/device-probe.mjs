import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { at, hash } from './lib/project.mjs';
const [device, action = 'run'] = process.argv.slice(2);
if (!device || !['run', 'read'].includes(action))
  throw Error('用法：node scripts/device-probe.mjs <已配置的电视名> [run|read]');
const proxyText = process.env.HTTPS_PROXY || process.env.HTTP_PROXY || process.env.ALL_PROXY;
if (!proxyText) throw Error('真机命令要求 HTTP(S) 代理，请先设置 HTTPS_PROXY / HTTP_PROXY');
const proxy = new URL(proxyText);
if (!['http:', 'https:'].includes(proxy.protocol))
  throw Error('真机 SSH 隧道需要 HTTP(S) CONNECT 代理');
const configRoot = process.env.APPDATA || process.env.HOME || process.env.USERPROFILE;
const devices = JSON.parse(
  await readFile(join(configRoot, '.webos/tv/novacom-devices.json'), 'utf8'),
);
const target = devices.find((entry) => entry.name === device);
if (!target) throw Error('未找到指定的 webOS CLI 设备配置');
const keyRoot = process.env.HOME || process.env.USERPROFILE;
const privateKey =
  typeof target.privateKey === 'object'
    ? await readFile(join(keyRoot, '.ssh', target.privateKey.openSsh))
    : typeof target.privateKey === 'string'
      ? Buffer.from(target.privateKey, 'base64')
      : undefined;
const { Client } = createRequire(
  realpathSync(at('node_modules/@webos-tools/cli/lib/base/novacom.js')),
)('ssh2');
function connect() {
  return new Promise((resolve, reject) => {
    const transport = proxy.protocol === 'https:' ? https : http;
    // The only TCP destination opened by this helper is the explicitly selected proxy.
    const request = transport.request({
      hostname: proxy.hostname,
      port: proxy.port || (proxy.protocol === 'https:' ? 443 : 80),
      method: 'CONNECT',
      path: target.host + ':' + target.port,
      agent: new transport.Agent({ proxyEnv: {} }),
      headers:
        proxy.username || proxy.password
          ? {
              'Proxy-Authorization':
                'Basic ' +
                Buffer.from(
                  decodeURIComponent(proxy.username) + ':' + decodeURIComponent(proxy.password),
                ).toString('base64'),
            }
          : {},
    });
    request.once('error', reject);
    request.setTimeout(10000, () => request.destroy(Error('代理 CONNECT 超时')));
    request.once('connect', (response, socket, head) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        reject(Error('代理拒绝 CONNECT，HTTP ' + response.statusCode));
        return;
      }
      if (head.length) socket.unshift(head);
      const client = new Client();
      client.once('ready', () => resolve(client));
      client.on('error', reject);
      client.connect({
        sock: socket,
        username: target.username,
        privateKey,
        password: target.password,
        passphrase: target.passphrase,
        readyTimeout: 10000,
        algorithms: {
          kex: [
            'diffie-hellman-group1-sha1',
            'ecdh-sha2-nistp256',
            'ecdh-sha2-nistp384',
            'ecdh-sha2-nistp521',
            'diffie-hellman-group14-sha1',
          ],
        },
      });
    });
    request.end();
  });
}
function run(client, command, timeout = 15000, finished) {
  return new Promise((resolve, reject) => {
    client.exec(command, (error, stream) => {
      if (error) return reject(error);
      let output = '',
        settled = false;
      const end = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        stream.close();
        if (error) reject(error);
        else resolve(output.trim());
      };
      const timer = setTimeout(() => end(Error('电视命令超时')), timeout);
      stream.on('data', (chunk) => {
        output += chunk;
        if (output.length > 1024 * 1024) end(Error('电视命令响应过大'));
        else if (finished?.(output)) end();
      });
      stream.stderr.on('data', (chunk) => (output += chunk));
      stream.on('error', end);
      stream.on('close', (code) => end(code ? Error('电视命令退出码 ' + code) : null));
    });
  });
}
const id = 'org.fntv.webos.verify';
const luna = (uri, parameters, subscribe = false) =>
  'luna-send-pub ' +
  (subscribe ? '-i' : '-n 1') +
  ' ' +
  uri +
  " '" +
  JSON.stringify(parameters) +
  "'";
async function main() {
  const client = await connect();
  let launched = false;
  try {
    if (action === 'read') {
      const report = JSON.parse(await run(client, 'cat /tmp/fntv-webos-verify-result.json'));
      await writeFile(at('work/device-probe/result.json'), JSON.stringify(report, null, 2));
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    const manifest = JSON.parse(
      await readFile(at('work/device-probe/probe-manifest.json'), 'utf8'),
    );
    assert.equal(manifest.appId, id);
    assert.equal(manifest.syntheticOnly, true);
    assert.equal(
      hash(await readFile(at('dist/build-manifest.json'))),
      manifest.buildManifestSha256,
      '正式包已更新，请重新构建验证包',
    );
    for (const path of ['scripts/build-device-probe.mjs', 'scripts/device-probe-client.mjs']) {
      assert.equal(
        hash(await readFile(at(path))),
        manifest.probeSources?.find((item) => item.path === path)?.sha256,
        '验证脚本已变化，请重新构建验证包',
      );
    }
    assert.equal(manifest.filename, id + '_0.0.1_all.ipk');
    const local = at('work/device-probe/' + manifest.filename);
    assert.equal(hash(await readFile(local)), manifest.sha256);
    const remote = '/media/developer/temp/' + manifest.filename;
    await run(client, 'mkdir -p /media/developer/temp');
    const sftp = await new Promise((resolve, reject) =>
      client.sftp((error, value) => (error ? reject(error) : resolve(value))),
    );
    try {
      let progress = -1;
      await new Promise((resolve, reject) =>
        sftp.fastPut(
          local,
          remote,
          {
            concurrency: 16,
            step(total, chunk, size) {
              const percent = Math.floor((total / size) * 5) * 20;
              if (percent !== progress) {
                progress = percent;
                console.log('验证包传输 ' + percent + '%');
              }
            },
          },
          (error) => (error ? reject(error) : resolve()),
        ),
      );
    } finally {
      sftp.end();
    }
    assert.ok(
      (await run(client, 'sha256sum ' + remote)).startsWith(manifest.sha256),
      '电视包哈希不一致',
    );
    const installed = await run(
      client,
      luna(
        'luna://com.webos.appInstallService/dev/install',
        { id, ipkUrl: remote, subscribe: true },
        true,
      ),
      60000,
      (text) => /"state"\s*:\s*"(?:installed|SUCCESS)"/i.test(text) || /FAILED/i.test(text),
    );
    await writeFile(at('work/device-probe/install-result.log'), installed);
    assert.ok(
      !/FAILED/i.test(installed),
      '验证包安装失败，见 work/device-probe/install-result.log',
    );
    console.log('独立验证应用安装完成，包哈希一致');
    const started = Date.now();
    const response = JSON.parse(
      await run(client, luna('luna://com.webos.applicationManager/launch', { id })),
    );
    assert.equal(response.returnValue, true, '验证应用未启动');
    launched = true;
    let previous = '',
      finalReport;
    const deadline = Date.now() + 450000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      let report;
      try {
        report = JSON.parse(await run(client, 'cat /tmp/fntv-webos-verify-result.json', 4000));
      } catch {
        continue;
      }
      if (!report.startedAt || Date.parse(report.startedAt) < started - 1000) continue;
      const status = report.state + ':' + (report.checks?.length || 0);
      if (status !== previous) {
        previous = status;
        console.log(
          JSON.stringify({
            state: report.state,
            checks: report.checks?.map(({ name, pass, error }) => ({ name, pass, error })),
          }),
        );
      }
      await writeFile(at('work/device-probe/result.json'), JSON.stringify(report, null, 2));
      if (report.state === 'complete' || report.state === 'fatal') {
        finalReport = report;
        break;
      }
    }
    assert.ok(finalReport, '电视未在时限内完成报告，已保留最新进度');
    assert.equal(finalReport.state, 'complete', '真机验证中断，见 result.json');
    assert.ok(
      finalReport.checks.every((check) => check.pass),
      '部分检查未通过，见 work/device-probe/result.json',
    );
    console.log('真机报告已保存：work/device-probe/result.json');
  } finally {
    if (launched) {
      await run(client, luna('luna://com.webos.applicationManager/dev/closeByAppId', { id })).catch(
        () => {},
      );
    }
    client.end();
  }
}
await main().catch((error) => {
  const message = String(error.message || error).replaceAll(
    String(target.host),
    '[configured device]',
  );
  console.error(message);
  process.exitCode = 1;
});
