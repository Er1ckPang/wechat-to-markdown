# 完整浏览器对照、远程验证与记录处理

本测试基于 v1.8.1.p。无需切换线上服务或导入新镜像。完整浏览器对照、人工回传和记录管理预览可分别运行。只有人工回传在确认发送后会修改 NAS 的原任务。

## 1. 在飞牛测试完整浏览器

使用与精简镜像中 Headless Shell 相同版本的 Chrome for Testing 153.0.8010.12，平台为 Linux x86-64。这是完整浏览器的无界面模式，用来比较同一 NAS 上的两种浏览器。不能保证微信一定返回正文。

1. 用飞牛文件管理建立独立测试目录，留出约 1 GB 空间。把 `deploy/fnos/prepare-test-chrome.py`、`deploy/fnos/test-full-browser.sh` 和 `scripts/browser-assist.mjs` 放到同一层。保持脚本为 LF 换行。不要放进正式项目的 data、archives 或 logs。
2. 用部署账号 SSH 登录，进入该测试目录。将下方 PROJECT 替换为飞牛现有 Compose 项目目录，运行时不要给整个脚本加 sudo。脚本只会在需要时给 Docker 命令加 sudo。
3. 使用 Python 3 准备浏览器。脚本仅向测试目录解压文件，要求非 root 用户。不会安装系统软件。先做断网渲染检查。

~~~sh
PROJECT='/实际路径/wx2md'
python3 prepare-test-chrome.py
sh test-full-browser.sh "$PROJECT" ./chrome-linux64
~~~

如果 NAS 无法下载，可在电脑下载 [Google 原版 chrome-linux64.zip](https://storage.googleapis.com/chrome-for-testing-public/153.0.8010.12/linux64/chrome-linux64.zip)，传入同一目录，用 `python3 prepare-test-chrome.py --zip chrome-linux64.zip` 代替上面的 Python 命令。脚本会核对 SHA-256，并拒绝覆盖现有目录。若浏览器已准备好，复测只运行 sh 命令。

看到 `"smoke":true` 后再测试原文。替换下方短链接，保留单引号。测试只接受微信公众号链接，请勿传含私人令牌的地址。

~~~sh
sh test-full-browser.sh "$PROJECT" ./chrome-linux64 'https://mp.weixin.qq.com/s/替换为文章短链接'
~~~

| 输出 | 含义与下一步 |
| --- | --- |
| `state=article` 且 `ready=true` | 这次读到了正文。可与同一时间、同一网络下的精简版比较。仍需验证多篇文章，单次结果无法确认微信的判定依据。 |
| `state=verification` | 同样触发验证。停止反复请求，改用第 2 节。 |
| `state=throttled` | 暂停访问，稍后再试。 |
| `smoke` 失败或提示缺少库、沙箱不可用 | 浏览器尚未正常启动。检查读写与执行权限、磁盘是否挂载为 noexec、seccomp 和动态库。不要关闭沙箱、开启特权模式或替换线上容器。 |
| 其他结果 | 保留返回码与状态，不能据此断定文章已失效。 |

脚本使用已加载的 `wx2md-local:1.8.1-p-slim` 创建独立临时容器，禁用拉取，退出自动移除。挂载仅包括测试脚本和完整浏览器，均只读。没有业务数据、端口或飞书凭据。最多使用 1 核和 1 GiB 内存。建议空闲时单次运行。测试不会生成归档。完成后可用文件管理器删除独立测试目录。

## 2. 在电脑上人工验证并回传原任务

现有 v1.7.0.p 即可使用。助手在电脑的独立可见浏览器中打开原文，正常验证由你操作。不会导出登录凭据、自动解题或公开远程调试端口。发给 NAS 的是网页快照，可能含当前页面上显示的个人信息。请核对内容再发送。它不接管 NAS 里原来的浏览器会话。

**不使用脚本时**，在 NAS 的文章管理中找到失败记录，点击“从普通浏览器导入”。在电脑上正常打开对应正文并滚动到底部，用浏览器保存 MHTML 或用 SingleFile 保存 HTML，回到刚才的导入页上传。不要导入验证码页面。也可从本地已保存的文章导出迁移 ZIP，导入 NAS 后再关联失败记录。

### 使用回传助手

桌面版 v1.8.1.p 可直接使用内网管理地址和 wx2md 管理密码，请参阅 [新版验证助手指南](NAS_BROWSER_GUIDE.md)。以下为可选的 SSH 隧道方式。

要求电脑上已有 Node.js 24、项目依赖和可用的 Edge、Chrome 或 Playwright Chromium。以下命令从测试分支的 local-archive 目录运行。正式 NAS 已有此接口，无需更新。若尚未配置依赖，在该目录先执行 `npx --yes pnpm@11.19.0 install --frozen-lockfile --ignore-scripts`。

1. 确认电脑能通过家庭局域网或可信 VPN 访问 NAS 的 SSH。打开终端 A，替换项目目录、账号、地址和端口，保持窗口开启。此隧道具有完整管理权限，只在可信个人电脑使用。无需在路由器公开 17881 或 SSH。

~~~sh
ssh -N -o ExitOnForwardFailure=yes -p 22 -L "127.0.0.1:17881:/实际路径/wx2md/data/admin.sock" 账号@NAS地址
~~~

2. 在本机浏览器打开 [SSH 入口的文章管理](http://127.0.0.1:17881/records.html)。找到对应“需要人工确认”或“保存失败”的微信任务，点击“从普通浏览器导入”。复制地址栏中 `importJob=` 后、`#` 前的任务 ID。新界面也提供“远程人工验证”指令。
3. 在终端 B 中进入测试分支的 local-archive 目录，执行下方命令，将最后一项替换为刚复制的 ID。

~~~sh
node scripts/browser-assist.mjs manual 原任务ID
~~~

4. 在弹出的电脑浏览器中正常验证，确认正文正确，滚动到文末，等待配图加载。回到终端按回车检查。验证未完成、文章不匹配、图片缺失或快照超过 64 MiB 时助手会停止上传。必要时改用普通浏览器保存或迁移 ZIP。
5. 输入大写 `SEND` 后才会上传。快照只在助手内存中中转。NAS 使用原任务 ID 重新排队，并按 NAS 当前格式设置生成文件。确认归档结果后关闭 SSH 隧道。未确认时可输入 q 退出。超时或中断后请先查任务状态，避免重复提交。现有飞书回执不会重发。

## 3. 预览文章管理

Windows 可双击 `scripts/preview-records.cmd`。其他平台在 local-archive 运行 `node --no-warnings scripts/preview-records.mjs`，打开 [本地隔离预览](http://127.0.0.1:17882/records.html)。示例库放在 dist 下独立的 records-preview-* 目录，关闭后不自动清理。按 Ctrl+C 停止。这里用于测试操作，请勿填入真实飞书配置。

| 操作 | 结果 |
| --- | --- |
| 处理记录 → 确认关联 | 仅列出相同文章标识、已有可读正文文件的归档。状态变为“已完成 · 已关联”。可跳到原归档，不会重复计数。导出关联记录时包含原归档，每份只导出一次。 |
| 处理记录 → 手动已处理 | 可填备注，保留原失败原因，关闭提醒，不计为归档。以后仍可真正保存。 |
| 撤销处理 | 恢复之前的失败状态和错误说明，不自动访问原文。 |
| 删除记录 | 二次确认后从数据库移除该条管理记录，磁盘原文件、日志和既有回执保留。此操作不能在列表中撤销。 |

不能删除排队、保存中或正在等待生成飞书回执的记录。已有其他记录关联的归档，需先撤销关联，才能删除或重新抓取。直接导入 MHTML 回填原任务后，以实际归档结果为准。迁移 ZIP 产生的独立归档可以用于关联其他同一链接的失败记录。

## 4. 测试和参考

在 local-archive 下执行 `npm test`。测试包含浏览器快照、错链与验证页拒绝、任务回填、归档关联、迁移去重、回执保护及手机和桌面界面操作。真实 NAS 的沙箱、微信返回与人工操作需通过第 1、2 节现场确认。

完整 Chromium 与 Headless Shell 的区别见 [Playwright 浏览器文档](https://playwright.dev/docs/browsers#chromium-new-headless-mode)。本地端口转发到远端 Unix 套接字参见 [OpenSSH -L](https://man.openbsd.org/ssh#L)。
