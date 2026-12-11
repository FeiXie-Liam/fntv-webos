import { cli, json } from './lib/project.mjs';
const [action, device] = process.argv.slice(2);
if (!device || !['install', 'launch'].includes(action))
  throw Error('用法：pnpm device:install <已配置的设备名> 或 pnpm device:launch <设备名>');
const app = await json('apps/tv/appinfo.json');
console.log(
  action === 'install'
    ? cli('install', ['-d', device, `dist/${app.id}_${app.version}_all.ipk`])
    : cli('launch', ['-d', device, app.id]),
);
