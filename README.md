<div align="center">
  <p>
    <img src="assets/branding/icon-master.png" width="112" alt="FNTV 电视图标" />
  </p>
  <h1>飞牛影视 · LG webOS 客户端</h1>
  <p>
    <strong>面向 LG webOS 电视与飞牛 NAS（fnOS）用户的非官方飞牛影视大屏客户端</strong><br />
    告别外接盒子与重复刮削 · 同步飞牛播放记录 · 4K HDR 原画硬解与倍速 · 电视本地 DTS / TrueHD 解码
  </p>
  <p>
    <a href="https://github.com/FeiXie-Liam/fntv-webos/releases"><img src="https://img.shields.io/github/v/release/FeiXie-Liam/fntv-webos?label=Release" alt="Release" /></a>
    <a href="https://github.com/FeiXie-Liam/fntv-webos/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/FeiXie-Liam/fntv-webos/ci.yml?branch=main&label=CI" alt="CI" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
    <img src="https://img.shields.io/badge/Platform-LG%20webOS-A50034" alt="Platform: LG webOS" />
    <img src="https://img.shields.io/badge/NAS%20部署-无需插件%20%2F%20Docker-success" alt="无需 NAS 插件或 Docker" />
  </p>
  <p>
    <a href="#界面预览">界面预览</a> ·
    <a href="#为什么选择本项目">为什么选择本项目</a> ·
    <a href="#核心特性">核心特性</a> ·
    <a href="#工作原理">工作原理</a> ·
    <a href="#能力支持与已知限制">能力支持与已知限制</a> ·
    <a href="#快速安装">快速安装</a> ·
    <a href="#遥控器操作">遥控器操作</a> ·
    <a href="#常见问题">常见问题</a> ·
    <a href="#本地开发与构建">本地开发与构建</a> ·
    <a href="#写在最后与赞赏支持">赞赏支持</a>
  </p>
</div>

> [!NOTE]
> 本项目为社区开源项目，与飞牛（fnOS）、FNTV 及 LG 官方均无隶属关系。自有代码采用 [MIT 许可证](LICENSE)，内置第三方组件保留其各自开源协议，详见 [第三方组件说明](THIRD_PARTY_NOTICES.md)。

---

## 界面预览

> 以下截图均采集自 **LG OLED42C5 / webOS 10.2** 实机运行的 `v0.7.0` 界面（1920×1080 电视大屏视图，海报与元数据均直连读取自飞牛影视服务端）：

<p align="center">
  <img src="docs/images/screenshots/home.jpg" width="100%" alt="首页：影院级 Hero 焦点横幅、继续观看卡片与媒体库入口" />
  <br />
  <sub><b>影院级首页</b>：Hero 焦点横幅直达续播与详情 · 「继续观看」16:9 暗角叠层卡片带播放进度条 · 下方直达各媒体库入口</sub>
</p>

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/screenshots/library.jpg" width="100%" alt="媒体库：无边界海报墙与类型排序筛选" />
      <br />
      <sub><b>媒体库海报墙与筛选</b><br />支持按影片类型筛选与排序，文件夹集合外层折叠展示并可逐层下钻</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/screenshots/detail.jpg" width="100%" alt="详情页：全幅柔焦背板、规格徽章与多季分组选集" />
      <br />
      <sub><b>影片详情与多季选集</b><br />全幅柔焦背板、分辨率与 HDR 徽章、每 30 集自动分组及历史集快速定位</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/screenshots/player-hud.jpg" width="100%" alt="播放器 HUD：技术规格药丸、时间轴与 10 个遥控器快捷控制图标" />
      <br />
      <sub><b>影院级播放控制栏（HUD）</b><br />实时显示分辨率/编码/HDR/解码方式与倍速状态，支持隐栏方向键快进与连续预览</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/screenshots/player-panel.jpg" width="100%" alt="播放端交互抽屉：0.5x 至 2x 倍速选择面板" />
      <br />
      <sub><b>播放端右侧交互抽屉</b><br />全屏播放叠加半透明毛玻璃抽屉，支持 0.5×–2× 倍速、音轨、外挂/内嵌字幕及解码模式切换</sub>
    </td>
  </tr>
</table>

---

## 为什么选择本项目

飞牛官方 TV 端目前仅覆盖了 Android TV / Apple TV，**LG webOS 至今没有官方飞牛影视客户端**。很多 LG 电视用户要么被迫放弃飞牛影视生态、改用 Kodi / Jellyfin / Plex，要么只能拿电视自带浏览器或外接 PC 勉强凑合。

本项目正是为了解决 LG 电视用户在飞牛影视上的这些实际痛点：

| 常见方案                         | 真实使用痛点                                                                                                                                                    | 本项目如何解决                                                                                                                                                      |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **用 Kodi / Jellyfin / Plex**    | 无法直接使用飞牛影视已经做好的**刮削结果与海报墙**，不得不在 NAS 上另搭 Docker/服务端重复扫库；电视与手机、电脑之间的**播放记录、续播进度完全割裂**             | 直连飞牛影视原生服务，媒体库按电视剧展示、跨季播放记录按剧聚合续播，完整复用飞牛刮削结果、分类、收藏与多端断点续播，**无需在 NAS 上装插件、部署 Docker 或开启 SSH** |
| **电视浏览器 / PC 登录飞牛网页** | 浏览器内核解码受限，极易触发 **NAS 服务端强制转码**（低功耗 NAS 负载飙高、发热卡顿、画质受损）；非原生路径难以发挥 **LG 电视强大的画质优化与插帧（TruMotion）** | 通过电视本地原码流分段与 **LG 原生 MSE 硬解**直出原片，覆盖 4K SDR 与 HDR 原画及倍速，不触发 NAS 视频转码，充分释放 LG 电视硬件画质引擎与插帧能力                   |
| **额外买安卓盒子 / Apple TV**    | 增加硬件成本、多占一个 HDMI 接口，还要在两个遥控器之间来回切换                                                                                                  | 前端应用与本地转发服务打包在同一个 `.ipk` 安装包中，直接装进 LG 电视，一个原装遥控器即可完成全部选片与播控                                                          |
| **直接播 DTS / TrueHD 原盘音轨** | 不少 LG 电视固件本身不原生解码 DTS / TrueHD，直放无声或被迫触发服务端全流转码                                                                                   | 内置基于 FFmpeg WASM 的电视本地音频解码引擎，在电视内解码为 48 kHz 立体声 PCM 并与原画同步，高码率片源音视频共享读取缓存，不拖累 NAS                                |

---

## 核心特性

### 媒体库与大屏浏览

- **按剧聚合的媒体库与续播**：媒体库按电视剧展示（服务端筛选电影、电视剧、视频与目录，不再把季和单集混入海报列表），播放记录与首页继续观看跨季按剧聚合，点击即可续播最近观看的一集；选集或自动下一集后退出会自动更新原卡片续播目标并恢复焦点。
- **完整浏览与长剧集适配**：支持首页推荐、分类浏览、全局搜索、收藏夹、多季切换、分集缩略图以及每 30 集自动分组（适配百集以上长篇剧集）。
- **电视遥控器原生交互**：针对方向键、确认键、返回键及媒体快捷键优化焦点导航；播放控制栏支持自动隐藏，隐栏状态下短按左右键可直接快进/快退 15 秒，长按支持连续进度预览并在松手后单次提交跳转。

### 播放引擎、音轨与字幕

- **统一原码流硬解与 HDR 倍速**：H.264、HEVC、VP9、AV1 按电视实际支持情况使用电视本地原码流分段与 LG 原生 MSE 硬解，覆盖普通清晰度、4K SDR 与 HDR；保留原视频编码与颜色配置，不触发 NAS 视频转码（HDR10 已实测，Dolby Vision / HLG 等其他格式需补充验证）。
- **音高保持的统一倍速**：SDR 与 HDR 共用 `0.5×–2×` 倍速菜单并保持自然音高，保留用户选择、不因测速自动改回 `1×`。
- **电视本地兼容音频解码**：电视原生支持的音轨走原生路径；DTS / TrueHD 音轨由电视本地 FFmpeg WASM 并行预读并解码为 48 kHz 立体声 PCM，高码率片源音视频共用读取缓存。
- **可选软件视频解码**：可选 WebCodecs 软件视频解码按电视能力探测支持最高 **4K SDR**（H.264 / HEVC / VP9 / AV1），性能不足时提示并恢复硬解；HDR 保持原生硬解路径。
- **文本字幕控制**：支持外挂与内嵌文本字幕（SRT / ASS），支持字幕字号与时间偏移调节。

### 隐私与本地安全

- **无内置账号或服务端地址**：代码仓库与发布包均不包含任何私人服务器地址或凭据。
- **凭据最小化本地存储**：登录密码不持久化保存，登录令牌仅保存在电视本地存储。
- **回环隔离转发**：电视本地转发服务仅监听电视回环地址，并通过每次配置生成的随机访问密钥隔离媒体转发请求。

---

## 工作原理

客户端由电视前端应用（`apps/tv`）与随 `.ipk` 一同安装的电视本地服务（`services/media`）组成，全部运行在 LG 电视本地，无需外部中转机或额外 NAS 组件：

```mermaid
flowchart LR
  TV["电视界面与遥控器<br/>(apps/tv)"] --> NAS["用户自己的飞牛影视服务<br/>(fnOS)"]
  TV --> Relay["电视本地鉴权转发服务<br/>(services/media · 仅回环监听)"]
  Relay --> NAS
  Relay --> Segment["电视本地原码流分段<br/>(Mediabunny · 共享读取缓存)"]
  Segment --> Native["LG 原生 MSE 播放器<br/>(4K SDR / HDR 原画硬解与倍速)"]
  Relay --> Audio["电视内音频 WASM<br/>(FFmpeg · DTS / TrueHD 解码)"]
  Audio --> WebAudio["Web Audio<br/>(48 kHz 立体声 PCM 音画同步)"]
```

统一硬解路径通过 Mediabunny 读取压缩视频包，在电视本地按目标倍速调整时间戳并封装为 fMP4 交给 LG 原生 MSE 硬解，不重新编码视频，完整保留 HDR 颜色配置且不触发 NAS 视频转码；高码率片源下的兼容音轨与视频共用读取缓存，配合 FFmpeg WASM 在电视端独立解码并对齐时钟。更多实现细节见 [架构说明](docs/架构说明.md)。

---

## 能力支持与已知限制

| 能力项                  | 支持状态 | 说明与边界                                                                                                        |
| ----------------------- | -------- | ----------------------------------------------------------------------------------------------------------------- |
| **4K 原画 / HDR**       | ✅ 支持  | 电视本地原码流分段 + LG 原生 MSE 硬解，保留原编码与颜色配置，不触发 NAS 视频转码；已实测 HDR10，DV / HLG 需补测   |
| **原生支持音轨**        | ✅ 支持  | 电视固件原生支持的音轨走原生播放路径                                                                              |
| **DTS / TrueHD**        | ⚠️ 兼容  | 在电视内解码为 48 kHz 立体声 PCM 并与画面同步；暂不支持 Atmos 或多声道位流直通                                    |
| **外挂与内嵌字幕**      | ⚠️ 部分  | 支持外挂及内嵌 SRT / ASS 文本字幕与字号/偏移调节；暂不支持 PGS 等位图字幕                                         |
| **倍速播放（SDR/HDR）** | ⚠️ 开放  | SDR 与 HDR 共用 `0.5×–2×` 菜单并保持音高；已实测 4K SDR 及 HDR10 `1× / 1.25×`，高码率倍速吞吐依赖局域网与电视性能 |
| **WebCodecs 软解**      | ⚠️ 可选  | 按电视 WebCodecs 能力探测最高 4K SDR（H.264 / HEVC / VP9 / AV1），性能不足提示并恢复硬解；不保证所有 4K 软解流畅  |
| **实机验证设备覆盖**    | ℹ️ 持续  | 已在 **LG OLED42C5 / webOS SDK 10.2** 实测验证；其他 LG webOS 机型与旧版 webOS 欢迎社区反馈                       |

更多边界情况与当前局限请查阅 [已知问题](docs/已知问题.md)。

---

## 快速安装

### 前提条件

- 一台 LG webOS 智能电视与已部署飞牛影视的飞牛 NAS（确保电视、电脑与 NAS 位于同一可互访网络中）。
- 一台电脑，并安装 [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop)。

### 第一步：开启电视开发者模式

1. 在 LG 电视应用商店搜索并安装 **Developer Mode（开发者模式）**，打开应用并登录你的 LG 开发者账号。
2. 在应用内开启 **Dev Mode Status** 与 **Key Server**，并按电视提示重启电视。
3. 在电脑上打开 **webOS Dev Manager**，添加并完成与 LG 电视的配对连接。

### 第二步：下载并安装 `.ipk`

1. 前往本项目的 [GitHub Releases](https://github.com/FeiXie-Liam/fntv-webos/releases) 页面，下载最新版本的 `.ipk` 安装包（例如 `org.fntv.webos_0.7.1_all.ipk`）。
   - 可选：同时下载同页附带的 `SHA256SUMS` 核对文件完整性。
2. 在 **webOS Dev Manager** 中选择已连接的电视，点击安装并选中下载好的 `.ipk` 文件（已有旧版本时可直接覆盖安装升级）。

### 第三步：首次登录

1. 安装完成后，在 LG 电视应用列表中打开 **FNTV 电视**。
2. 输入你的飞牛影视服务器地址（支持 `http://` 或 `https://`，例如 `http://nas.example.test:5666`，**无需手动添加 `/v`**）、用户名与密码即可登录使用。

> [!TIP]
> LG 开发者模式存在有效期限制，请定期在电视端 **Developer Mode** 应用内续期；若到期未续期，webOS 系统可能会自动清理侧载应用。

<details>
<summary>进阶：通过命令行（webOS CLI）安装到已配对电视</summary>

如果你已在开发机配置好 `@webos-tools/cli`（或本项目开发环境），也可以直接使用命令安装与启动：

```sh
ares-setup-device
ares-install -d <设备名> org.fntv.webos_0.7.1_all.ipk
ares-launch -d <设备名> org.fntv.webos
```

</details>

---

## 遥控器操作

### 媒体库浏览

- **方向键**：在顶部导航、海报卡片、筛选条件及剧集分组之间移动焦点。
- **确认键（OK）**：进入影片详情、打开目录或开始播放。
- **返回键（Back）**：返回上一页面或退出当前弹窗。

### 播放器操作

| 控制栏状态   | 遥控器按键                 | 功能说明                                                                                           |
| ------------ | -------------------------- | -------------------------------------------------------------------------------------------------- |
| **隐藏状态** | `左 / 右` 或 `快退 / 快进` | 短按后退 / 前进 15 秒；长按持续累加连续进度预览，松手后单次提交跳转（预览中按确认/播放可立即提交） |
| **隐藏状态** | `确认 / 上 / 下`           | 唤出播放控制栏并定位焦点                                                                           |
| **隐藏状态** | `播放 / 暂停`              | 直接继续播放或暂停                                                                                 |
| **隐藏状态** | `停止`                     | 直接退出播放并返回影片详情页                                                                       |
| **隐藏状态** | `返回`                     | 弹出退出播放确认框                                                                                 |
| **显示状态** | `方向键`                   | 切换控制栏按钮（暂停/播放、上下集、选集、跳转时间、字幕、音轨、倍速、解码方式等）                  |
| **显示状态** | `返回`                     | 隐藏控制栏（或在子菜单中关闭当前菜单）                                                             |

---

## 常见问题

<details>
<summary>1. 需要在飞牛 NAS 上安装插件、部署 Docker 或开启 SSH 吗？</summary>

不需要。本项目的界面应用与电视本地转发服务已打包进同一个 `.ipk` 文件，全部运行在 LG 电视端，只需你已正常开启飞牛影视服务并输入服务器地址和账号即可使用。

</details>

<details>
<summary>2. 播放 DTS / TrueHD 音轨时，为什么没有 Atmos 或多声道位流直通？</summary>

webOS 浏览器音频与内置 FFmpeg WASM 兼容路径目前将 DTS / TrueHD 解码为 48 kHz 立体声 PCM 通过 Web Audio 输出，以优先保证电视直接出声与音画同步，暂不支持 Atmos 或多声道位流直通。电视原生支持的音轨仍会自动走 LG 原生媒体路径。

</details>

<details>
<summary>3. HDR 和 4K 片源是如何实现倍速播放的？为什么远距离跳转或高倍速可能稍慢？</summary>

通过电视本地原码流分段（Mediabunny 重封 fMP4）与 LG 原生 MSE 硬解实现 `0.5×–2×` 倍速（含音高保持），不触发 NAS 视频转码。当前在 LG OLED42C5 上已实测确认 4K SDR 与 HDR10 的 `1× / 1.25×`，Dolby Vision、HLG 及其他速率仍需更多片源与机型实测；未缓存位置的远距离跳转仍需网络读取与关键帧解码，高码率片源倍速播放也需要局域网带宽与电视解码吞吐满足（码率 × 倍速）。

</details>

<details>
<summary>4. 安装几天后，电视上的应用突然不见了怎么办？</summary>

这通常是 LG 电视 **Developer Mode（开发者模式）** 倒计时到期所致。请重新打开电视上的 Developer Mode 应用点击续期（Extend），再通过 webOS Dev Manager 重新安装一次 `.ipk` 即可。

</details>

<details>
<summary>5. 为什么部分蓝光原盘的内嵌字幕无法显示？</summary>

目前仅支持外挂与内嵌文本字幕（SRT / ASS），暂不支持 PGS 等图形/位图字幕；部分无索引或不规则封装的 Matroska 字幕也可能读取失败。

</details>

<details>
<summary>6. 我的 LG 电视型号不在实测列表里，可以使用吗？</summary>

可以安装试用。由于不同年份 webOS 版本与电视型号的原生解码能力存在差异，欢迎你在实际体验后通过 [GitHub Issues](https://github.com/FeiXie-Liam/fntv-webos/issues) 反馈电视型号、webOS 版本及具体片源的音视频编码表现。

</details>

---

## 版本与更新日志

每个正式版本均会在 GitHub Releases 附带完整安装文件与变更详情：

- 浏览所有发布版本与 `.ipk` 下载：[GitHub Releases](https://github.com/FeiXie-Liam/fntv-webos/releases)
- 查看各版本详细更新说明文件：[docs/releases/](docs/releases/)
- 查看版本变更总览：[CHANGELOG.md](CHANGELOG.md)

---

## 本地开发与构建

### 环境要求

- **Node.js**：`24.x`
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
| `assets/branding`             | 应用图标母版（`icon-master.png`）及电视启动器图标说明      |
| `third_party`                 | 第三方库、许可证文本及对应上游源码归档                     |
| `config/vendor-manifest.json` | 第三方依赖的来源、版本、许可证、SHA-256 校验与打包路径清单 |
| `scripts`                     | 打包、校验及设备部署脚本                                   |
| `test`                        | 自动化单元测试与界面回归测试                               |
| `docs`                        | 架构、开发、测试、发布流程及各版本说明文档                 |

---

## 相关文档与社区协作

- **项目文档**：[开发指南](docs/开发指南.md) · [架构说明](docs/架构说明.md) · [测试说明](docs/测试说明.md) · [已知问题](docs/已知问题.md) · [发布流程](docs/发布流程.md) · [工程实践依据](docs/工程实践依据.md)
- **社区协作**：[参与贡献](CONTRIBUTING.md) · [获取帮助](SUPPORT.md) · [安全政策](SECURITY.md) · [行为准则](CODE_OF_CONDUCT.md)

遇到问题或有功能建议时，欢迎通过 [GitHub Issues](https://github.com/FeiXie-Liam/fntv-webos/issues) 提交中文反馈（提交日志前请务必清除服务器地址、令牌与账号等敏感信息）。

---

## 开源协议

- 本项目自有代码采用 [MIT License](LICENSE) 开源。
- 第三方组件及其对应上游源码和许可证见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 与 [apps/tv/THIRD_PARTY_NOTICES.md](apps/tv/THIRD_PARTY_NOTICES.md)。

---

## 写在最后与赞赏支持

说实话，我并不是专业做音视频开发的，一开始对底层音视频技术和 LG webOS 开发几乎完全不懂。这个项目是我在业余时间借助 AI 一步步摸索做出来的——只因为自己同时用着 LG 电视和飞牛 NAS，实在想在电视上直接用飞牛影视，于是照着实机效果一遍遍试错、排查、调整，投入了不少时间和心血。

平心而论，这个项目现在还不算特别完善，细节和兼容性上也还有不少可以继续打磨的地方，欢迎同好一起在 Issue 或 PR 里交流改进。但作为一个完全不懂音视频技术的普通用户，我已经尽己所能把它做到了目前能做到的最好。

既然你已经看到了最后，如果这个不算完美的小项目刚好帮到了你，欢迎点个 **Star**，也欢迎通过下方收款码打赏支持一下。**不在钱多，在于认可**，你的每一份鼓励，都会让我更有动力继续维护和完善下去。

<div align="center">
<table>
  <tr>
    <td align="center">
      <img src="docs/images/sponsor-wechat.png" width="220" alt="微信赞赏收款码" /><br />
      <sub><strong>微信赞赏</strong></sub>
    </td>
    <td align="center">
      <img src="docs/images/sponsor-alipay.png" width="220" alt="支付宝赞赏收款码" /><br />
      <sub><strong>支付宝赞赏</strong></sub>
    </td>
  </tr>
</table>
</div>
