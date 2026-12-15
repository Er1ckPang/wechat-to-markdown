// Run from the extracted update ZIP, not from the old program directory.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile, mkdir, copyFile, rename, unlink, realpath, lstat, chmod } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const folder = path.dirname(fileURLToPath(import.meta.url));
const bundle = JSON.parse(await readFile(path.join(folder, 'manifest.json'), 'utf8'));
const args = process.argv.slice(2);
const input = args.find((v) => !v.startsWith('--'));
if (!input) throw Error('用法 node apply.mjs "旧版 local-archive 绝对路径" [--check]');
const root = await realpath(input);
const old = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
if (
  old.name !== 'wx2md-local' ||
  ![...bundle.from, bundle.version].includes(old.version) ||
  old.dependencies.playwright !== bundle.playwright
)
  throw Error('版本不兼容，请用完整包。');
if (!existsSync(path.join(root, 'node_modules/playwright/package.json')))
  throw Error('本地旧版依赖未安装，请先完成旧版安装或使用完整包。');
const { runtimeSettings, inspectService } = await import(
  pathToFileURL(path.join(root, 'scripts/runtime.mjs')).href
);
const state = await inspectService(await runtimeSettings(root));
if (state.state === 'running' || (state.state === 'mismatch' && path.resolve(state.health.root) === root))
  throw Error('请等待归档完成并停止此目录的服务。');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const todo = [];
for (const [name, sha] of Object.entries(bundle.files)) {
  if (
    !/^(?:(?:public|src|scripts|licenses)\/|node_modules\/(?:jsqr|yazl|yauzl|buffer-crc32|pend)\/|package\.json$|pnpm-lock\.yaml$|THIRD_PARTY_NOTICES\.txt$|README\.(md|txt)$|[\w-]+_GUIDE.md$|CHANGELOG\.txt$)/.test(
      name
    ) ||
    name.split('/').some((n) => !n || n.startsWith('.') || /[:\\]/.test(n))
  )
    throw Error('不合法的更新路径 ' + name);
  const src = path.join(folder, 'payload', name),
    dest = path.join(root, name);
  if (hash(await readFile(src)) !== sha) throw Error('补丁校验失败 ' + name);
  const existing = existsSync(dest);
  if (existing && hash(await readFile(dest)) === sha) continue;
  for (let current = dest; current !== root; current = path.dirname(current)) {
    if (existsSync(current) && (await lstat(current)).isSymbolicLink()) throw Error('拒绝覆盖符号链接 ' + name);
  }
  todo.push({ name, src, dest, existing });
}
console.log(old.version + ' → ' + bundle.version + '，变更 ' + todo.length + ' 个文件。');
if (args.includes('--check') || !todo.length) process.exit(0);
const home = path.join(root, '.updates', String(Date.now()));
await mkdir(home, { recursive: true, mode: 0o700 });
const changed = [];
try {
  await writeFile(
    path.join(home, 'files.json'),
    JSON.stringify(
      todo.map(({ name, existing }) => ({ name, existing })),
      null,
      2
    )
  );
  for (const item of todo) {
    const { src, dest, name, existing } = item,
      bak = path.join(home, name);
    if (existing) {
      await mkdir(path.dirname(bak), { recursive: true });
      await copyFile(dest, bak);
    }
    await mkdir(path.dirname(dest), { recursive: true });
    const tmp = dest + '.wx2md-' + process.pid;
    await copyFile(src, tmp);
    try {
      await rename(tmp, dest);
    } catch (e) {
      await unlink(tmp).catch(() => {});
      throw e;
    }
    changed.push(item);
    if (name.endsWith('.sh')) await chmod(dest, 0o755);
  }
  const check = spawnSync(
    process.execPath,
    [
      '--no-warnings',
      '--input-type=module',
      '-e',
      "import './src/archive.mjs';import './src/tools.mjs';import './src/feishu.mjs';import './src/store.mjs';"
    ],
    { cwd: root, stdio: 'inherit' }
  );
  if (check.status !== 0) throw Error('更新后组件加载检查失败');
  console.log('更新完成。备份位于 ' + home + '。现在可以启动软件。');
} catch (e) {
  for (const { name, dest, existing } of changed.reverse()) {
    if (existing) await copyFile(path.join(home, name), dest);
    else await unlink(dest);
  }
  throw e;
}
