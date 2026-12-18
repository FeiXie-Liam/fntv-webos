# libass WASM 与中日韩回退字体

`subtitles-octopus.js`、Worker、WASM、`COPYRIGHT` 和 `LICENSE.txt` 原样取自 npm 官方 `libass-wasm@4.1.0`，对应 JavascriptSubtitlesOctopus 4.1.0 / libass 0.17.0。导入时核对 npm SHA-512 完整性；未修改第三方二进制或 JS。项目的时钟、资源释放与字体读取适配位于自有 `apps/tv/ass-*.js`。

完整许可证与版权声明见 `COPYRIGHT`；FreeType 采用 FTL 许可选项，FriBidi 保留 LGPL-2.1-or-later，其他组件保留各自许可证。用户可替换组件并重建 IPK。

`sources.json` 记录原始下载 URL、固定提交、SHA-256、字节数；`config/vendor-manifest.json` 另外核对实际分发文件。`libass-wasm-4.1.0.tgz` 保留 npm 原包，`octopus-source.tgz` 保留对应构建脚本、绑定和 Docker 构建入口。其他 `*-source.tgz` 对应该版本 `.gitmodules` 的精确提交，包含 libass、Brotli、Expat、Fontconfig、FreeType、FriBidi 与 HarfBuzz。

重建时将 Octopus 源码归档解压至独立目录，再把每个依赖源码归档解压至其 `lib/<名称>` 子目录（去掉归档最外层目录），依上游 README、Dockerfile 与 Makefile 的 Emscripten 构建方法运行 `make`。构建结果的 `dist/js/subtitles-octopus*` 可以替换本目录同名文件，再运行 `node scripts/update-vendor-manifest.mjs`、项目检查与打包。所有对应源码、构建入口、原包和许可证随 IPK 一起提供，运行时不读取源码归档。

`NotoSansCJKsc-Regular.otf` 是 Noto Sans CJK SC 2.004 原始 OTF，未裁剪或修改，用于 libass 的中日韩字符回退。导入时核对固定上游 Git blob SHA-1；许可证为 SIL OFL-1.1，见 `NOTO-LICENSE.txt` 和字体元数据。它仅在 ASS 渲染启用时加载，不联网搜索或下载用户字幕字体。

重新下载可运行 `node scripts/import-ass-vendor.mjs`，默认命令行代理为 `http://127.0.0.1:7890`；下载或校验失败不会回退至直连。源代码与字体的许可证不由仓库 MIT 许可证替代。
