# 飞牛 fnOS 部署指南 · v1.6.1.p

用飞书单聊机器人发送文章链接。NAS 接收入队，保存结束后回复实际结果。配置完成后电脑可以关机，NAS、Docker、网络和飞书应用需保持可用。飞书通过[出站长连接](https://open.feishu.cn/document/ukTMukTMukTM/uYDNxYjL2QTM24iN0EjN/event-subscription-configure-)收消息，无需公网 IP、域名或入站端口。

标准模式默认生成 Markdown、images 原图、内嵌 HTML 和元信息。长图按需开启或在“生成长图”页面转换。Windows 与 Mac 的旧库请通过“导入导出”传到 NAS。详见 [迁移和增量升级](update-guide.html)。

## 1. 选择部署包

| 包名结尾 | 适用场景 | 首次启动的下载 |
| --- | --- | --- |
| `-slim-amd64.zip` | Intel / AMD，建议选此包。含可导入的完整应用镜像 `wx2md-local-1.6.1-p-slim-amd64.tar`。 | 不需要联网下载镜像、浏览器或 npm 包。 |
| `-online.zip` | 能连微软镜像仓库，愿意保留解压出的 `app/`。 | 只需拉取微软官方 Playwright 镜像，应用和生产依赖随包提供。 |

两个包选一个，解压后分目录放置。工具镜像仅在本地交付，`wx2md-local:1.6.1-p-slim` 是导入后的本地标签。在线版的镜像列表显示 `mcr.microsoft.com/playwright`，应用由同目录的 `app/` 只读挂载。两种方式运行时都需要访问飞书和文章网站。

**为什么以前会停在 Chrome 下载？** 旧版构建通过 Playwright 安装 Linux 组件以及 Chromium 浏览器。单看安装提示无法确定是软件源还是浏览器下载站点慢。完整归档需要浏览器执行脚本、加载图片、生成和检查 HTML、渲染两种长图。新版直接使用与 Playwright 1.63.0 配套的浏览器，启动时不用安装。NAS 桌面或其他容器的 Chrome 不在本容器内，当前工具也未接入远程调试服务。无需挂载宿主机 Chrome、开放调试端口或关闭沙箱。[Playwright 镜像说明](https://playwright.dev/docs/docker)

## 2. 导入和启动

### 准备目录

1. 旧版仍停在构建时，在原终端按一次 Ctrl+C，等命令退出。运行 `docker compose ps -a` 查看旧项目。已运行过的旧实例请先等任务结束，再在原目录 `docker compose stop`。备份 `.env`、`data/`、`archives/`、`logs/`，备份跳过 `data/admin.sock`。保留旧目录和镜像方便回退。
2. 飞牛启用 Docker 和 SSH。用 `uname -m` 确认 Intel/AMD 机器返回 `x86_64`。将新 ZIP 传到 NAS 的本地磁盘并完整解压，避免使用远程共享存放 SQLite。建议可用磁盘空间至少 6 GB、可用内存至少 2 GB，首次启动保留自动并发。下文路径为示例，实际以飞牛文件管理显示为准。
3. 旧版若已产生数据，将停止并备份后的三个目录和 `.env` **复制到新目录中**，保留所有者和权限。只构建过、没有配置或文章时可直接使用新目录。请不要从 Windows/Mac 复制任务库。
4. 用日常的 NAS 管理员账号登录，进入包含 `docker-compose.yml` 的目录。以下以离线包为例，在线包将 `slim-amd64` 换为 `online`。运行准备脚本时使用普通账号，脚本会沿用已有的匹配配置，打印管理隧道命令。

```sh
cd /vol1/docker/wx2md-fnos-v1.6.1.p-slim-amd64
sh prepare.sh
docker compose config --quiet
```

若提示无权连接 Docker，只给 `docker` 命令或 `sh check.sh` 加 `sudo`。目录和 `.env` 必须对应非 root 的 NAS 账号。若已有匹配的 `.env` 和三个可写目录，可以直接进入下一步。[飞牛账号权限](https://help.fnnas.com/articles/v1/contact/user-role)

### 准备镜像

- **离线包**。在 Docker 的镜像页面，若有“导入”或“本地导入”，选择解压出的 `.tar`。也可以在 NAS 终端执行下面两行，确认镜像列表出现 `wx2md-local:1.6.1-p-slim` 和 `linux/amd64`。请选择“加载镜像”（load），不要用 `docker import` 导入文件系统或直接导入 ZIP。[Docker 加载镜像说明](https://docs.docker.com/reference/cli/docker/image/load/)

```sh
docker load -i wx2md-local-1.6.1-p-slim-amd64.tar
docker image inspect wx2md-local:1.6.1-p-slim --format '{{.Os}}/{{.Architecture}}'
```

- **在线包**。保持 `app/` 和 `deploy/` 与 Compose 在一起，创建项目时会自动拉取。也可提前在此目录执行 `docker compose pull`。若微软镜像仓库下载困难，改用离线包。离线包的 Compose 已禁用拉取。

### 在飞牛 Docker 界面建立项目

1. 打开 **Docker → Compose → 新增项目**（部分版本显示“新建项目”）。项目名用 `wx2md-nas`，路径选上面解压的目录。若已存在同名项目，请先停旧项目，避免覆盖原配置。可以给新项目换名，例如 `wx2md-nas-151`，并在 NAS 当前终端执行 `export COMPOSE_PROJECT_NAME=wx2md-nas-151` 后再运行检查命令。
2. 选择已有的 `docker-compose.yml`。若界面使用编辑器，将该文件全文粘贴到编辑器，路径仍选解压目录。若编辑器不读 `.env`，仅将 `user:` 一行的值改成 `id -u` 和 `id -g` 给出的数字，例如 `user: "1000:1000"`，不要照抄示例数字。保留 `deploy/fnos/seccomp.json`。不要勾选强制重新拉取离线镜像。
3. 勾选“创建项目后立即启动”或保存后点启动。在“容器”列表查看 `wx2md` 的运行状态、资源和日志，在 Compose 项目页管理整套配置。[飞牛界面操作示例](https://doc.ddnsto.com/zh/guide/ddnsto/quickstart/install-guide/fn.html)

仅导入镜像时，镜像列表会有记录，容器尚未创建。希望在 Compose 列表里管理时，优先从界面创建。若选择命令行方式，准备镜像后在项目目录执行 `docker compose up -d` 即可，部分飞牛版本可能只在容器列表显示。两种启动入口选一个，不要再加 `--build`。

### 检查启动结果

```sh
sh check.sh
docker compose logs --tail=60 wx2md
```

也可以进入飞牛的容器终端运行 `node scripts/doctor.mjs --browser-only`。健康状态只代表服务有响应，看到“浏览器启动与 PNG 渲染正常”才完成浏览器自检。容器配置 `restart: unless-stopped`，正常重启 NAS 后会自动启动，手动停止后需要再次点启动。确认镜像已加载并备份后，可将 `.tar` 移出项目目录节省空间。在线包使用的 `app/` 必须保留。

## 3. 打开管理页

用上面 `pwd -P` 输出的实际目录替换示例路径。在自己的电脑上**另开**一个 PowerShell 或终端窗口执行，保留这个窗口。

```sh
ssh -N -o ExitOnForwardFailure=yes -L "127.0.0.1:17881:/vol1/docker/wx2md-fnos-v1.6.1.p-slim-amd64/data/admin.sock" nasadmin@192.168.1.10
```

然后在同一电脑浏览器打开 [NAS 管理页](http://127.0.0.1:17881/) 或 [保存记录](http://127.0.0.1:17881/records.html)。SSH 以登录账号访问 `data/admin.sock`，这也是管理权限的边界。关闭隧道只关闭网页访问，后台和飞书连接继续工作。部署不发布任何容器 TCP 端口。[OpenSSH 套接字转发](https://man.openbsd.org/ssh#L)

如果电脑的 `17881` 已被占用，需要同步修改 Compose 容器环境变量 `WX2MD_PORT`（例如 `17882`）、隧道监听端口和浏览器地址。该端口只用于校验浏览器访问地址。桌面版默认使用 `17880`。

## 4. 将飞书接收切换到 NAS

1. 已有飞书自建应用可直接复用。先停止 Windows/Mac 旧服务，或取消勾选旧版“启用飞书自动保存”并应用。飞书会在同一应用的在线消费者间分发事件，单个事件只交给其中一个实例。[飞书官方长连接说明](https://open.feishu.cn/document/ukTMukTMukTM/uYDNxYjL2QTM24iN0EjN/event-subscription-configure-)
2. 在 NAS 管理页的“飞书自动保存”填写原应用 App ID 和 App Secret，勾选“启用飞书自动保存”和“保存结束后回复真实结果”，点“保存并应用”。复制原有发送人允许名单；如果暂时留空，先在飞书后台把应用可用范围设为自己，收到第一条消息后可根据页面显示的发送人 `open_id` 补上名单。
3. 在[飞书开发者后台](https://open.feishu.cn/app)确认应用已启用机器人，已订阅 `im.message.receive_v1` 并选择“使用长连接接收事件”。应用权限需要 `im:message.p2p_msg:readonly` 与 `im:message:send_as_bot`，改动后发布应用版本。
4. 页面显示“飞书已连接”后，从手机**单聊机器人**发送一条未保存过的文章链接。先在记录页看到“飞书消息”来源的任务，再检查飞书回执和 NAS 上的文件。最后关闭 SSH 窗口，用手机流量再发一篇，确认管理页关闭后仍能接收。

支持公众号、知乎专栏或具体回答、CSDN、博客园及可识别的普通文章网页。发复制出的链接或含链接的富文本，单条消息最多 100 个不同链接。链接保存结果会回复原消息，文件从飞牛文件管理或 SMB 读取。回执中的 `/app/archives/…` 对应部署目录下的 `archives/…`。

## 5. 找到文件、备份和升级

| 部署目录 | 内容 |
| --- | --- |
| `archives/` | 按公众号或网站分组的文章。每篇有标题命名的可编辑 MD、内嵌 HTML、手机和电脑无损 PNG、metadata JSON，以及 MD 引用的 `images/`。 |
| `data/` | SQLite 任务与回执、导入原件、私有飞书配置、管理套接字。仅供部署账号访问。 |
| `logs/` | 采集失败诊断。容器日志另用 `docker compose logs` 查看。 |
| `.env` | 部署 UID/GID。飞书 Secret 通过管理页保存于 `data/config.json`。 |

首次切换默认使用新任务库。旧电脑的归档可作为历史文件复制到飞牛单独的共享目录，MD 连同 `images/` 一起复制。Windows/Mac 数据库含旧平台的绝对路径和回执状态，直接复制 `data/` 到 NAS 会导致记录找不到文件。

需要备份时，等待当前保存结束，运行 `docker compose stop`，备份 `data/`、`archives/`、`logs/` 和 `.env`，随后运行 `docker compose start`。备份跳过 `data/admin.sock`，并对含凭据的备份限制访问。同平台升级可停止旧容器后，把上述持久化目录和 `.env` 复制到新版本目录，保留旧目录，再在新版目录执行 `docker compose up -d`。新目录使用相同的容器内路径，SSH 命令则应改用新目录的套接字路径。

## 6. 排查

| 现象 | 检查 |
| --- | --- |
| 启动仍出现安装 Chrome | 检查项目路径并执行 `docker compose config --images`。新版没有 build。若提示 No such image，先用 docker load 加载正确的离线 tar。 |
| 容器反复重启或目录不可写 | 查看 `docker compose logs --tail=100 wx2md`。核对 `id`、`.env` 及三个目录的所有者和写权限。 |
| 页面打不开 | 查看 `docker compose ps`，确认套接字路径与 `pwd -P` 一致且总长度少于 104 字节。用 NAS 登录账号在 SSH 内执行 `curl --unix-socket data/admin.sock http://127.0.0.1:17881/health`。本地隧道报禁止转发时，检查飞牛 SSH 是否允许 StreamLocal 转发。 |
| Chromium 自检失败 | 先检查 NAS 架构、镜像、Docker 内核的用户命名空间与沙箱日志。容器使用 Playwright 的沙箱 seccomp 配置和非 root 用户。[Playwright Docker 文档](https://playwright.dev/docs/docker) |
| 飞书连接不上 | 查凭据、应用发布状态、NAS 时间与出站网络。飞书若明确返回平台策略错误 `21001`，记录报错时间和飞书请求 Log ID，按飞书开放平台排查平台策略。 |
| 显示连接成功，但没有任务 | 确认给机器人单聊发的是复制出的链接，核对允许名单、订阅事件和旧电脑是否仍连接同一个应用。重复文章可复用已有记录。 |
| 有任务或已有文件，但没回执 | 看管理页的回执计数和错误。确认 `im:message:send_as_bot` 已随应用发布。回执可独立重试。 |
| 文章要求验证码、登录或授权 | 在日常浏览器正常打开有权访问的正文，滚动加载图片，保存为 MHTML 或 SingleFile HTML。在 NAS 的保存记录点“从普通浏览器导入”继续原任务。重新发送链接可让机器人核验并回复最新结果。 |
| NAS 停机期间发过消息 | 恢复后已写入 SQLite 的任务和未发回执会继续。对未入队的链接，看到“飞书已连接”后重新发送。 |

升级验证以这台 NAS 的 Chromium 自检、真实飞书消息和文件检查为准。

## 从源码一键生成精简包

在源码 local-archive 目录安装 Node.js 24、pnpm 11 和 Python 3.11 或更高版本。执行 `python deploy/fnos/build-slim.py`，三个 ZIP 输出到 dist。用 `python3` 的系统请替换命令名。脚本只处理 linux/amd64，适用于 Intel i3-7100T。

- 默认在电脑下载目录查找 v1.5.1.p Slim 离线 ZIP。可用 `--base 文件路径` 指定。仅复用预先固定 SHA-256 的 Ubuntu、Node 和 Chromium 无头运行层，旧的应用层全部替换。有该 ZIP 和 pnpm 缓存时可加 `--offline`，无需安装 Docker。
- 没有旧包时，从配套 Playwright 镜像导出文件系统，根据 ELF 依赖保留无头 Chromium、Node、中文字体、证书和运行库。需可用的 Docker、pip 和网络。仅在构建机下载依赖，不在飞牛启动时安装 Chrome。
- 只需要桌面和增量包时运行 `python deploy/fnos/build-slim.py --clients-only`。构建不会向镜像仓库发布。普通完整镜像使用无 slim 后缀的标签。

## 并发设置

新安装默认自动选择并发。Windows 和 Mac 自动同时保存 1–3 篇，飞牛为 1–2 篇。手动仍可设为 1–4 篇。设置页显示当前上限、处理器负载和可用内存。升级后保留原来的手动设置，选择“自动”并保存即可启用。

Intel i3-7100T 建议使用自动。需至少 4 个可用逻辑处理器、可用总内存 6 GiB、当前空闲 3.5 GiB（启用长图时 5 GiB），且 CPU 忙碌率低于 50% 才尝试并发两篇。Docker 设置了 CPU 或内存上限时，按较小的资源预算计算。每隔约 3 秒采样，负载上升时暂停增加新任务，恢复时逐步提速。长图渲染始终单独排队。其他应用仍可能受到磁盘和网络竞争影响，转码或备份期间可手动固定为 1 篇。
