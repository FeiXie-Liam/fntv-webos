# 飞牛影视 · LG webOS 客户端

<img src="assets/branding/icon-master.png" width="112" alt="FNTV 电视图标">

[![Release](https://img.shields.io/github/v/release/FeiXie-Liam/fntv-webos)](https://github.com/FeiXie-Liam/fntv-webos/releases)
[![CI](https://github.com/FeiXie-Liam/fntv-webos/actions/workflows/ci.yml/badge.svg)](https://github.com/FeiXie-Liam/fntv-webos/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

面向 LG webOS 电视与飞牛 NAS（fnOS）用户的非官方飞牛影视客户端。使用电视遥控器即可浏览飞牛影视媒体库，并在电视本地直接播放视频与兼容音轨。

客户端界面与电视本地播放转发服务打包在同一个 `.ipk` 安装包中，**无需在飞牛 NAS 上额外安装插件、部署 Docker 或开启 SSH**。

> [!NOTE]
> 本项目为社区开源项目，与飞牛（fnOS）、FNTV 及 LG 官方均无隶属关系。自有代码采用 [MIT 许可证](LICENSE)，内置第三方组件保留其各自开源协议，详见 [第三方组件说明](THIRD_PARTY_NOTICES.md)。

---

## 核心特性

- **完整媒体库体验**：媒体库按电视剧展示，播放记录与首页继续观看按剧聚合并续播上次观看的一集；支持分类浏览、全局搜索、收藏夹、多季切换、分集缩略图以及每 30 集自动分组（适配长篇剧集）。
- **电视遥控器原生交互**：针对 LG 电视方向键、确认键、返回键及媒体快捷键优化焦点导航；播放控制栏支持自动隐藏，隐栏状态下左右键可直接快进/快退。
- **原画硬解与 HDR 信息**：使用电视本地原码流分段与 LG 原生 MSE 硬解，保留原视频编码和颜色配置，不触发 NAS 视频转码；HDR10 已实测，其他 HDR 格式需补充验证。
- **电视本地兼容音频解码**：内置基于 FFmpeg WASM 的本地音频解码引擎与电视本地转发服务，支持在电视内解码 DTS / TrueHD 兼容音轨（输出立体声 PCM）并与画面同步。
- **可选软件视频解码**：按电视 WebCodecs 能力探测最高 4K SDR，性能不足时提示并恢复硬解；HDR 保持原生硬解。
- **字幕与倍速控制**：支持外挂及内嵌文本字幕（SRT / ASS），支持字幕字号与时间偏移调节；SDR 与 HDR 共用 0.5×–2× 倍速菜单并保持音高，测速不会自动改回 1×。
- **隐私安全**：仓库与安装包均不内置任何服务器地址或账号信息；密码不持久化保存，登录令牌仅保存在电视本地存储。

---

## 兼容性与已知限制

| 项目           | 当前状态与说明                                                                                |
| -------------- | --------------------------------------------------------------------------------------------- |
| **已实测设备** | LG OLED42C5 / webOS SDK 10.2（其他 LG webOS 机型欢迎社区测试反馈）                            |
| **HDR 播放**   | 原生 MSE 硬解与倍速；已实测 HDR10 的 1× / 1.25× 音画和 HDR 图像模式，其他格式与速率需逐片验证 |
| **兼容音频**   | 支持 DTS / TrueHD 在电视内解码为 48 kHz 立体声 PCM；暂不支持 Atmos 或多声道位流直通           |
| **字幕支持**   | 支持外挂与内嵌文本字幕（SRT / ASS）；暂不支持 PGS 等位图字幕                                  |
| **软件解码**   | 最高 4K SDR 的运行时能力探测，不保证所有机型与片源均能流畅软件解码                            |

更多细节请查阅 [已知问题](docs/已知问题.md)。

---

## 下载与安装到 LG 电视

### 准备工作

1. 在 LG 电视应用商店安装并打开 **Developer Mode（开发者模式）**，登录 LG 开发者账号。
2. 在电视端开启 **Dev Mode Status** 与 **Key Server**，按系统提示重启电视。
3. 在电脑安装 [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop)，确保电脑、LG 电视与飞牛 NAS 处于同一可互访网络中，并在 Dev Manager 中完成电视配对连接。

### 安装步骤

1. 前往本项目的 [GitHub Releases](https://github.com/FeiXie-Liam/fntv-webos/releases) 页面，下载最新版本的 `.ipk` 安装包（例如 `com.local.fntv_0.6.1_all.ipk`）。
   - 可选：下载同页附带的 `SHA256SUMS` 校验安装包完整性。
2. 打开 **webOS Dev Manager**，选择已连接的电视，点击安装并选中下载的 `.ipk` 文件（已有旧版本时可直接覆盖安装升级）。
3. 安装完成后，在 LG 电视应用列表打开 **FNTV 电视**。
4. 首次使用时输入你自己的飞牛影视服务器地址（例如 `http://nas.example.test:5666`，无需手动添加 `/v`）、用户名与密码即可登录使用。

> [!TIP]
> LG 开发者模式存在有效期限制，请定期在电视端续期；若到期未续期，系统可能会自动清理侧载应用。

---

## 使用说明（遥控器操作）

### 媒体库浏览

- **方向键**：在顶部导航、海报卡片、筛选条件及剧集分组之间移动焦点。
- **确认键（OK）**：进入影片详情、打开目录或开始播放。
- **返回键（Back）**：返回上一页面或退出当前弹窗。

### 播放器操作

| 场景             | 按键                       | 功能                                                                              |
| ---------------- | -------------------------- | --------------------------------------------------------------------------------- |
| **控制栏隐藏时** | `左 / 右` 或 `快退 / 快进` | 每次 15 秒；长按持续累加预览位置，松手后跳转                                      |
| **控制栏隐藏时** | `确认 / 上 / 下`           | 唤出播放控制栏并定位焦点                                                          |
| **控制栏隐藏时** | `播放 / 暂停`              | 直接继续播放或暂停                                                                |
| **控制栏隐藏时** | `停止`                     | 直接退出播放并返回详情页                                                          |
| **控制栏隐藏时** | `返回`                     | 弹出退出播放确认框                                                                |
| **控制栏显示时** | `方向键`                   | 切换控制栏按钮（暂停/播放、上下集、选集、跳转时间、字幕、音轨、倍速、解码方式等） |
| **控制栏显示时** | `返回`                     | 隐藏控制栏（或在子菜单中关闭当前菜单）                                            |

---

## 版本更新说明

每个正式版本均会在 GitHub Releases 附带完整安装文件与变更详情：

- 浏览所有发布版本与 `.ipk` 下载：[GitHub Releases](https://github.com/FeiXie-Liam/fntv-webos/releases)
- 查看各版本详细更新说明文件：[docs/releases/](docs/releases/)
- 查看版本变更总览：[CHANGELOG.md](CHANGELOG.md)

---

## 本地开发与自行构建

### 环境要求

- **Node.js**：24.x
- **包管理器**：pnpm `11.25.0`
- **版本控制**：Git 与 Git LFS（用于拉取预编译 WASM 与第三方源码归档）

### 快速开始

```sh
git clone https://github.com/FeiXie-Liam/fntv-webos.git
cd fntv-webos
git lfs install
git lfs pull
corepack enable
corepack prepare pnpm@11.25.0 --activate
pnpm install --frozen-lockfile
```

### 常用命令

```sh
# 运行格式检查、ESLint、单元测试与工程结构校验
pnpm check

# 打包生成 dist/*.ipk、SHA256SUMS 与 build-manifest.json
pnpm build

# 校验生成的 IPK 包内文件与完整性
pnpm verify:artifacts

# 安装与启动到已通过 ares-setup-device 配置的电视设备
pnpm device:install <设备名>
pnpm device:launch <设备名>
```

### 目录结构

| 路径                          | 用途                                                       |
| ----------------------------- | ---------------------------------------------------------- |
| `apps/tv`                     | webOS 前端应用（界面、播放器、字幕、音轨与遥控器交互）     |
| `services/media`              | 随 IPK 一同安装的电视本地鉴权转发与 Matroska 读取服务      |
| `packages/audio-decoder`      | FFmpeg 音频解码 WASM 的绑定源码、构建脚本与预编译产物      |
| `third_party`                 | 第三方库、许可证文本及对应上游源码归档                     |
| `config/vendor-manifest.json` | 第三方依赖的来源、版本、许可证、SHA-256 校验与打包路径清单 |
| `scripts`                     | 打包、校验及设备部署脚本                                   |
| `test`                        | 自动化单元测试与界面回归测试                               |
| `docs`                        | 架构、开发、测试、发布流程及各版本说明文档                 |

---

## 相关文档与反馈

- **项目文档**：[开发指南](docs/开发指南.md) · [架构说明](docs/架构说明.md) · [测试说明](docs/测试说明.md) · [已知问题](docs/已知问题.md) · [发布流程](docs/发布流程.md) · [工程实践依据](docs/工程实践依据.md)
- **社区协作**：[参与贡献](CONTRIBUTING.md) · [获取帮助](SUPPORT.md) · [安全政策](SECURITY.md) · [行为准则](CODE_OF_CONDUCT.md)

遇到问题或有功能建议时，请通过 [GitHub Issues](https://github.com/FeiXie-Liam/fntv-webos/issues) 提交中文反馈（提交日志前请务必清除服务器地址、令牌与账号等敏感信息）。

---

## 开源协议

- 本项目自有代码采用 [MIT License](LICENSE) 开源。
- 第三方组件及其对应上游源码和许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 与 [apps/tv/THIRD_PARTY_NOTICES.md](apps/tv/THIRD_PARTY_NOTICES.md)。
