import { createHash } from 'node:crypto';
import { readFile, readdir, mkdir, copyFile } from 'node:fs/promises';
import { resolve, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

export const root = fileURLToPath(new URL('../../', import.meta.url));
export const at = (path) => resolve(root, path);
export const json = async (path) => JSON.parse(await readFile(at(path), 'utf8'));
export const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
export async function files(path) {
  const out = [];
  for (const entry of await readdir(at(path), { withFileTypes: true })) {
    const name = `${path}/${entry.name}`;
    if (entry.isDirectory()) out.push(...(await files(name)));
    else out.push(name);
  }
  return out.sort();
}
export async function copy(source, target) {
  await mkdir(dirname(at(target)), { recursive: true });
  await copyFile(at(source), at(target));
}
export function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(`${command} 失败：${result.stderr || result.stdout}`);
  return result.stdout.trim();
}
export function cli(name, args) {
  return run(process.execPath, [at(`node_modules/@webos-tools/cli/bin/ares-${name}.js`), ...args]);
}
export async function verifyVendors() {
  const manifest = await json('config/vendor-manifest.json');
  for (const entry of manifest.files) {
    const actual = hash(await readFile(at(entry.source)));
    if (actual !== entry.sha256)
      throw Error(`第三方文件校验失败，请确认 Git LFS 已拉取：${entry.source}`);
    if (
      !entry.target.startsWith('build/tv/') ||
      relative(at('build/tv'), at(entry.target)).startsWith('..')
    ) {
      throw Error(`非法构建路径：${entry.target}`);
    }
  }
  return manifest;
}
