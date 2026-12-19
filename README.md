# 在线文章本地保存 · wx2md Local v1.8.1.p

## 简介

把网页文章存入自己控制的目录。Windows 和 macOS 可以在本机运行，飞牛 NAS 可通过 Docker 常驻。粘贴文章链接，或向自己的飞书机器人发送消息，服务会记录处理进度和每篇文章的实际结果。

查看 [远程人工验证与记录管理指南](local-archive/NAS_BROWSER_GUIDE.md)。失败文章可通过电脑验证后回传原任务，也可关联同一链接的已有归档、手动处理或撤销处理。删除仅移除管理记录，保留文章文件。

## 支持的功能和网站

| 网站 | 支持的链接 |
| --- | --- |
| 微信公众号 | 单篇图文、可访问的迁移文章 |
| 知乎 | 专栏文章、具体回答 |
| CSDN、博客园 | 单篇博客 |
| 其他公网网页 | 有可识别正文的文章页，按实际页面结构提取 |

- 一次最多提交 100 个不同链接，支持多篇并发、重复检测、失效提示、稍后归档和失败重试。
- 新安装默认自动选择并发。Windows 和 Mac 自动同时保存 1–3 篇，飞牛为 1–2 篇。手动仍可设为 1–4 篇。设置页显示当前上限、处理器负载和可用内存。升级后保留原来的手动设置，选择“自动”并保存即可启用。
- 轻量保存 Markdown、images 下的原图和标题命名的 metadata.json。标准模式默认再保存图片内嵌 HTML。完整模式再保存手机、电脑无损 PNG。六项均可单独勾选。
- 管理页与飞书回执分别显示 HTML、Markdown 图片和音视频结果。图片读取优先用浏览器缓存，网络异常自动重试，最后尝试从内嵌网页恢复。恢复图片保留网页中的字节，清晰度取决于原网页。
- 已有内嵌 HTML 的记录可点“修复配图与识别二维码”。修复读取本地文件，按失败地址匹配，受保文件有改动时停止。修复备份在 data/repair-backups。正文二维码只在本机解码，核对链接并勾选后再保存。
- 选择 HTML 时会尝试内嵌可直接下载的视频和音频，并检查能否解码。每篇最多处理 16 个媒体、总计 48 MiB（含封面），总等待时间 60 秒。视频号卡片只有封面、分段播放、受保护或需要登录的媒体可能无法完整保存。未能内嵌时会提示并保留原文入口。
- 单独的长图页可从文章库、本地 HTML 或在线文章生成 PNG。断网转换需要完整的内嵌资源。Markdown 侧重可编辑的内容结构，原排版请看 HTML。
- 文章管理可按平台、公众号、作者、入队日期、状态、分组与标签筛选。支持按当前筛选结果导出 ZIP，或从 v1.4.0.p 起的旧版目录以及迁移 ZIP 去重导入。
- 飞书通过出站长连接工作，服务需保持在线。网站要求登录、验证或付费时需要自行取得正常访问权限。可导入普通浏览器保存的 MHTML 或 SingleFile HTML。

## 快速安装

### Windows 和 macOS

安装 [Node.js 24 LTS](https://nodejs.org/)。从 GitHub 下载本版本源码后进入 `local-archive`。桌面发行包直接进入解压目录。

- Windows 双击 `启动工具.cmd`，默认使用 Edge 或 Chrome。首次使用源码可先运行 `npx --yes pnpm@11.19.0 install --frozen-lockfile --ignore-scripts`。
- macOS 14 及以上在终端执行 `bash install-mac.command`，以后执行 `bash start-mac.command`。关停用 `bash stop-mac.command`。
- 打开 [本机管理页](http://127.0.0.1:17880/)。已有其他版本使用该端口时先在原页面停止服务。详情见 [Mac 指南](local-archive/MAC_GUIDE.md) 和 [飞书配置](local-archive/FEISHU_RECEIPTS_GUIDE.md)。

### 飞牛 fnOS · Intel / AMD x86-64

离线包解压到 NAS 本地磁盘，在项目目录内以日常账号执行以下命令。Compose 项目名为 `wx2md-nas`。

```sh
sh prepare.sh
docker load -i wx2md-local-1.8.1-p-slim-amd64.tar
docker compose up -d --no-build --pull never
sh check.sh
```

默认容器名为 wx2md-nas。在可信家庭网络中用手机或电脑打开 `http://NAS内网IPv4:17881/`。第一次从部署目录的 `data/admin-setup.txt` 读取一次性码，设置独立管理密码。HTTP 未加密，请勿向公网开放。仅用 SSH 时改选 `compose-ssh.yml`，通过隧道打开 [NAS 管理页](http://127.0.0.1:17881/)。请勿同时让两个服务接收同一飞书应用。

从源码构建时，在 `local-archive` 目录安装好 Node 24、pnpm 11、Python 3.11+。使用 `python deploy/fnos/build-slim.py` 一次生成桌面、增量和飞牛离线包。可复用已校验的旧 Slim 层。首次没有缓存时还需 Docker 和联网下载配套环境。见 [飞牛安装](local-archive/FNOS_GUIDE.md) 与 [迁移、升级和回退](local-archive/UPDATE_GUIDE.md)。

## License

原浏览器扩展采用 [MIT](LICENSE)。本地归档服务使用 SingleFile Core，采用 [AGPL-3.0-or-later](local-archive/LICENSE)。依赖及其许可见 [第三方声明](local-archive/THIRD_PARTY_NOTICES.txt)。

## 致谢

感谢 [望山（wangshan9870）](https://github.com/wangshan9870) 开源 [WeChat to Markdown 原仓库](https://github.com/wangshan9870/wechat-to-markdown)。本项目保留原浏览器扩展，在独立目录中开发本地归档服务。感谢 [SingleFile](https://github.com/gildas-lormeau/SingleFile)、[Playwright](https://github.com/microsoft/playwright)、[Turndown](https://github.com/mixmark-io/turndown) 及其他开源项目。
