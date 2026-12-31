<div align="center">
  <p>
    <img src="assets/branding/icon-master.png" width="112" alt="FNTV 电视图标" />
  </p>
  <h1>飞牛影视 · LG webOS 客户端</h1>
  <p>
    <strong>在 LG 电视上直接看飞牛影视，不用换播放器，不用折腾 NAS 插件</strong><br />
    直连飞牛媒体库 · 同步播放记录 · 4K HDR 原画与倍速 · 电视本地解 DTS / TrueHD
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
    <a href="#核心亮点">核心亮点</a> ·
    <a href="#支持范围与边界">支持范围</a> ·
    <a href="#三步安装上手">快速安装</a> ·
    <a href="#遥控器常用键">遥控器</a> ·
    <a href="#常见问题">常见问题</a> ·
    <a href="#开发者与更多文档">更多文档</a>
  </p>
</div>

LG webOS 目前没有官方飞牛影视客户端。改用 Kodi、Jellyfin 或 Plex 需要重新刮削，也无法同步飞牛的观看进度；用电视浏览器看网页端又容易触发 NAS 转码，还用不上电视原生的画质与插帧能力。

这个客户端直接把应用和本地播放转发打包进同一个 `.ipk` 安装包。装到 LG 电视上就能直接登录飞牛影视，**无需在 NAS 上装插件、部署 Docker 或开启 SSH**。

> [!NOTE]
> 本项目为社区开源项目，与飞牛（fnOS）、FNTV 及 LG 官方无隶属关系。自有代码采用 [MIT 许可证](LICENSE)，内置第三方组件协议见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

---

## 界面预览

以下截图均采集自 **LG OLED42C5（webOS 10.2）** 实机界面（1920×1080 大屏视图）。

<p align="center">
  <img src="docs/images/screenshots/home.jpg" width="100%" alt="首页：焦点横幅、继续观看与媒体库入口" />
  <br />
  <sub><b>首页</b>。焦点横幅直达续播与详情，继续观看带进度条，下方直达各媒体库。</sub>
</p>

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/screenshots/library.jpg" width="100%" alt="媒体库：海报墙与筛选排序" />
      <br />
      <sub><b>媒体库海报墙</b><br />支持按类型筛选与排序，文件夹集合支持逐层浏览。</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/screenshots/detail.jpg" width="100%" alt="详情页：规格徽章与多季选集" />
      <br />
      <sub><b>影片详情与选集</b><br />展示分辨率与 HDR 规格，百集长剧每 30 集自动分组，开播前可选版本。</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/images/screenshots/player-hud.jpg" width="100%" alt="播放控制栏：规格状态、时间轴与快捷图标" />
      <br />
      <sub><b>播放控制栏</b><br />显示编码、HDR 与倍速状态，隐栏时方向键直接快进与预览进度。</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/images/screenshots/player-panel.jpg" width="100%" alt="播放抽屉：倍速、音轨与字幕切换" />
      <br />
      <sub><b>侧边设置抽屉</b><br />播放中随时切换 0.5× 到 2× 倍速、音轨、字幕与解码方式。</sub>
    </td>
  </tr>
</table>

---

## 核心亮点

### 1. 直连飞牛生态，开箱即用

- **免配置部署**。仅在电视端安装一个 `.ipk` 包，不改动飞牛 NAS 环境。登录凭据仅留在电视本地，不保存明文密码。
- **轻松连上 NAS**。登录页自动发现局域网服务器，也支持 FN ID、自定义地址、访问码与多账号快捷切换。详见[连接会话说明](docs/连接会话.md)。
- **复用刮削与进度**。直接读取飞牛影视的海报、分类、收藏与搜索结果，跨季按剧聚合继续观看。有进度时自动续播，5 秒内可一键从头看。

### 2. 4K HDR 原画硬解与倍速

- **不触发 NAS 转码**。按片源和电视能力自动选择 LG 原生直放或本地 MSE 硬解，保留原画质与 HDR 色彩，发挥电视自身画质引擎。
- **全片源原音高倍速**。SDR 与 HDR 均支持 `0.5×` 到 `2×` 倍速播放并保持自然音高。开播前可在详情页预选版本、音轨和字幕。
- **电视本地解 DTS / TrueHD**。电视原生支持的音轨走原生路径；遇到 LG 电视原生不支持的 DTS / TrueHD 音轨时，由电视本地解码出声并对齐音画。

### 3. 字幕、弹幕与章节控制

- **全类型字幕**。支持 SRT 文本字幕、[ASS / SSA 原样特效排版](docs/ASS字幕渲染.md)与 PGS / SUP 位图字幕，支持字号、样式与时间偏移微调，也可直接[搜索在线或 NAS 字幕](docs/在线字幕.md)。
- **章节与片头片尾**。支持读取影片内嵌[章节列表](docs/影片章节.md)并一键跳转，可按剧季设置自动跳过片头片尾。
- **可选弹幕**。默认关闭，开启后支持作品匹配、密度、速度、透明度与时间轴同步调节。详见[弹幕说明](docs/弹幕.md)。

### 4. 为电视遥控器打磨的大屏体验

- **快进即看画面**。隐栏状态短按左右键步进 15 秒，长按连续预览进度并支持[关键帧画面预览](docs/关键帧预览.md)，松手后单次跳转。
- **长剧与贴心设置**。百集长剧每 30 集自动分组；内置睡眠定时、画面比例适配、音视频延迟微调和播放诊断面板。

最新版本改动见 [v0.8.1 更新说明](docs/releases/v0.8.1.md) 和 [CHANGELOG.md](CHANGELOG.md)。

---

## 支持范围与边界

| 项目             | 当前状态   | 用户需要了解的边界                                                                                                                                |
| :--------------- | :--------- | :------------------------------------------------------------------------------------------------------------------------------------------------ |
| **4K 与 HDR**    | 支持       | 保留原码流硬解，不触发 NAS 转码。HDR10 已在实机验证，Dolby Vision 和 HLG 仍需更多实测。                                                           |
| **倍速播放**     | 支持       | 支持 `0.5×` 到 `2×` 保持音高。高码率片源倍速受限于局域网带宽与电视解码性能。                                                                      |
| **DTS / TrueHD** | 兼容输出   | 在电视本地解码为 48 kHz 立体声 PCM 输出，暂不支持 Atmos 或多声道位流直通。                                                                        |
| **字幕能力**     | 大部分支持 | SRT 与 ASS 文本可用。ASS 特效排版、PGS / SUP 位图、在线字幕、章节与关键帧预览已过自动测试，仍在持续补充 LG 真机验收。暂不支持 DVD / VobSub 字幕。 |
| **设备覆盖**     | 持续补充   | 已在 **LG OLED42C5（webOS 10.2）** 实测验证，其他年份 LG 电视欢迎安装试用并反馈。                                                                 |

更多细节见[已知问题](docs/已知问题.md)与[真机验证记录](docs/真机验证.md)。

---

## 三步安装上手

你需要一台 LG webOS 电视、已开启飞牛影视的飞牛 NAS，以及一台安装了 [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop) 的电脑（三者需在同一可互访网络中）。

### 第 1 步：在电视上开启开发者模式

1. 在 LG 电视应用商店安装并打开 **Developer Mode**，登录 LG 开发者账号。
2. 打开 **Dev Mode Status** 和 **Key Server**，按提示重启电视。
3. 在电脑上打开 **webOS Dev Manager**，添加并配对你的 LG 电视。

### 第 2 步：下载并安装 `.ipk`

1. 前往 [GitHub Releases](https://github.com/FeiXie-Liam/fntv-webos/releases) 下载最新安装包（例如 `org.fntv.webos_0.8.1_all.ipk`）。
2. 在 **webOS Dev Manager** 中选择电视，安装刚下载的 `.ipk` 文件。已有旧版本可直接覆盖升级。

### 第 3 步：打开应用登录飞牛

1. 在电视应用列表打开 **FNTV 电视**。
2. 在地址栏按 **上键** 选择局域网自动发现的服务器，或直接输入 FN ID 与完整地址（例如 `http://nas.example.test:5666`，无需带 `/v`）。
3. 输入飞牛影视账号和密码（如有访问码一并填写），选择 **连接并登录**。

> [!TIP]
> LG 开发者模式有倒计时限制。请在到期前打开电视端 **Developer Mode** 点击续期（Extend），否则系统可能会自动清理侧载应用。

<details>
<summary>进阶：使用 webOS CLI 命令行安装</summary>

```sh
ares-setup-device
ares-install -d <设备名> org.fntv.webos_0.8.1_all.ipk
ares-launch -d <设备名> org.fntv.webos
```

</details>

---

## 遥控器常用键

媒体库界面使用 **方向键** 移动焦点、**确认键** 进入或播放、**返回键** 退回上一层。播放时的快捷操作如下。

| 当前状态   | 按键                       | 操作                                         |
| :--------- | :------------------------- | :------------------------------------------- |
| 控制栏隐藏 | `左 / 右` 或 `快退 / 快进` | 短按步进 15 秒；长按连续预览进度，松手后跳转 |
| 控制栏隐藏 | `确认 / 上 / 下`           | 唤出播放控制栏                               |
| 控制栏隐藏 | `播放 / 暂停`、`停止`      | 直接暂停续播，或退出播放返回详情页           |
| 控制栏显示 | `方向键` / `返回`          | 切换倍速、音轨、字幕与解码方式 / 隐藏控制栏  |

---

## 常见问题

<details>
<summary>1. 需要在飞牛 NAS 上装插件、Docker 或开 SSH 吗？</summary>

不需要。前端界面和本地转发服务都打包在同一个 `.ipk` 里，全部运行在 LG 电视上。

</details>

<details>
<summary>2. 高码率影片倍速时偶发卡顿怎么办？</summary>

在播放菜单中打开 **解码方式**，可在 **MSE 倍速** 和 **LG 原生直放** 之间切换（保留当前进度）。也可以打开 **观影设置 → 播放诊断** 查看实时缓冲与倍速状态。详见[真机验证记录](docs/真机验证.md)。

</details>

<details>
<summary>3. 安装几天后电视上的应用不见了怎么办？</summary>

这通常是 LG 电视 **Developer Mode** 倒计时到期导致系统清理了侧载应用。打开电视端 Developer Mode 续期后，重新安装一次 `.ipk` 即可。

</details>

<details>
<summary>4. 使用自签名 HTTPS 证书连接 NAS 支持吗？</summary>

支持。首次连接时会展示证书 SHA-256 指纹，核对后可选择本次信任或保存信任。详见[HTTPS 证书说明](docs/HTTPS证书.md)。

</details>

---

## 开发者与更多文档

如果你希望参与开发、自行构建或了解底层实现，请展开下方命令或查看专题文档。

<details>
<summary>本地构建与常用命令（Node.js 24.x / pnpm 11.25.0 / Git LFS）</summary>

```sh
git clone https://github.com/FeiXie-Liam/fntv-webos.git
cd fntv-webos
git lfs install && git lfs pull
corepack enable && corepack prepare pnpm@11.25.0 --activate
pnpm install --frozen-lockfile

pnpm check              # 格式检查、Lint、测试与工程校验
pnpm build              # 构建 dist/*.ipk 与校验文件
pnpm verify:artifacts   # 校验安装包完整性
```

</details>

- **文档索引**：[架构说明](docs/架构说明.md) · [开发指南](docs/开发指南.md) · [测试说明](docs/测试说明.md) · [已知问题](docs/已知问题.md) · [发布流程](docs/发布流程.md) · [更新日志](CHANGELOG.md)
- **社区反馈**：欢迎在 [GitHub Issues](https://github.com/FeiXie-Liam/fntv-webos/issues) 提交电视型号、webOS 版本与使用反馈（提交日志前请移除个人服务器地址与账号信息）。协作规范见 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [SECURITY.md](SECURITY.md)。
