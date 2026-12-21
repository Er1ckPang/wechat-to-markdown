import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  encryptSecret,
  decryptSecret,
  validateNasSyncInput,
  publicNasSyncConfig,
  NasSyncer
} from '../src/nas-sync.mjs';

test('NAS 登录密码加密存储且永不向公开配置泄露明文或密文', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'wx2md-nassync-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));

  const secret = 'S3cret!Pass%99';
  const enc = await encryptSecret(dataDir, secret);
  assert.ok(enc.startsWith('v1:'));
  assert.ok(!enc.includes(secret));
  assert.equal(await decryptSecret(dataDir, enc), secret);

  const pub = publicNasSyncConfig({
    enabled: true,
    host: '192.168.0.103',
    port: 22,
    username: 'S3mple',
    remoteDir: '/vol2/1000/Articles',
    passwordEnc: enc,
    password: secret
  });
  assert.equal(pub.hasPassword, true);
  assert.equal('password' in pub, false);
  assert.equal('passwordEnc' in pub, false);
});

test('NAS 同步参数校验拦截非法主机名、端口、用户名与相对路径', () => {
  assert.throws(() => validateNasSyncInput({ enabled: true, host: '', username: 'u', remoteDir: '/a' }), /请填写/);
  assert.throws(() => validateNasSyncInput({ host: '-oProxyCommand=evil', username: 'u', remoteDir: '/a' }), /地址格式无效/);
  assert.throws(() => validateNasSyncInput({ host: '192.168.0.103', port: 99999, username: 'u', remoteDir: '/a' }), /端口/);
  assert.throws(() => validateNasSyncInput({ host: '192.168.0.103', username: 'bad user', remoteDir: '/a' }), /用户名/);
  assert.throws(() => validateNasSyncInput({ host: '192.168.0.103', username: 'u', remoteDir: 'relative/path' }), /绝对路径/);

  const ok = validateNasSyncInput({ enabled: true, host: '192.168.0.103', port: 22, username: 'S3mple', remoteDir: '/vol2/1000/Articles' });
  assert.equal(ok.enabled, true);
  assert.equal(ok.port, 22);
});

test('NasSyncer 通过临时 SSH_ASKPASS 传密、参数不含密码、结束后清理临时文件且报错脱敏', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wx2md-nassync-run-'));
  const dataDir = path.join(root, 'data');
  const archiveDir = path.join(root, 'archives');
  t.after(() => rm(root, { recursive: true, force: true }));

  const secret = 'SuperSecretPwd123%';
  const passwordEnc = await encryptSecret(dataDir, secret);
  const config = {
    archiveDir,
    nasSync: { enabled: true, host: '192.168.0.103', port: 22, username: 'S3mple', remoteDir: '/vol2/1000/Articles', passwordEnc }
  };

  let capturedAskpass = '';
  let capturedArgs = [];
  const syncer = new NasSyncer({
    dataDir,
    getConfig: () => config,
    run: async (file, args, options) => {
      capturedArgs = [file, ...args];
      capturedAskpass = options.env.SSH_ASKPASS;
      assert.ok(capturedAskpass, 'SSH_ASKPASS should be provided when password is set');
      assert.equal(options.env.SSH_ASKPASS_REQUIRE, 'force');
      assert.ok(!capturedArgs.join(' ').includes(secret), 'Password must never appear in CLI args');
      const secretFile = path.join(path.dirname(capturedAskpass), 'secret.txt');
      assert.equal(await readFile(secretFile, 'utf8'), secret);
      return { stdout: 'WX2MD_NAS_OK\n', stderr: '' };
    }
  });

  const testRes = await syncer.testConnection();
  assert.equal(testRes.ok, true);
  await assert.rejects(access(capturedAskpass), { code: 'ENOENT' });

  const syncRes = await syncer.syncNow();
  assert.equal(syncRes.ok, true);
  assert.equal(syncer.status().state, 'ok');
  await assert.rejects(access(capturedAskpass), { code: 'ENOENT' });

  // Error sanitization: password must be masked if ever echoed in stderr
  const failingSyncer = new NasSyncer({
    dataDir,
    getConfig: () => config,
    run: async () => {
      const err = new Error('auth failed');
      err.stderr = `Permission denied for ${secret}`;
      throw err;
    }
  });
  const failRes = await failingSyncer.syncNow();
  assert.equal(failRes.ok, false);
  assert.ok(!failRes.error.includes(secret));
  assert.ok(failRes.error.includes('***'));
});
