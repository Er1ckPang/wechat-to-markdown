# macOS 常驻归档、局域网管理与飞牛 NAS 双备份指南 · v1.8.2.p

适用场景：希望在手机向飞书发送公众号等文章链接后，由家庭局域网内常开的 macOS 桌面环境完成稳定采集（使用真实桌面 Chrome/Edge），同时自动增量同步到飞牛 OS 等 NAS 的指定目录实现**双机文件备份**，并支持通过局域网浏览器直接管理保存格式与记录。

## 1. 环境准备

- **系统与 Node.js**：支持 **macOS 12 Monterey 及以上**（Intel x64 / Apple Silicon）。
  - macOS 14+ 推荐安装 **Node.js 24 LTS**；
  - macOS 12 / 13 推荐安装 **Node.js 22 LTS（>= 22.13.0）** 并配合系统已安装的 **Google Chrome** 或 **Microsoft Edge**。
- **网络**：macOS 与 NAS 需连入同一个主路由器局域网（避免访客 Wi-Fi 或 AP 隔离）。
- **避免飞书冲突**：同一个飞书机器人应用只能由一台设备保持长连接；切换到 macOS 收件前，请先在飞牛 NAS 的 `wx2md` 设置中关闭飞书接收。
- **防休眠**：在 macOS「系统设置 → 节能 / 电池」中关闭自动进入睡眠。

## 2. 配置免密 SSH 到飞牛 NAS（用于自动同步）

在 macOS 终端生成专用密钥并写入飞牛 NAS 账号的 `authorized_keys`，然后在 `~/.ssh/config` 添加主机别名（以下 IP、账号与目录替换为自己的配置）：

```sh
ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519_fnos
```

```sshconfig
Host fnos-sync
  HostName 192.168.0.103
  User your_nas_user
  IdentityFile ~/.ssh/id_ed25519_fnos
  IdentitiesOnly yes
  BatchMode yes
  ConnectTimeout 10
```

确认免密登录可用：

```sh
ssh fnos-sync 'ls -ld /vol2/1000/Articles'
```

## 3. 在网页设置中配置自动同步到飞牛 OS（推荐）

打开 `wx2md` 管理页（本机 `http://127.0.0.1:17880/` 或局域网 `http://<Mac内网IP>:17881/`），进入 **保存设置 → 自动同步到飞牛 OS / NAS（双备份）**：

1. 勾选「保存完成后自动同步到飞牛 OS / NAS」；
2. 填写飞牛 OS 的内网 IP（如 `192.168.0.103`）、SSH 端口（默认 `22`）、登录用户名和飞牛保存路径（如 `/vol2/1000/Articles`）；
3. **隐私保护说明**：若未配置 SSH 免密密钥，可填写登录密码——密码会使用本机独立密钥文件（`data/nas-sync.key`，权限 `600`）进行 AES-256-GCM 加密后写入 `data/config.json`，页面、API 接口、命令行参数与日志中均不显示明文；已配免密密钥时密码留空即可；
4. 点击「测试飞牛连接」确认目标目录可写，点击「保存设置」。之后每篇文章会**先在 macOS 本地保存完成，再自动增量同步到飞牛 OS**，随时也可点「立即同步全部」。

## 4. 启用开机常驻与局域网密码管理

在 macOS 的 `wx2md` 程序目录中运行：

```sh
bash deploy/macos/install-launchd.sh \
  --browser chrome \
  --lan-port 17881
```

若希望同时保留独立的后台定时兜底同步任务，可附加 `--nas-target "fnos-sync:/vol2/1000/Articles"`。脚本会创建并启动 `launchd` 服务：

1. `com.wx2md.server`：开机自动启动并在异常退出时自动拉起。
   - 本机访问：`http://127.0.0.1:17880/`
   - 局域网访问：`http://<Mac内网IP>:17881/`（内置 `WX2MD_LAN=1` 独立密码校验，首次设置码位于 `data/admin-setup.txt`，仅允许私有局域网 IPv4 访问，**切勿映射到公网**）。
2. `com.wx2md.sync-nas`（可选）：监听 `archives/` 变更并每 30 秒兜底增量 `rsync` 到 NAS 目标目录，**不使用 `--delete`**，保护两端历史归档。

## 5. 拉取 NAS 已有历史文章实现双备份（可选）

如果飞牛 NAS 目标目录中已有历史归档，执行一次拉取即可完成双机文件对齐（`--ignore-existing` 不会覆盖 Mac 上已有的新文件）：

```sh
WX2MD_NAS_TARGET="fnos-sync:/vol2/1000/Articles" bash deploy/macos/sync-to-nas.sh --pull
```

## 5. 管理与卸载

- **修改保存格式与查看记录**：在手机或电脑浏览器打开 `http://<Mac内网IP>:17881/` 登录后直接管理，修改保存格式即时生效。
- **查看日志**：`logs/server.out.log`、`logs/server.err.log`、`logs/nas-sync.log`。
- **移除常驻服务**：

```sh
bash deploy/macos/uninstall-launchd.sh
```
