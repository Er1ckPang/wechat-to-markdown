# 飞牛 fnOS 部署指南 · v1.5.0.p

在 NAS 常驻运行 wx2md Local 后，用飞书给机器人单聊发文章链接。NAS 入队、保存，并在完成后回复实际结果。手机可以使用移动网络，电脑可以关机。NAS、Docker、网络及飞书应用需保持可用。飞书使用出站 WebSocket，部署不需要公网 IP、域名或端口映射。[飞书官方长连接说明](https://open.feishu.cn/document/ukTMukTMukTM/uYDNxYjL2QTM24iN0EjN/event-subscription-configure-)

## 1. 准备

- 飞牛 OS 已启用 Docker，终端有 `docker compose` v2。用 `uname -m` 确认架构。以 `x86_64` 为部署目标，镜像构建也支持尝试 `aarch64`，需要在设备上跑浏览器自检。
- 构建时 NAS 需要访问 Docker Hub、npm、Debian 软件仓库及 Playwright 浏览器下载站点。运行时需要访问飞书和文章所在网站。初次构建预留数 GB 空间，建议有 2 GB 以上可用内存，并发先用默认的 1 篇。
- 在飞牛“设置 → SSH”启用 SSH，并确认管理员账号有权限。以下命令从同一局域网操作，示例用户名、IP 和目录按实际替换。[飞牛账号与 SSH 权限说明](https://help.fnnas.com/articles/v1/contact/user-role)

## 2. 构建并启动

1. 将 NAS 部署 ZIP 解压，把整个 `wx2md-nas-v1.5.0.p` 文件夹上传至飞牛。该目录应直接包含 `docker-compose.yml`、`package.json`、`deploy/`、`src/`。保留隐藏文件 `.dockerignore`。选 NAS 本地磁盘上的短路径，SQLite 数据库需要本地文件系统。
2. 从 Windows PowerShell 或 Mac 终端登录 NAS。例如 `ssh nasadmin@192.168.1.10`。如果飞牛 SSH 端口不是 22，加 `-p 实际端口`。
3. **在 NAS 的 SSH 终端**进入部署目录，创建持久化目录和 UID/GID 文件。以自己的 NAS 管理员登录执行这组命令。

```sh
cd /vol1/docker/wx2md-nas-v1.5.0.p
pwd -P
id
mkdir -p data archives logs
chmod 700 data logs
printf 'WX2MD_UID=%s\nWX2MD_GID=%s\n' "$(id -u)" "$(id -g)" > .env
docker compose version
docker compose up -d --build
docker compose ps
docker compose logs --tail=60 wx2md
```

若 Docker 提示权限不足，在 `docker compose …` 前加 `sudo`。创建目录、生成 `.env` 仍使用登录账号。容器以该账号的非零 UID 运行。出现健康状态后运行一次 Chromium 自检，验证沙箱下的浏览器启动和 PNG 输出。

```sh
docker compose exec -T wx2md node scripts/doctor.mjs --browser-only
```

Compose 采用 `restart: unless-stopped`。正常重启 NAS 后 Docker 会启动容器。你主动停止容器后，可用 `docker compose start` 再开。新版构建时浏览器和依赖都装进镜像。

## 3. 打开管理页

用上面 `pwd -P` 输出的实际目录替换示例路径。在自己的电脑上**另开**一个 PowerShell 或终端窗口执行，保留这个窗口。

```sh
ssh -N -o ExitOnForwardFailure=yes -L "127.0.0.1:17881:/vol1/docker/wx2md-nas-v1.5.0.p/data/admin.sock" nasadmin@192.168.1.10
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

需要备份时，等待当前保存结束，运行 `docker compose stop`，备份 `data/`、`archives/`、`logs/` 和 `.env`，随后运行 `docker compose start`。备份跳过 `data/admin.sock`，并对含凭据的备份限制访问。同平台升级可停止旧容器后，把上述持久化目录和 `.env` 复制到新版本目录，保留旧目录，再在新版目录执行 `docker compose up -d --build`。新目录使用相同的容器内路径，SSH 命令则应改用新目录的套接字路径。

## 6. 排查

| 现象 | 检查 |
| --- | --- |
| 构建拉取或下载失败 | 看失败发生在基础镜像、npm、apt 或 Playwright 哪一步，分别检查 NAS 网络和该站点。下载完镜像再启动。 |
| 容器反复重启或目录不可写 | 查看 `docker compose logs --tail=100 wx2md`。核对 `id`、`.env` 及三个目录的所有者和写权限。 |
| 页面打不开 | 查看 `docker compose ps`，确认套接字路径与 `pwd -P` 一致且总长度少于 104 字节。用 NAS 登录账号在 SSH 内执行 `curl --unix-socket data/admin.sock http://127.0.0.1:17881/health`。本地隧道报禁止转发时，检查飞牛 SSH 是否允许 StreamLocal 转发。 |
| Chromium 自检失败 | 先检查 NAS 架构、镜像、Docker 内核的用户命名空间与沙箱日志。容器使用 Playwright 的沙箱 seccomp 配置和非 root 用户。[Playwright Docker 文档](https://playwright.dev/docs/docker) |
| 飞书连接不上 | 查凭据、应用发布状态、NAS 时间与出站网络。飞书若明确返回平台策略错误 `21001`，记录报错时间和飞书请求 Log ID，按飞书开放平台排查平台策略。 |
| 显示连接成功，但没有任务 | 确认给机器人单聊发的是复制出的链接，核对允许名单、订阅事件和旧电脑是否仍连接同一个应用。重复文章可复用已有记录。 |
| 有任务或已有文件，但没回执 | 看管理页的回执计数和错误。确认 `im:message:send_as_bot` 已随应用发布。回执可独立重试。 |
| 文章要求验证码、登录或授权 | 在日常浏览器正常打开有权访问的正文，滚动加载图片，保存为 MHTML 或 SingleFile HTML。在 NAS 的保存记录点“从普通浏览器导入”继续原任务。重新发送链接可让机器人核验并回复最新结果。 |
| NAS 停机期间发过消息 | 恢复后已写入 SQLite 的任务和未发回执会继续。对未入队的链接，看到“飞书已连接”后重新发送。 |

升级验证以这台 NAS 的 Chromium 自检、真实飞书消息和文件检查为准。
