import { access, lstat, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';

export async function prepareNasSocket(root) {
  if (process.platform !== 'linux' || process.getuid() === 0) {
    throw new Error('NAS 模式需要在 Linux 容器中以非 root 用户运行。');
  }
  for (const folder of ['data', 'archives', 'logs']) {
    await access(path.join(root, folder), constants.R_OK | constants.W_OK | constants.X_OK).catch(error => {
      throw new Error(`NAS 目录 ${folder}/ 不可写（${error.code}）。请检查 Compose 挂载和运行账号的 UID/GID。`);
    });
  }
  const socketPath = path.join(root, 'data', 'admin.sock');
  const existing = await lstat(socketPath).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (existing) {
    if (!existing.isSocket()) throw new Error('data/admin.sock 已存在且不是 Unix 套接字，请检查该文件。');
    // Remove only a stale socket left by an abrupt stop. Never unlink a live listener.
    const stale = await new Promise((resolve, reject) => {
      const client = connect(socketPath);
      client.once('connect', () => { client.destroy(); resolve(false); });
      client.once('error', error => {
        if (error.code === 'ECONNREFUSED') resolve(true);
        else reject(error);
      });
      client.setTimeout(2000, () => { client.destroy(); resolve(false); });
    });
    if (!stale) throw new Error('此 data/ 已有 NAS 服务运行，请使用一个容器实例。');
    await unlink(socketPath);
  }
  return socketPath;
}
