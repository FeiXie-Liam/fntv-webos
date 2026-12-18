# 第三方组件说明

自有界面与本地服务代码采用 MIT 许可证（见随包 LICENSE）；下列第三方组件保留各自许可证。

- CryptoJS 4.2.0：MIT，[上游](https://github.com/brix/crypto-js)，许可证 `LICENSE-CryptoJS.txt`。
- LG webOSTV.js 1.2.13：LG Electronics，Apache-2.0，[官方说明](https://webostv.developer.lge.com/develop/references/webostvjs-introduction)，许可证 `LICENSE-webOSTV.txt`。
- Mediabunny 1.66.7：MPL-2.0，[上游](https://github.com/Vanilagy/mediabunny)。未修改浏览器包为 `vendor/mediabunny.js`，完整上游源码包为 `vendor/mediabunny-source.tgz`，许可证为 `vendor/MEDIABUNNY-LICENSE.txt`。
- `hevc-timing.js`：SPS 遍历适配自 Mediabunny 的 `codec-data.ts`，采用 MPL-2.0 并保留上游版权；本文件可编辑源码直接随应用分发，许可证同上。
- SoundTouchJS 0.3.0：LGPL-2.1，[上游](https://github.com/cutterbl/SoundTouchJS)。实现为 `vendor/soundtouch.js`；ES 模块导出包装为 `SoundTouchLibrary` 以支持 worker，算法未修改。上游源码包、源码映射与构建脚本为 `vendor/soundtouch-source.tgz`，许可证为 `vendor/SOUNDTOUCH-LICENSE.txt`。
- FFmpeg 7.1.4 音频 WASM：LGPL-2.1-or-later，[上游](https://ffmpeg.org)。仅含音频解码和重采样，不包含视频解码器或编码器。许可证为 `vendor/audio-decoder/LICENSE.txt`，完整对应上游源码、C 绑定、构建脚本及确切配置头在 `vendor/audio-decoder/source`。重建所需 Emscripten 3.1.6 仅用于开发；运行不依赖外部解码服务。输出为 48 kHz 立体声 PCM。
- libass WASM（JavascriptSubtitlesOctopus 4.1.0 / libass 0.17.0）：第三方 JS 和 WASM 未修改，完整混合许可证与版权声明见 `vendor/libass/COPYRIGHT`，FreeType 使用 FTL 选项，FriBidi 保留 LGPL-2.1-or-later。npm 原包、对应依赖源码归档与构建说明随包置于 `vendor/libass`，供修改、重新链接与替换。
- Noto Sans CJK SC 2.004：SIL OFL-1.1，字体为上游原始未修改 OTF，版权信息保留于字体元数据，许可证见 `vendor/libass/NOTO-LICENSE.txt`。

用户可以修改、替换上述本地组件并重新打包，具体构建方法见音频组件 README 和项目开发指南。Android APK 及其原生库不包含在本 IPK 中。
