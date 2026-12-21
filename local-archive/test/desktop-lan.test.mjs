import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { macVersionSupported } from '../scripts/doctor.mjs';

const appRoot = fileURLToPath(new URL('../', import.meta.url));

async function unusedPort() {
  const s = http.createServer();
  await new Promise(resolve => s.listen(0, '127.0.0.1', resolve));
  const { port } = s.address();
  await new Promise(resolve => s.close(resolve));
  return port;
}

async function waitForHealth(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return await r.json();
    } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

test('macOS 最低版本校验支持 macOS 12 Monterey 及以上', () => {
  assert.equal(macVersionSupported('11.7.10'), false);
  assert.equal(macVersionSupported('10.15.7'), false);
  assert.equal(macVersionSupported('12.7.6'), true);
  assert.equal(macVersionSupported('13.6.9'), true);
  assert.equal(macVersionSupported('14.5'), true);
  assert.equal(macVersionSupported('15.2'), true);
});

test('deploy/macos 脚本采用 LF 换行且包含 Bash shebang', async () => {
  for (const name of ['sync-to-nas.sh', 'install-launchd.sh', 'uninstall-launchd.sh']) {
    const bytes = await readFile(path.join(appRoot, 'deploy/macos', name));
    assert.ok(!bytes.includes(13), `deploy/macos/${name} contains CRLF`);
    assert.ok(bytes.toString('utf8').startsWith('#!/bin/bash\n'), `deploy/macos/${name} missing bash shebang`);
  }
});

test('桌面模式启用 WX2MD_LAN=1 时同时监听本机与带密码局域网端口，且可热更新配置', { timeout: 25000 }, async t => {
  const localPort = await unusedPort();
  const lanPort = await unusedPort();
  const sandboxApp = await mkdtemp(path.join(os.tmpdir(), 'wx2md-dlan-'));
  const { cp, symlink, mkdir } = await import('node:fs/promises');
  await mkdir(path.join(sandboxApp, 'data'), { recursive: true });
  await cp(path.join(appRoot, 'package.json'), path.join(sandboxApp, 'package.json'));
  await cp(path.join(appRoot, 'src'), path.join(sandboxApp, 'src'), { recursive: true });
  await cp(path.join(appRoot, 'public'), path.join(sandboxApp, 'public'), { recursive: true });
  await symlink(path.join(appRoot, 'node_modules'), path.join(sandboxApp, 'node_modules'), 'junction');
  await symlink(path.join(appRoot, 'vendor'), path.join(sandboxApp, 'vendor'), 'junction');

  const child = spawn(process.execPath, ['--no-warnings', path.join(sandboxApp, 'src/server.mjs')], {
    cwd: sandboxApp,
    env: { ...process.env, WX2MD_NAS: '0', WX2MD_LAN: '1', WX2MD_PORT: String(localPort), WX2MD_LAN_PORT: String(lanPort) },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', d => { logs += d.toString(); });
  child.stderr.on('data', d => { logs += d.toString(); });

  t.after(async () => {
    if (!child.killed) {
      child.kill('SIGTERM');
      await new Promise(resolve => { child.once('exit', resolve); setTimeout(resolve, 3000); });
    }
    await rm(sandboxApp, { recursive: true, force: true });
  });

  const localBase = `http://127.0.0.1:${localPort}`;
  const lanBase = `http://127.0.0.1:${lanPort}`;
  const health = await waitForHealth(`${localBase}/health`);
  assert.equal(health.app, 'wx2md-local');
  assert.equal(health.nasMode, undefined);

  // Unauthenticated LAN requests are blocked
  const unauthStatus = await fetch(`${lanBase}/api/status`);
  assert.equal(unauthStatus.status, 401);
  const unauthRoot = await fetch(`${lanBase}/`, { redirect: 'manual' });
  assert.equal(unauthRoot.status, 303);
  assert.equal(unauthRoot.headers.get('location'), '/login');

  // Complete first-time LAN password setup using generated data/admin-setup.txt
  const code = (await readFile(path.join(sandboxApp, 'data/admin-setup.txt'), 'utf8')).trim();
  const setupRes = await fetch(`${lanBase}/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: lanBase },
    body: JSON.stringify({ code, password: 'desktop-lan-pass-1234' })
  });
  assert.equal(setupRes.status, 200, logs);
  const cookie = setupRes.headers.get('set-cookie').split(';')[0];

  // Fetch LAN session token & verify nasMode is false while lan is true
  const sessRes = await fetch(`${lanBase}/api/session`, { headers: { Cookie: cookie } });
  assert.equal(sessRes.status, 200);
  const sess = await sessRes.json();
  assert.equal(sess.lan, true);
  assert.equal(sess.nasMode, false);
  assert.ok(sess.token.length >= 32);

  // Update save formats & NAS sync config via authenticated LAN /api/config and verify password privacy
  const secretPwd = 'MyPrivateNasPass#99';
  const cfgRes = await fetch(`${lanBase}/api/config`, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: lanBase, 'Content-Type': 'application/json', 'x-wx2md-token': sess.token },
    body: JSON.stringify({
      formats: ['markdown', 'images', 'html', 'metadata'],
      screenshotScale: 2,
      concurrency: '2',
      nasSync: { enabled: true, host: '192.168.0.103', port: 22, username: 'S3mple', password: secretPwd, remoteDir: '/vol2/1000/Articles' }
    })
  });
  assert.equal(cfgRes.status, 200);
  const saved = await cfgRes.json();
  assert.equal(saved.config.screenshotScale, 2);
  assert.equal(saved.config.concurrency, 2);
  assert.equal(saved.config.nasSync.enabled, true);
  assert.equal(saved.config.nasSync.host, '192.168.0.103');
  assert.equal(saved.config.nasSync.hasPassword, true);
  assert.equal('password' in saved.config.nasSync, false);
  assert.equal('passwordEnc' in saved.config.nasSync, false);

  const rawConfigFile = await readFile(path.join(sandboxApp, 'data/config.json'), 'utf8');
  assert.ok(!rawConfigFile.includes(secretPwd), 'Plaintext NAS password must not be stored in config.json');
  assert.ok(rawConfigFile.includes('"passwordEnc": "v1:'), 'Encrypted NAS password should be stored in config.json');

  // Static guide route /mac-nas-guide.html is accessible once authenticated
  const guideRes = await fetch(`${lanBase}/mac-nas-guide.html`, { headers: { Cookie: cookie } });
  assert.equal(guideRes.status, 200);
});
