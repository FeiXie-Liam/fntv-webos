# 飞牛影视 · LG webOS 客户端

面向中国大陆 LG 电视与飞牛 NAS（fnOS）用户的非官方客户端，使用遥控器浏览飞牛影视媒体库，并在电视本地播放。客户端及本地播放服务随 IPK 一起安装，无需额外部署 NAS 插件或 Docker 服务。

本项目与飞牛、FNTV 和 LG 无隶属关系。自有代码采用 MIT 许可证，第三方组件保留各自许可证。

## 当前版本

Git 保留 **0.5.0** 回退基线；当前修复版为 **0.5.5**，改进电视本地兼容音频、4K SDR 倍速和连续快进快退。版本差异见 [变更记录](CHANGELOG.md)。

公开源码移除了开发设备专用的默认服务器地址，首次使用时请填写自己的飞牛影视地址。账户密码、登录令牌、电视 SSH 密钥、Android 安装包及私人影片均不纳入仓库。

原始 0.5.0 安装包在本机工作区单独保留；校验值及公开基线的来源见 [版本基线记录](docs/baseline-v0.5.0.json)。

## 已有功能与限制

- 媒体库、搜索、播放记录、收藏、选季、分集缩略图和每 30 集分组。
- 上一集、下一集、字幕、音轨及倍速菜单，针对遥控器导航优化。
- LG 原生视频播放，以及电视内的 DTS/TrueHD 兼容音频解码。
- 按电视实际能力探测 SDR H.264、HEVC、VP9、AV1 的软件解码，分辨率最高为 4K；性能不足时明确提示并恢复硬解。

HDR 当前固定为 1×；兼容音频输出立体声 PCM，不提供 DTS/TrueHD/Atmos 位流直通。0.5.2 在当前电视上已确认改善 HDR 起播音画同步，**尚未保证所有片源在 500 ms 内音画同步起播或跳转**。当前实机验证范围为 LG OLED42C5 / webOS SDK 10.2，不能据此保证所有 LG 型号和片源均兼容。

## 安装到 LG 电视

1. 在 LG 电视安装并打开 Developer Mode（开发者模式），使用 LG 开发者账户登录，开启开发者模式与 Key Server，按提示重启。
2. 让电脑、电视与飞牛 NAS 位于可互访的网络中。在 [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop) 中添加电视，输入电视地址和开发者模式显示的配对信息。
3. 从本项目 Releases 下载 `.ipk`，使用 Dev Manager 的安装按钮选择该文件。若自行构建，安装 `dist` 下的 IPK。
4. 在电视打开“FNTV 电视”，填写自己的飞牛影视服务器地址、用户名与密码。例如 `http://nas.example.test:5666`；应用会自动按服务根地址连接，不必填写 `/v`。
5. 使用方向键选择、确认键进入、返回键返回。开发者模式有有效期，请按 LG 提示续期；到期可能移除侧载应用。

播放控件隐藏时，长按左右键可连续预览目标进度，松手后跳转。测速校验不会自动把选择的倍速改回 1×。

无需在 NAS 上额外启用 SSH 或安装转码服务。密码不持久保存，登录令牌保存在电视；退出账户可清除。

## 开发与贡献

使用 Node.js 24、pnpm 11.25.0 与 Git LFS。完整步骤见 [开发指南](docs/开发指南.md)，贡献方式见 [CONTRIBUTING.md](CONTRIBUTING.md)。

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm verify:baseline
pnpm build
pnpm verify:artifacts
```

交付目录 `dist` 包含安装包、SHA-256 校验文件和构建记录。0.5.0 回退包由 Git LFS 保存在 `artifacts/baseline`。第三方组件、源码归档和许可证见 [第三方说明](THIRD_PARTY_NOTICES.md)。

更多信息：[架构说明](docs/架构说明.md) · [测试说明](docs/测试说明.md) · [已知问题](docs/已知问题.md) · [发布流程](docs/发布流程.md) · [工程实践依据](docs/工程实践依据.md) · [获取帮助](SUPPORT.md)。
