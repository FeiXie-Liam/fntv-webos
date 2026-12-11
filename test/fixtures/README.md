# 合成测试媒体

`synthetic-avc.mp4` 是本项目生成的 16×16 纯蓝色视频，8 fps、1 秒，包含 H.264 B 帧；不含电影片段、个人媒体或声音。此合成内容按 CC0-1.0 提供，可自由用于测试。

生成命令（开发机需自行安装 FFmpeg，运行测试不需要）：

```sh
ffmpeg -hide_banner -loglevel error -f lavfi -i color=c=blue:s=16x16:r=8:d=1 -an -c:v libx264 -profile:v main -g 8 -bf 2 -movflags +faststart -y test/fixtures/synthetic-avc.mp4
```

测试用它验证真实解封装包身份、缓存后继续读取和 B 帧顺序；不同 FFmpeg 版本生成的文件字节可能不同。

`synthetic-long-gop.mp4` 同样为 CC0-1.0 的 16×16 纯蓝色视频，8 fps、34 秒，关键帧间隔为 10 秒，包含 B 帧。用于验证长 GOP 在持续播放与跳转后不会被送包限流阻塞，同时核验封装后的压缩包字节与时间戳。

```sh
ffmpeg -hide_banner -loglevel error -f lavfi -i color=c=blue:s=16x16:r=8:d=34 -an -c:v libx264 -profile:v main -g 80 -keyint_min 80 -sc_threshold 0 -bf 2 -movflags +faststart -y test/fixtures/synthetic-long-gop.mp4
```
