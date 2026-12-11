import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { at, json, hash } from './lib/project.mjs';
import { ipkFiles } from './lib/ipk.mjs';
const record = await json('docs/baseline-v0.5.0.json');
const bytes = await readFile(at(record.publicBaseline.filename));
assert.equal(hash(bytes), record.publicBaseline.sha256, '基线安装包已改变或尚未拉取 Git LFS');
const payload = ipkFiles(bytes);
for (const file of record.files) {
  const key = file.path
    .replace('apps/tv/', 'usr/palm/applications/com.local.fntv/')
    .replace('services/media/', 'usr/palm/services/com.local.fntv.service/');
  assert.ok(payload.has(key), `基线缺少 ${key}`);
  assert.equal(hash(payload.get(key)), file.sha256, `基线内容不一致：${key}`);
}
const generated = 'usr/palm/packages/com.local.fntv/packageinfo.json';
const packageInfo = JSON.parse(payload.get(generated));
assert.equal(packageInfo.id, 'com.local.fntv');
assert.equal(packageInfo.version, record.version);
assert.equal(payload.size, record.files.length + 1, '基线包含未登记文件');
console.log(`0.5.0 基线及 ${payload.size} 个文件校验通过`);
