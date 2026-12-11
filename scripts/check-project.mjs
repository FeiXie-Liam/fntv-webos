import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { at, json, run, verifyVendors } from './lib/project.mjs';
const app = await json('apps/tv/appinfo.json'),
  pkg = await json('package.json');
assert.equal(app.version, pkg.version);
await verifyVendors();
const releaseNotesPath = `docs/releases/v${pkg.version}.md`;
let releaseNotes = '';
try {
  releaseNotes = await readFile(at(releaseNotesPath), 'utf8');
} catch {
  assert.fail(`缺少当前版本的更新说明文件：${releaseNotesPath}`);
}
assert.ok(releaseNotes.trim().length > 0, `版本更新说明文件不能为空：${releaseNotesPath}`);
const paths = run('git', ['ls-files', '--cached', '--others', '--exclude-standard']).split('\n');
for (const path of paths) {
  assert.ok(
    !/^(work|outputs|node_modules|dist|build)\//.test(path),
    `私有或生成目录不可提交：${path}`,
  );
  assert.ok(!/\.(pem|key|apk)$/.test(path), `不应发布：${path}`);
  if (/\.(js|mjs|json|md|ya?ml|html|css|txt)$/.test(path) && !path.startsWith('third_party/')) {
    const content = await readFile(at(path), 'utf8');
    assert.ok(
      !/https?:\/\/(?:192\.168\.|10\.\d+\.\d+\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(content),
      `移除私人设备地址：${path}`,
    );
    assert.ok(
      !/-----BEGIN (?:OPENSSH |RSA |EC )?PRIVATE KEY-----/.test(content),
      `发现私钥：${path}`,
    );
  }
}
console.log('工程结构、版本、第三方校验与基础隐私检查通过');
