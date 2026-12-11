import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { at, json, hash, files } from './lib/project.mjs';
import { ipkFiles } from './lib/ipk.mjs';
const manifest = await json('dist/build-manifest.json');
assert.match(manifest.filename, /^org\.fntv\.webos_\d+\.\d+\.\d+_all\.ipk$/);
const bytes = await readFile(at(`dist/${manifest.filename}`));
assert.equal(hash(bytes), manifest.sha256);
for (const line of (await readFile(at('dist/SHA256SUMS'), 'utf8')).trim().split('\n')) {
  const [digest, filename] = line.split('  ');
  assert.ok([manifest.filename, 'build-manifest.json'].includes(filename));
  assert.equal(hash(await readFile(at(`dist/${filename}`))), digest);
}
const payload = ipkFiles(bytes);
for (const [folder, prefix] of [
  ['build/tv', 'usr/palm/applications/org.fntv.webos/'],
  ['build/service', 'usr/palm/services/org.fntv.webos.service/'],
]) {
  for (const path of await files(folder)) {
    const key = prefix + path.slice(folder.length + 1);
    assert.ok(payload.has(key), `安装包缺少 ${key}`);
    assert.equal(
      hash(payload.get(key)),
      hash(await readFile(at(path))),
      `安装包字节不一致：${key}`,
    );
  }
}
const prefix = 'usr/palm/applications/org.fntv.webos/';
const app = JSON.parse(payload.get(prefix + 'appinfo.json'));
assert.equal(app.id, manifest.appId);
assert.equal(app.version, manifest.version);
const service = JSON.parse(payload.get('usr/palm/services/org.fntv.webos.service/services.json'));
assert.equal(service.id, manifest.serviceId);
for (const key of payload.keys())
  assert.ok(
    !/(?:^|\/)(?:work|outputs|\.git|node_modules|\.env)(?:\/|$)|\.(?:pem|key)$/.test(key),
    `安装包包含私密文件：${key}`,
  );
const html = payload.get(prefix + 'index.html').toString();
for (const [, path] of html.matchAll(/(?:src|href)="([^"#]+)"/g))
  assert.ok(payload.has(prefix + path), `HTML 资源缺失：${path}`);
console.log(`安装包校验通过：${manifest.filename}（${payload.size} 个文件）`);
