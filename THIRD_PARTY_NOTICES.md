自有代码采用仓库根目录的 MIT 许可证；第三方组件不适用该许可证，保留其原许可证及版权声明。许可证原文保持上游语言，不翻译替代法律文本。

| 组件             | 版本与许可证                                                                                          | 仓库位置                                                                         |
| ---------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| CryptoJS         | 4.2.0，MIT                                                                                            | `third_party/crypto-js`                                                          |
| LG webOSTV.js    | 1.2.13，Apache-2.0                                                                                    | `third_party/webostv`                                                            |
| Mediabunny       | 1.66.7，MPL-2.0                                                                                       | `third_party/mediabunny`，附对应上游源码包                                       |
| SoundTouchJS     | 0.3.0，LGPL-2.1                                                                                       | `third_party/soundtouch`，附上游源码包及源码映射                                 |
| FFmpeg 音频 WASM | 7.1.4，LGPL-2.1-or-later                                                                              | `third_party/ffmpeg` 与 `packages/audio-decoder`，附完整上游归档、绑定和构建方法 |
| libass WASM      | JavascriptSubtitlesOctopus 4.1.0，混合许可（含 FriBidi LGPL-2.1-or-later、FreeType FTL、MIT、ISC 等） | `third_party/libass-wasm`，附原包、对应依赖源码归档、构建入口及完整 COPYRIGHT    |
| Noto Sans CJK SC | 2.004，OFL-1.1                                                                                        | `third_party/libass-wasm/NotoSansCJKsc-Regular.otf`，未修改                      |

来源 URL、每文件 SHA-256 和 IPK 内映射见 `config/vendor-manifest.json`。构建将许可证和需提供的对应源码一并放入 IPK。`apps/tv/THIRD_PARTY_NOTICES.md` 是随安装包分发的说明。

Mediabunny 浏览器包未修改。SoundTouchJS 仅将 ES 模块导出包装为 worker 可读取的 `SoundTouchLibrary`，算法不变。用户可修改、替换这些本地库后重新打包。FFmpeg 构建只启用音频解码及重采样，绑定和确切配置见音频组件目录；没有启用 GPL 或 nonfree 配置。

`apps/tv/hevc-timing.js` 的 SPS 遍历适配自 Mediabunny `codec-data.ts`，该文件采用 MPL-2.0，保留上游版权及许可声明；可编辑源码随 IPK 以 `hevc-timing.js` 分发，许可证原文为 `vendor/MEDIABUNNY-LICENSE.txt`。其余自有文件仍按各自原许可证分发。

Android 安装包、其原生库、影片和封面不随仓库及 IPK 分发。LG、飞牛与 FNTV 商标属于各自权利人。
