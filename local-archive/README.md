# wx2md Local v1.5.1.p

本目录是可运行的本地工具。完整使用、二次开发和数据说明见 [仓库 README](../README.md)，开发过程见 [DEVELOPMENT_LOG.md](../DEVELOPMENT_LOG.md)。

Windows 双击 `启动工具.cmd`；开发安装运行 `pnpm install --frozen-lockfile --ignore-scripts`、`pnpm test`、`pnpm start`。
Mac 首次运行 `install-mac.command`，以后运行 `start-mac.command`；详细安装、停止和排障见 [Mac 指南](MAC_GUIDE.md) 或 [离线 HTML 指南](public/mac-guide.html)。

飞牛 fnOS 支持导入离线镜像或拉取官方 Playwright 镜像，使用 Docker Compose 常驻运行，飞书长连接接收链接，归档落盘 NAS，回执返回原会话。部署和切换步骤见 [飞牛 NAS 指南](FNOS_GUIDE.md) 或 [离线 HTML 指南](public/fnos-guide.html)。

MD 图片位于同级 `images/`；HTML 图片内嵌，手机和电脑长图各一张。

手动输入和飞书消息支持公众号、知乎专栏／具体回答、CSDN、博客园及可识别的普通文章网页；链接范围、排版与访问限制见 [多网站指南](SITES_GUIDE.md) 或 [离线指南](public/sites-guide.html)。

首页显示摘要和活跃任务；完整记录在 [保存记录页](http://127.0.0.1:17880/records.html)，支持分类、组合筛选、排序、分页和跳转，最多查询10000条匹配结果。MD／HTML保留原始动图；长图固定首帧以保证接缝一致。

采集浏览器微信验证超时时，在日常浏览器正常打开文章、滚动加载图片后保存 MHTML，或用 SingleFile 保存内嵌 HTML。首页展开“从普通浏览器导入”，填写实际链接并选择单文件（最多64 MB），后台断网生成同样输出。失败记录的入口可继续原任务；迁移文章填新链接。详见[导入指南](public/guide.html#browser-import)。导入副本位于私有 `data/browser-imports/`，普通完整网页的资源文件夹不支持直接导入。

SingleFile 的安装、HTML 格式、延迟加载、原图尺寸、字体保存和断网检查见 [SingleFile 专项指南](SINGLEFILE_GUIDE.md) / [图文页面](public/singlefile-guide.html)。MHTML 图片地址带 `#imgIndex`、延迟图片和内置 CSS 已正确处理；已有导入任务点击“重新保存”即可使用保存的源文件重试，真实缺资源继续提示。

飞书单聊链接保存结束后回复原消息，核验实际文件后区分完整、部分、失效、需人工、失败和本地文件核验未通过。多链接逐篇汇总，回执失败独立重试，重启继续。需在飞书开通 `im:message:send_as_bot` 并发布应用新版本；设置及排障见 [回执指南](FEISHU_RECEIPTS_GUIDE.md) / [图文页面](public/feishu-receipts-guide.html)。
