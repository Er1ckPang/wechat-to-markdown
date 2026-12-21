import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const KEY_FILE = 'nas-sync.key';

export function defaultNasSyncConfig() {
  return { enabled: false, host: '', port: 22, username: '', passwordEnc: '', remoteDir: '' };
}

export function publicNasSyncConfig(cfg = {}) {
  return {
    enabled: !!cfg.enabled,
    host: String(cfg.host || ''),
    port: Number(cfg.port) || 22,
    username: String(cfg.username || ''),
    remoteDir: String(cfg.remoteDir || ''),
    hasPassword: Boolean(cfg.passwordEnc || cfg.password)
  };
}

export function validateNasSyncInput(input = {}, current = defaultNasSyncConfig()) {
  const next = {
    enabled: input.enabled !== undefined ? !!input.enabled : !!current.enabled,
    host: input.host !== undefined ? String(input.host).trim() : String(current.host || ''),
    port: input.port !== undefined && input.port !== '' ? Number(input.port) : (Number(current.port) || 22),
    username: input.username !== undefined ? String(input.username).trim() : String(current.username || ''),
    remoteDir: input.remoteDir !== undefined ? String(input.remoteDir).trim() : String(current.remoteDir || ''),
    passwordEnc: String(current.passwordEnc || '')
  };
  if (!Number.isInteger(next.port) || next.port < 1 || next.port > 65535) {
    throw new Error('飞牛 OS / NAS 的 SSH 端口必须是 1 至 65535 的整数。');
  }
  if (next.host && (!/^[a-zA-Z0-9._:-]+$/.test(next.host) || next.host.startsWith('-'))) {
    throw new Error('飞牛 OS / NAS 地址格式无效，请输入内网 IP 或主机名。');
  }
  if (next.username && !/^[a-zA-Z0-9._-]+$/.test(next.username)) {
    throw new Error('飞牛 OS / NAS 用户名格式无效。');
  }
  if (next.remoteDir && (!next.remoteDir.startsWith('/') || /[\0\r\n]/.test(next.remoteDir))) {
    throw new Error('飞牛 OS / NAS 保存路径必须是以 / 开头的有效绝对路径。');
  }
  if (next.enabled && (!next.host || !next.username || !next.remoteDir)) {
    throw new Error('启用自动同步到飞牛 OS 前，请填写 IP/主机名、用户名和保存路径。');
  }
  return next;
}

async function ensureKey(dataDir) {
  await mkdir(dataDir, { recursive: true });
  const keyPath = path.join(dataDir, KEY_FILE);
  try {
    const raw = (await readFile(keyPath, 'utf8')).trim();
    if (/^[a-f0-9]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const key = randomBytes(32);
  await writeFile(keyPath, key.toString('hex') + '\n', { mode: 0o600 });
  return key;
}

export async function encryptSecret(dataDir, plaintext) {
  if (!plaintext) return '';
  const key = await ensureKey(dataDir);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

export async function decryptSecret(dataDir, encoded) {
  if (!encoded) return '';
  const parts = String(encoded).split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('已保存的 NAS 登录密码格式无效，请重新输入。');
  const key = await ensureKey(dataDir);
  const iv = Buffer.from(parts[1], 'hex');
  const tag = Buffer.from(parts[2], 'hex');
  const data = Buffer.from(parts[3], 'hex');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

function shellQuote(value) {
  return "'" + String(value).replace(/'/g, "'\\''") + "'";
}

function sanitizeError(text, secret) {
  let msg = String(text || '同步失败').trim();
  if (secret) msg = msg.split(secret).join('***');
  return msg.split(/\r?\n/).filter(Boolean).slice(-3).join(' | ').slice(0, 320);
}

async function withAskpass(password, callback) {
  if (!password) return callback({});
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wx2md-askpass-'));
  const isWin = process.platform === 'win32';
  const scriptPath = path.join(dir, isWin ? 'askpass.cmd' : 'askpass.sh');
  const secretPath = path.join(dir, 'secret.txt');
  try {
    await writeFile(secretPath, password, { mode: 0o600 });
    if (isWin) {
      await writeFile(scriptPath, `@echo off\r\ntype "${secretPath}"\r\n`, { mode: 0o700 });
    } else {
      await writeFile(scriptPath, `#!/bin/sh\ncat ${shellQuote(secretPath)}\n`, { mode: 0o700 });
      await chmod(scriptPath, 0o700);
    }
    return await callback({
      SSH_ASKPASS: scriptPath,
      SSH_ASKPASS_REQUIRE: 'force',
      DISPLAY: process.env.DISPLAY || 'wx2md:0'
    });
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function defaultRun(file, args, options) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { maxBuffer: 8 * 1024 * 1024, ...options }, (error, stdout, stderr) => {
      if (error) {
        error.stdout = stdout;
        error.stderr = stderr;
        reject(error);
      } else {
        resolve({ stdout, stderr });
      }
    });
  });
}

export class NasSyncer {
  constructor({ dataDir, getConfig, run = defaultRun, now = Date.now } = {}) {
    this.dataDir = dataDir;
    this.getConfig = getConfig;
    this.run = run;
    this.now = now;
    this.syncing = false;
    this.pending = false;
    this.state = 'idle';
    this.lastSyncedAt = null;
    this.lastError = '';
  }

  status() {
    const cfg = this.getConfig()?.nasSync || defaultNasSyncConfig();
    if (!cfg.enabled) {
      return { state: 'disabled', syncing: false, pending: false, lastSyncedAt: this.lastSyncedAt, lastError: '' };
    }
    return {
      state: this.syncing ? 'syncing' : this.state,
      syncing: this.syncing,
      pending: this.pending,
      lastSyncedAt: this.lastSyncedAt,
      lastError: this.lastError
    };
  }

  sshArgs(cfg, hasPassword) {
    return [
      '-p', String(cfg.port || 22),
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'ConnectTimeout=10',
      '-o', 'ServerAliveInterval=15',
      ...(hasPassword ? ['-o', 'NumberOfPasswordPrompts=1'] : ['-o', 'BatchMode=yes'])
    ];
  }

  async resolvePassword(cfg) {
    if (cfg.passwordEnc) return decryptSecret(this.dataDir, cfg.passwordEnc);
    if (cfg.password) return String(cfg.password);
    return '';
  }

  async testConnection(overrideConfig) {
    const cfg = overrideConfig || this.getConfig()?.nasSync || defaultNasSyncConfig();
    if (!cfg.host || !cfg.username || !cfg.remoteDir) {
      throw new Error('请先填写飞牛 OS / NAS 的 IP、用户名和保存路径。');
    }
    const password = await this.resolvePassword(cfg);
    try {
      await withAskpass(password, async extraEnv => {
        const sshCmd = process.platform === 'win32' ? 'ssh.exe' : 'ssh';
        const remoteCmd = `mkdir -p ${shellQuote(cfg.remoteDir)} && test -w ${shellQuote(cfg.remoteDir)} && echo WX2MD_NAS_OK`;
        const args = [...this.sshArgs(cfg, !!password), `${cfg.username}@${cfg.host}`, remoteCmd];
        const res = await this.run(sshCmd, args, { env: { ...process.env, ...extraEnv }, timeout: 20000 });
        if (!String(res.stdout || '').includes('WX2MD_NAS_OK')) {
          throw new Error('连接成功但目标目录不可写。');
        }
      });
      this.lastError = '';
      return { ok: true, message: `连接正常，目标目录 ${cfg.remoteDir} 可写。` };
    } catch (error) {
      const detail = sanitizeError(error.stderr || error.message, password);
      throw new Error(`连接飞牛 OS 失败：${detail}`);
    }
  }

  kick() {
    const cfg = this.getConfig()?.nasSync;
    if (!cfg?.enabled) return;
    if (this.syncing) {
      this.pending = true;
      return;
    }
    void this.syncNow().catch(() => {});
  }

  async syncNow() {
    const full = this.getConfig();
    const cfg = full?.nasSync;
    if (!cfg?.enabled) return { skipped: true };
    if (!cfg.host || !cfg.username || !cfg.remoteDir) {
      this.state = 'error';
      this.lastError = '同步配置不完整，请填写 IP、用户名和保存路径。';
      return { ok: false, error: this.lastError };
    }
    if (this.syncing) {
      this.pending = true;
      return { queued: true };
    }
    this.syncing = true;
    this.pending = false;
    this.state = 'syncing';
    const password = await this.resolvePassword(cfg);
    try {
      const archiveDir = path.resolve(full.archiveDir);
      await mkdir(archiveDir, { recursive: true });
      await withAskpass(password, async extraEnv => {
        const sshBin = process.platform === 'win32' ? 'ssh.exe' : 'ssh';
        const sshCommand = [sshBin, ...this.sshArgs(cfg, !!password)].join(' ');
        const remoteTarget = `${cfg.username}@${cfg.host}:${cfg.remoteDir.replace(/\/+$/, '')}/`;
        const srcPath = archiveDir.replace(/[\\/]+$/, '') + path.sep;
        if (process.platform === 'win32') {
          // On Windows desktop where rsync may not be installed, try rsync first and fall back to scp.
          try {
            await this.run('rsync', ['-a', '--exclude=.staging/', '--exclude=.DS_Store', '-e', sshCommand, srcPath, remoteTarget], { env: { ...process.env, ...extraEnv }, timeout: 5 * 60 * 1000 });
          } catch (err) {
            if (err.code !== 'ENOENT') throw err;
            await this.run('scp.exe', ['-r', '-P', String(cfg.port || 22), '-o', 'StrictHostKeyChecking=accept-new', '-o', 'ConnectTimeout=10', ...(password ? [] : ['-o', 'BatchMode=yes']), srcPath, remoteTarget], { env: { ...process.env, ...extraEnv }, timeout: 5 * 60 * 1000 });
          }
        } else {
          await this.run('rsync', ['-a', '--exclude=.staging/', '--exclude=.DS_Store', '-e', sshCommand, srcPath, remoteTarget], { env: { ...process.env, ...extraEnv }, timeout: 5 * 60 * 1000 });
        }
      });
      this.state = 'ok';
      this.lastError = '';
      this.lastSyncedAt = new Date(this.now()).toISOString();
      return { ok: true, syncedAt: this.lastSyncedAt };
    } catch (error) {
      this.state = 'error';
      this.lastError = sanitizeError(error.stderr || error.message, password);
      return { ok: false, error: this.lastError };
    } finally {
      this.syncing = false;
      if (this.pending) {
        this.pending = false;
        setImmediate(() => { void this.syncNow().catch(() => {}); });
      }
    }
  }
}
