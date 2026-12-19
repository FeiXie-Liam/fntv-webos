<div align="center">
  <p>
    <img src="assets/branding/icon-master.png" width="112" alt="FNTV 电视图标" />
  </p>
  <h1>飞牛影视 · LG webOS 客户端</h1>
  <p>
    <strong>面向 LG webOS 电视与飞牛 NAS（fnOS）用户的非官方飞牛影视大屏客户端</strong><br />
    复用飞牛媒体库 · 同步飞牛播放记录 · 4K HDR 原画硬解与倍速 · 电视本地 DTS / TrueHD 解码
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
    <a href="#近期优化">近期优化</a> ·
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

## 近期优化

详见 [v0.8.1 版本说明](docs/releases/v0.8.1.md)。

- **登录与续播**。登录页自动发现局域网服务器，支持 FN ID 和账号快捷切换。打开有进度的影片时默认续播，5 秒内可选择从头播放。
- **选片与起播**。详情页可预选版本、音轨和字幕。起播时复用刚读取的轨道列表，并行准备播放信息与媒体连接。字幕加载和上一部影片的进度回传不再阻塞起播。
- **播放与倍速**。根据电视能力、片源和倍速自动选择原生直放或 MSE 硬解。根据缓冲余量和重复读取情况调整预读，改善高码率影片的播放稳定性。修复部分 H.264 和 HEVC 影片倍速时持续掉帧的问题。
- **音频与字幕**。音视频共享读取缓存，按播放负载分批解码音频，改善高帧率影片倍速时的声音中断。修复同片其他版本的已授权外挂字幕无法选择的问题。
- **遥控操作**。新增章节跳转、快进关键帧预览和定时暂停。连续切速或跳转时保留最后一次选择和暂停状态。

详细改动见[更新日志](CHANGELOG.md)，实测数据见[真机验证记录](docs/真机验证.md)。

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
- **在线与 NAS 字幕**：支持按语言搜索、确认下载并使用、浏览 NAS 授权目录关联现有字幕、刷新轨道和显式提交同剧字幕任务；新字幕加载失败会保留原轨道。详见 [在线字幕](docs/在线字幕.md)，仍需真实 NAS 与 LG 真机验收。
- **ASS / SSA 原样排版**：新增 libass WASM Worker，保留字体、定位、移动、图形和卡拉 OK 等特效，支持 Matroska 内嵌字体与包内中日韩回退；提供文本兼容模式。详见 [ASS 字幕渲染](docs/ASS字幕渲染.md)。
- **PGS 位图字幕**：新增 Matroska 内嵌 PGS 与外挂 SUP 本地解码叠加，保留原字幕位置、颜色和透明度，支持字幕时间偏移、回退和画面适配；读取有内存上限，仍需完成 LG 真机验收。
- **观影偏好与辅助控制**：新增音轨/字幕语言偏好、字幕颜色/位置/背景、画面适配、遥控步长、按剧季片头片尾、睡眠定时和播放诊断；本地 PCM 音频支持 ±500 ms 同步微调。
- **影片章节**：新增 MKV / WebM、MP4 chpl 及 QuickTime 文本章节列表与遥控跳转，保留暂停状态；可选按明确章节名跳过片头片尾，手动回看与末集保留。元数据按需有界读取，不阻塞起播。详见 [影片章节](docs/影片章节.md)，仍需 LG 真机验收。
- **快进画面预览**：遥控快进暂停期间按需解码本地关键帧，标注实际画面时间，不需额外缩略图服务；松手跳转不等待图片。电视能力不足或超时自动保留时间预览，可在观影设置关闭，详见 [关键帧预览](docs/关键帧预览.md)，LG 真机待验收。
- **连接与起播改进**：新增账号令牌快捷切换和最近搜索；字幕下载与进度回传不再阻塞播放初始化，媒体转发支持 NAS 返回的 302 跳转。
- **局域网发现与 FN ID** 登录页可选择同网服务器，也可填 FN ID 或完整地址。支持访问码、反向代理前缀和共享会话。真实账号已在电脑通过中继登录，电视已验证局域网发现。详见 [连接会话](docs/连接会话.md)。
- **续播选择** 有有效进度时直接续播，开始播放后显示上次位置和 5 秒倒计时。按右键再确认可从头播放，按返回或不操作会继续播放。
- **开播前选版本** 详情页选择“版本 / 音轨 / 字幕”或下方的媒体文件，按分辨率、动态范围、码率和外挂数量区分版本。音轨和内嵌字幕随版本切换，同片其他版本的外挂可手选。直接按“播放”仍使用原有偏好。
- **HTTPS 证书管理**：核对 SHA-256 指纹后可选择本次信任或保存信任，登录、封面与媒体共用验证；证书变化阻止连接，撤销立即断开该服务器。默认使用系统证书校验，详见 [HTTPS 证书](docs/HTTPS证书.md)，LG 真机仍待验收。
- **弹幕**：新增作品搜索、分集确认、同季明确集数匹配和独立原片时钟画布，支持显示区域 / 密度 / 速度 / 透明度 / 过滤 / 同步；默认关闭，可用公共代理、自建兼容服务或自己的官方会话凭据。详见 [弹幕](docs/弹幕.md)。

### 隐私与本地安全

- **无内置 NAS 账号或私人地址**：代码仓库与发布包均不包含任何私人服务器地址或凭据。可选弹幕使用公开第三方服务地址，默认关闭，启用后才查询服务。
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
| **外挂与内嵌字幕**      | ⚠️ 部分  | 发布版支持 SRT / ASS 文本；新增内嵌 PGS / 外挂 SUP 位图，已过自动测试与 FFmpeg 互操作，仍需 LG 真机验收           |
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

1. 前往本项目的 [GitHub Releases](https://github.com/FeiXie-Liam/fntv-webos/releases) 页面，下载最新版本的 `.ipk` 安装包（例如 `org.fntv.webos_0.8.0_all.ipk`）。
   - 可选：同时下载同页附带的 `SHA256SUMS` 核对文件完整性。
2. 在 **webOS Dev Manager** 中选择已连接的电视，点击安装并选中下载好的 `.ipk` 文件（已有旧版本时可直接覆盖安装升级）。

### 第三步：首次登录

1. 安装完成后，在 LG 电视应用列表中打开 **FNTV 电视**。
2. 应用会自动搜索局域网服务器。在地址栏按 ↑ 选择已核对的服务器，或输入 FN ID。也可填写完整地址（例如 `http://nas.example.test:5666`，无需添加 `/v`）。
3. 输入飞牛影视用户名和密码。如 NAS 另设连接访问码，请一并填写，然后选择“连接并登录”。

> [!TIP]
> LG 开发者模式存在有效期限制，请定期在电视端 **Developer Mode** 应用内续期；若到期未续期，webOS 系统可能会自动清理侧载应用。

<details>
<summary>进阶：通过命令行（webOS CLI）安装到已配对电视</summary>

如果你已在开发机配置好 `@webos-tools/cli`（或本项目开发环境），也可以直接使用命令安装与启动：

```sh
ares-setup-device
ares-install -d <设备名> org.fntv.webos_0.8.0_all.ipk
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

高码率影片若出现音画一起停顿，可打开 **观影设置 → 播放诊断**，刷新查看实测倍速、可播放秒数、累计等待、重复读取与本地音频排程。音频排程仅反映应用提交的数据，无法确认扬声器输出。选“解码方式”可在 **MSE 倍速** 与 **LG 原生直放** 间切换，保留进度，仅本次播放生效。

部分 LG 电视原生快放会跳帧并失声。支持 MSE 的高码率影片及 50 fps 以上（含 50 fps）的 MKV 在原生直放下仅使用 1×，选其他倍速会自动切到 MSE。60 fps MKV / E-AC-3 实片已在 LG 电视上复测 2×、回跳和连续切速，未出现缓冲或掉帧。高码率 HDR / DTS 在 1.5× 曾卡死退出，优化后 2× 仍偶有短暂等待，详见[真机验证](docs/真机验证.md)。

通过电视本地原码流分段（Mediabunny 重封 fMP4）与 LG 原生 MSE 硬解实现 `0.5×–2×` 倍速（含音高保持），不触发 NAS 视频转码。当前在 LG OLED42C5 上已实测确认 4K SDR 与 HDR10 的 `1× / 1.25×`，Dolby Vision、HLG 及其他速率仍需更多片源与机型实测；未缓存位置的远距离跳转仍需网络读取与关键帧解码，高码率片源倍速播放也需要局域网带宽与电视解码吞吐满足（码率 × 倍速）。

</details>

<details>
<summary>4. 安装几天后，电视上的应用突然不见了怎么办？</summary>

这通常是 LG 电视 **Developer Mode（开发者模式）** 倒计时到期所致。请重新打开电视上的 Developer Mode 应用点击续期（Extend），再通过 webOS Dev Manager 重新安装一次 `.ipk` 即可。

</details>

<details>
<summary>5. 为什么部分蓝光原盘的内嵌字幕无法显示？</summary>

当前发布版支持外挂与内嵌文本字幕（SRT / ASS）。新增 PGS / SUP 位图与 libass ASS/SSA 原样排版，保留作者位置、颜色、字体和特效，已过浏览器渲染及 FFmpeg 容器互操作验证，尚需 LG 真机验收。外挂 SUP 上限 64 MiB、ASS 文档上限 8 MiB；内嵌字幕需可定位索引和完整样式/显示集。DVD/VobSub 尚不支持，缺失或超限字体、无索引及不规则封装仍可能需要兼容字幕。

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
