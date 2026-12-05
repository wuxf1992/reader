# TV 视频与投屏

管理员在来源类型中添加 `reader.tv / video-tv`，配置使用 `{}`。所有已启用影音的登录账号均可搜索、分类浏览、选集与播放；普通账号无权修改来源配置，也不能访问其他插件的管理页面。文采设备标识保存在现有的来源／用户隔离存储中。

目前仅移植已验证的比特和文采协议，不执行远程 JAR、DEX、SO 或 JS，不导入完整 TVBox 配置。`server/src/sources/tv.ts` 只读取固定源站的元数据接口，拒绝媒体响应，限制响应体大小；每个网络连接检查并固定公开 DNS 地址，跨站重定向被拒绝。站点协议变动需要更新适配代码。

默认浏览器直接请求视频源。无法直连时提示原因与服务器流量，用户取消不会转发；只有点击“继续转发播放”才向已鉴权的确认接口发送 `confirm: true`。服务端从该用户已有的播放票据取原地址，不能通过此接口指定任意地址。新的转发票据限时一小时，每次请求检查账号、影音权限、来源状态及鉴权版本；切集、恢复直连与退出播放器撤销票据。转发支持 MP4 Range、HLS 清单／分片／密钥，只转发来源声明的 User-Agent、Referer、Origin，不携带用户 Cookie 或 Authorization。

旧 `/sources/playback/` GET 地址仍只返回 307，不会自动转发。新转发入口 `/sources/relay/` 与默认播放严格分开；无法保证转发能解决解码、源站失效或所有防盗链问题。转发链接是短时能力链接，应视同原视频地址保密。

iPhone Safari 使用原生 AirPlay 选择器；Chrome 使用按需加载的官方 Google Cast SDK 和默认媒体接收应用。Google Cast 发送原始地址和当前播放位置，不发送 hls.js Blob 地址或 Reader 转发票据。转发模式暂不提供投屏入口。仅支持 DLNA 的设备需要本地原生投屏应用；公网服务器无法发现家庭局域网设备。真实手机和电视的兼容性需单独验证。

## 协议移植来源

适配逻辑基于 [Pilipala9919/MarcoMovie](https://github.com/Pilipala9919/MarcoMovie/tree/8f40a7d640d5552cfc17c42840195f911c30c72c/shared/catpaw)，固定提交 `8f40a7d640d5552cfc17c42840195f911c30c72c`，Copyright (C) 2026 Pilipala，GPL-3.0-only。参考文件为 `drpy-bttwoo-adapter.cjs`、`drpy-wex-vod-adapter.cjs`、`drpy-wex-extractor.cjs`。本项目遵循 AGPL-3.0-or-later；保留上述版权与来源声明，并在源码发布中提供移植代码。第三方原许可证见 `docs/licenses/MarcoMovie-GPL-3.0.txt`。

Google Cast SDK 按 Google 的官方集成方式从 `https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1` 加载，仅在用户点击准备投屏后加载。
