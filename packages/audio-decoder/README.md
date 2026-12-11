# 电视内音频解码组件

基于 FFmpeg 7.1.4、Emscripten 3.1.6 构建，适用 LGPL-2.1-or-later。只启用音频解码与重采样，输出 48 kHz 立体声 PCM；不包含视频解码器、编码器、网络协议或封装解封装器。

仓库内 `third_party/ffmpeg` 保存未修改的上游 [FFmpeg 源码归档](https://www.ffmpeg.org/releases/ffmpeg-7.1.4.tar.xz) 与许可证；此目录的 `src` 保存 C 绑定及构建脚本，`reference` 保存预编译版本的配置头文件，`prebuilt` 保存 JS 与 WASM。打包时这些文件恢复到 IPK 的 `vendor/audio-decoder/source` 和对应运行路径中。

重建需 Ubuntu、Emscripten 3.1.6、clang-15 和 make。先执行 `pnpm build` 生成完整的打包目录，在 `build/tv/vendor/audio-decoder/source` 解压 `ffmpeg-7.1.4.tar.xz`，运行 `bash build.sh`。将该目录 `dist` 内的 JS/WASM 复制回仓库 `prebuilt`，同时更新 `reference` 配置头、第三方校验清单，然后重新打包验证。组件可修改和替换，不依赖外部解码服务。重建工具只用于开发，不要求电视或 NAS 安装。

本组件用于 DTS / TrueHD 兼容音轨；电视原生支持的音频继续使用原生媒体路径。兼容输出不提供 DTS / TrueHD / Atmos 位流直通。FFmpeg 部分及其绑定按 LGPL 义务提供对应源码，不能套用根目录自有代码的 MIT 许可证。
