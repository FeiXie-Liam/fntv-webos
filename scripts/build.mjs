import { rm, mkdir, readFile, writeFile } from 'node:fs/promises';
import { at, json, files, copy, hash, run, cli, verifyVendors } from './lib/project.mjs';

const pkg = await json('package.json');
const app = await json('apps/tv/appinfo.json');
if (app.version !== pkg.version) throw Error('package.json 与 appinfo.json 版本不一致');
const vendor = await verifyVendors();
await rm(at('build'), { recursive: true, force: true });
await rm(at('dist'), { recursive: true, force: true });
await mkdir(at('dist'), { recursive: true });
for (const [source, target] of [
  ['apps/tv', 'build/tv'],
  ['services/media', 'build/service'],
]) {
  for (const file of await files(source)) await copy(file, target + file.slice(source.length));
}
for (const entry of vendor.files) await copy(entry.source, entry.target);
await copy('LICENSE', 'build/tv/LICENSE');
console.log(cli('package', ['build/tv', 'build/service', '--no-minify', '-o', 'dist']));
const filename = `${app.id}_${app.version}_all.ipk`;
const ipk = await readFile(at(`dist/${filename}`));
const sourceFiles = [
  ...(await files('apps')),
  ...(await files('services')),
  ...(await files('packages')),
  ...(await files('third_party')),
  ...(await files('scripts')),
  ...(await files('config')),
];
const manifest = {
  version: app.version,
  appId: app.id,
  serviceId: 'org.fntv.webos.service',
  gitCommit: run('git', ['rev-parse', 'HEAD']),
  dirty: run('git', ['status', '--porcelain']).length > 0,
  node: process.version,
  cliVersion: '3.2.6',
  filename,
  sha256: hash(ipk),
  sources: await Promise.all(
    sourceFiles.map(async (path) => ({ path, sha256: hash(await readFile(at(path))) })),
  ),
};
await writeFile(at('dist/build-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
await writeFile(
  at('dist/SHA256SUMS'),
  `${hash(ipk)}  ${filename}\n${hash(await readFile(at('dist/build-manifest.json')))}  build-manifest.json\n`,
);
console.log(`已生成 dist/${filename}`);
