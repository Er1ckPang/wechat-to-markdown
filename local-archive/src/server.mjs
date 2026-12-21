import { runCapture } from './run-capture.mjs';
import { createLanAccess } from './lan-access.mjs';
import { formats } from './formats.mjs';
import { toolbox } from './tools.mjs';
import http from 'node:http';
import { mkdir, readFile, writeFile, rename, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { Store } from './store.mjs';
import { Worker } from './worker.mjs';
import { FeishuReceiver } from './feishu.mjs';
import { extractArticleUrls } from './urls.mjs';
import { screenshotViewer } from './html.mjs';
import { validateBatch, concurrency, MAX_BATCH_SIZE } from './limits.mjs';
import { receiveImport, removeImport } from './browser-import.mjs';
import { FeishuReceipts } from './feishu-receipts.mjs';
import { prepareNasSocket } from './nas.mjs';
import { defaultNasSyncConfig, publicNasSyncConfig, validateNasSyncInput, encryptSecret, NasSyncer } from './nas-sync.mjs';
import { archiveChoices, changeRecord } from './record-actions.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const packageInfo = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const version = packageInfo.releaseVersion || packageInfo.version;
const dataDir = path.join(root, 'data');
const configFile = path.join(dataDir, 'config.json');
const nasMode = process.env.WX2MD_NAS === '1';
const socketPath = nasMode ? await prepareNasSocket(root) : null;
if (nasMode) process.umask(0o077);
await mkdir(dataDir, { recursive: true });
const defaults = { formats:formats(), archiveDir: path.join(root, 'archives'), screenshotScale: 3, browser: 'auto', showBrowser: false, concurrency: 'auto',
  feishu: { enabled: false, appId: '', appSecret: '', allowedSenders: [], replyResults: true },
  nasSync: defaultNasSyncConfig() };
let config;
try { const raw = JSON.parse(await readFile(configFile, 'utf8')); config = { ...defaults, ...raw, feishu: { ...defaults.feishu, ...raw.feishu }, nasSync: { ...defaults.nasSync, ...raw.nasSync } }; }
catch (error) { if (error.code !== 'ENOENT') throw new Error('本地设置文件损坏，请保留备份后修复 data/config.json。'); config = structuredClone(defaults); }
if (nasMode) Object.assign(config, { archiveDir: defaults.archiveDir, browser: 'chromium', showBrowser: false, nasMode });
else delete config.nasMode;
const store = new Store(path.join(dataDir, 'jobs.sqlite'));
const port = Number(process.env.WX2MD_PORT || (nasMode ? 17881 : 17880));
const lanEnabled = process.env.WX2MD_LAN === '1';
const lanPort = Number(process.env.WX2MD_LAN_PORT || (nasMode ? port : 17881));
const origin = `http://127.0.0.1:${port}`;
const receipts = new FeishuReceipts(store, () => config, {recordsUrl: nasMode ? '' : origin+'/records.html'});
const nasSyncer = new NasSyncer({ dataDir, getConfig: () => config });
const worker = new Worker(store, () => config, {onSettled:()=>{receipts.kick(); if (!nasMode) nasSyncer.kick();}});
const receiver = new FeishuReceiver(store, () => worker.kick(), () => config, {onQueued:()=>receipts.kick()});
function feishuStatus() { return {...receiver.status(),receipts:receipts.status()}; }
const token = randomBytes(32).toString('hex');
await writeFile(path.join(dataDir, 'api-token.txt'), token, { mode: 0o600 });
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.avif': 'image/avif', '.bmp': 'image/bmp' };
function json(res, status, value) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); }
function publicConfig() { const value = structuredClone(config); value.feishu.hasSecret = !!value.feishu.appSecret; delete value.feishu.appSecret; value.nasSync = publicNasSyncConfig(config.nasSync); return value; }
function authorized(req, secret) {
  const supplied = String(req.headers['x-wx2md-token'] || String(req.headers.authorization || '').replace(/^Bearer /, ''));
  return Buffer.byteLength(supplied) === secret.length && timingSafeEqual(Buffer.from(supplied), Buffer.from(secret));
}
async function body(req) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > 1024 * 1024) throw new Error('提交内容超过 1 MB，请缩短消息或拆分提交。'); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new Error('提交格式无效。'); }
}
function openFolder(directory) {
  const command = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(command, [directory], { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => {}); child.unref();
}
async function serveFile(res, filename, archive = false) {
  const info = await stat(filename);
  if (!info.isFile()) throw new Error('文件不存在。');
  const type = mime[path.extname(filename)] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': type, 'Content-Length': info.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    ...(archive ? { 'Content-Security-Policy': `sandbox allow-same-origin${path.extname(filename) === '.html' ? ' allow-popups allow-popups-to-escape-sandbox allow-downloads' : ''}; default-src 'none'; img-src data: blob: 'self'; style-src 'unsafe-inline' data:; font-src data:; media-src data:;` } : {})
  });
  createReadStream(filename).on('error', () => res.destroy()).pipe(res);
}

let repairing = '';
const tools=await toolbox({store,worker,dataDir,json,body});
async function handle(req, res, lanToken) {
  try {
    if (!lanToken && req.headers.host !== `127.0.0.1:${port}`) return json(res, 403, { error: '请使用本机 127.0.0.1 地址。' });
    if (!lanToken && req.headers.origin && req.headers.origin !== origin) return json(res, 403, { error: '不接受其他网站提交。' });
    if (req.headers['sec-fetch-site'] === 'cross-site') return json(res, 403, { error: '不接受跨站访问。' });
    const url = new URL(req.url, origin);
    const pathname = url.pathname;
    if (req.method === 'GET' && pathname === '/health') return json(res, 200, { app: 'wx2md-local', version, root, ...(nasMode ? { nasMode } : {}) });
    if (req.method === 'GET' && pathname === '/api/session') return json(res, 200, { token:lanToken || token, lan:!!lanToken, nasMode });
    if (pathname.startsWith('/api/') && !authorized(req,lanToken || token)) return json(res, 403, { error: '页面连接已过期，请刷新。' });
    if (req.method==='GET' && pathname.startsWith('/download/')) return await tools.download(pathname.slice(10),res);
    if (repairing && req.method==='POST' && (pathname.startsWith('/api/tools/') || pathname==='/api/stop' || pathname.startsWith('/api/jobs/'+repairing+'/'))) return json(res,409,{error:'正在修复归档，请稍后再试。'});
    if (pathname.startsWith('/api/tools/')) return await tools.handle(req,res,url,config);
    if (req.method === 'GET' && pathname === '/api/status') return json(res, 200, { version, root, nasMode, lan:!!lanToken, mainRssMiB: Math.round(process.memoryUsage.rss()/1048576), config: publicConfig(), feishu: feishuStatus(), nasSync: nasSyncer.status(), jobs: store.active(), stats: store.stats(), worker: worker.status(), maxBatchSize: MAX_BATCH_SIZE, busy: worker.busy, archiveDir: config.archiveDir });
    if (req.method === 'GET' && pathname === '/api/jobs') return json(res, 200, store.records(Object.fromEntries(url.searchParams)));
    const recordAction = /^\/api\/jobs\/([a-f0-9-]+)\/(matches|link|handle|reopen|delete)$/.exec(pathname);
    if (recordAction) {
      const [,id,action] = recordAction;
      const job = store.get(id);
      if (!job) return json(res,404,{error:'记录不存在，请刷新。'});
      if (req.method === 'GET' && action === 'matches') return json(res,200,{choices:await archiveChoices(store,job)});
      if (req.method !== 'POST' || action === 'matches') return json(res,405,{error:'请求方式不支持。'});
      const input = await body(req);
      if (tools.busy || repairing) return json(res,409,{error:'正在导入、导出、转换或修复，请稍后再操作。'});
      return json(res,200,await changeRecord(store,id,action,input));
    }
    const jobDetail = /^\/api\/jobs\/([a-f0-9-]+)$/.exec(pathname);
    if (req.method === 'GET' && jobDetail) {
      const job = store.get(jobDetail[1]); if (!job) return json(res,404,{error:'任务不存在。'});
      return json(res,200,{id:job.id,url:job.url,status:job.status,resolved_url:job.metadata?.resolved_url});
    }
    if (req.method === 'POST' && pathname === '/api/browser-import') {
      const descriptor = await receiveImport(req,url.searchParams.get('filename') || '');
      try {
        const job = store.enqueueImport(url.searchParams.get('url') || '',descriptor,url.searchParams.get('jobId') || '');
        worker.kick(); return json(res,202,{job});
      } catch(error) { await removeImport(descriptor); throw error; }
    }
    if (req.method === 'POST' && pathname === '/api/jobs') {
      const input = await body(req);
      const urls = extractArticleUrls(input.text || input.url || '');
      if (!urls.length) throw new Error('没有找到可保存的文章链接。支持公众号、知乎专栏或回答、CSDN、博客园和普通文章网页。');
      validateBatch(urls);
      const results = store.enqueueBatch(urls, !!input.force, input.draft===true);
      worker.kick(); return json(res, 202, { results });
    }
    if (req.method === 'POST' && pathname === '/api/simulate-message') {
      const input = await body(req); const urls = extractArticleUrls(input.text || '');
      if (!urls.length) throw new Error('测试消息需要包含可保存的文章链接。');
      validateBatch(urls);
      const result = store.enqueueMessage('simulation:' + randomUUID(), urls, 'message-test');
      worker.kick(); return json(res, 202, result);
    }
    if (req.method === 'POST' && pathname === '/api/config') {
      const input = await body(req);
      const next = structuredClone(config);
      if (!nasMode && typeof input.archiveDir === 'string' && input.archiveDir.trim()) next.archiveDir = path.resolve(input.archiveDir.trim());
      if (input.formats !== undefined) next.formats=formats(input.formats);
      if (input.screenshotScale !== undefined) { const scale = Number(input.screenshotScale); if (![1, 2, 3, 4].includes(scale)) throw new Error('请选择 1 至 4 倍截图清晰度。'); next.screenshotScale = scale; }
      if (!nasMode && input.showBrowser !== undefined) next.showBrowser = !!input.showBrowser;
      if (input.concurrency !== undefined) next.concurrency = input.concurrency==='auto' ? 'auto' : concurrency(input.concurrency);
      if (input.feishu) {
        next.feishu.enabled = !!input.feishu.enabled;
        if (input.feishu.replyResults !== undefined) next.feishu.replyResults = !!input.feishu.replyResults;
        next.feishu.appId = String(input.feishu.appId || '').trim();
        if (input.feishu.clearSecret) next.feishu.appSecret = '';
        else if (input.feishu.appSecret) next.feishu.appSecret = String(input.feishu.appSecret).trim();
        next.feishu.allowedSenders = String(input.feishu.allowedSenders || '').split(/[\s,，]+/).filter(Boolean);
        if (next.feishu.enabled && (!next.feishu.appId || !next.feishu.appSecret)) throw new Error('启用飞书前请填写 App ID 和 App Secret。');
      }
      if (!nasMode && input.nasSync) {
        next.nasSync = validateNasSyncInput(input.nasSync, config.nasSync);
        delete next.nasSync.password;
        if (input.nasSync.clearPassword) next.nasSync.passwordEnc = '';
        else if (input.nasSync.password) next.nasSync.passwordEnc = await encryptSecret(dataDir, String(input.nasSync.password));
      }
      await mkdir(next.archiveDir, { recursive: true });
      await writeFile(configFile + '.tmp', JSON.stringify(next, null, 2), { mode: 0o600 });
      await rename(configFile + '.tmp', configFile);
      const feishuChanged = JSON.stringify(config.feishu) !== JSON.stringify(next.feishu);
      config = next;
      worker.kick();
      if (feishuChanged) {receiver.start();receipts.retry();}
      return json(res, 200, { config: publicConfig(), feishu: feishuStatus(), nasSync: nasSyncer.status() });
    }
    if (req.method === 'POST' && pathname === '/api/nas-sync/test') {
      if (nasMode) return json(res, 409, { error: 'NAS 模式无需向自身同步。' });
      const input = await body(req);
      const candidate = validateNasSyncInput({ ...input, enabled: false }, config.nasSync);
      if (input.clearPassword) candidate.passwordEnc = '';
      else if (input.password) candidate.password = String(input.password);
      return json(res, 200, await nasSyncer.testConnection(candidate));
    }
    if (req.method === 'POST' && pathname === '/api/nas-sync/run') {
      if (nasMode) return json(res, 409, { error: 'NAS 模式无需向自身同步。' });
      const result = await nasSyncer.syncNow();
      return json(res, result.ok === false ? 400 : 200, { ...result, nasSync: nasSyncer.status() });
    }
    if (req.method === 'POST' && pathname === '/api/feishu/reconnect') { receiver.start();receipts.retry();return json(res, 200, feishuStatus()); }
    if (req.method === 'POST' && pathname === '/api/feishu/receipts/retry') {receipts.retry();return json(res,200,receipts.status());}
    const jobAction = /^\/api\/jobs\/([a-f0-9-]+)\/(retry|verify|folder|labels|repair)$/.exec(pathname);
    if (req.method === 'POST' && jobAction) {
      if (nasMode && jobAction[2] === 'verify') return json(res, 409, { error: '请在日常浏览器打开正文，保存单个网页后从保存记录导入。' });
      if (nasMode && jobAction[2] === 'folder') return json(res, 409, { error: '请在飞牛文件管理中查看部署目录下的 archives/。' });
      const job = store.get(jobAction[1]); if (!job) throw new Error('任务不存在。');
      if (jobAction[2] === 'repair') {
        const input = await body(req);
        if (repairing || tools.busy) return json(res,409,{error:'当前有其他修复或迁移任务，请稍后再试。'});
        repairing = job.id;
        try {
          const options={dataDir,config,version,includeMedia:input.includeMedia===true};
          const result = nasMode
            ? await runCapture('repair',{id:job.id,...options},()=>{},fn=>worker.captureSlot.run(fn))
            : await (await import('./repair.mjs')).repairArchive(store,job.id,options);
          if (!nasMode) nasSyncer.kick();
          return json(res,200,result);
        } finally { repairing = ''; }
      }
      if(jobAction[2]==='labels')return json(res,200,store.classify(job.id,await body(req)));
      if (['retry','verify'].includes(jobAction[2])) { const result = store.retry(job.id, { verification:jobAction[2] === 'verify' }); worker.kick(); return json(res, 202, result); }
      if (!job.output_dir) throw new Error('任务尚未生成文件。');
      openFolder(job.output_dir); return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/open-archive') {
      if (nasMode) return json(res, 409, { error: '请在飞牛文件管理中查看部署目录下的 archives/。' });
      await mkdir(config.archiveDir, { recursive: true }); openFolder(config.archiveDir); return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && pathname === '/api/stop') {
      if (nasMode) return json(res, 409, { error: '请通过飞牛 Docker 项目停止容器。' });
      if (worker.busy || tools.busy) return json(res, 409, { error: '正在保存文章，请等待完成后再停止。' });
      json(res, 200, { ok: true }); setTimeout(shutdown, 250); return;
    }
    const viewerPath = /^\/view\/([a-f0-9-]+)\/(mobile|desktop)$/.exec(pathname);
    if (req.method === 'GET' && viewerPath) {
      const job = store.get(viewerPath[1]);
      const profile = job?.metadata?.screenshot_profiles?.[viewerPath[2]];
      if (!profile || !job.output_dir) return json(res, 404, { error:'长图不存在。' });
      const label = viewerPath[2] === 'mobile' ? '手机' : '电脑';
      const html = screenshotViewer({title:`${job.title} · ${label}`}, [`/files/${job.id}/${encodeURIComponent(profile.file)}`], job.metadata.screenshot_scale, null);
      res.writeHead(200, {'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
        'Content-Security-Policy':"sandbox allow-same-origin allow-downloads; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline';"});
      return res.end(html);
    }
    const archivePath = /^\/files\/([a-f0-9-]+)\/(.+)$/.exec(pathname);
    if (req.method === 'GET' && archivePath) {
      const job = store.get(archivePath[1]); if (!job?.output_dir) return json(res, 404, { error: '保存文件不存在。' });
      const relative = decodeURIComponent(archivePath[2]);
      const namedOutput = job.metadata?.format_version >= 4 && Object.values(job.metadata.file_names || {}).includes(relative) && path.basename(relative) === relative && !/[\\/]/.test(relative);
      const localImage = job.metadata?.format_version >= 4 && /^images\/\d+\.(?:png|jpg|webp|gif|svg|avif|bmp)$/.test(relative) && job.metadata.image_files?.some(image => image.path === relative);
      const legacyOutput = job.metadata?.format_version < 4 || !job.metadata?.format_version;
      if (!namedOutput && !localImage && !(legacyOutput && /^(?:article\.md|markdown\.html|original(?:-singlefile)?\.html|images\.html|screenshots\.html|original(?:-\d{3})?\.png|metadata\.json|images\/\d+\.(?:png|jpg|webp|gif|svg|avif|bmp))$/.test(relative))) return json(res, 404, { error: '文件不存在。' });
      return await serveFile(res, path.join(job.output_dir, relative), true);
    }
    if (req.method === 'GET' && ['/', '/session.js', '/formats.js','/tools.js','/screenshots.html','/transfer.html','/update-guide.html','/app.js', '/records.html', '/records.js', '/job-ui.js', '/style.css', '/guide.html', '/mac-guide.html', '/mac-nas-guide.html', '/sites-guide.html', '/singlefile-guide.html', '/feishu-receipts-guide.html', '/fnos-guide.html','/nas-browser-guide.html'].includes(pathname)) {
      return await serveFile(res, path.join(root, 'public', pathname === '/' ? 'index.html' : pathname.slice(1)));
    }
    return json(res, 404, { error: '地址不存在。' });
  } catch (error) {
    if (!res.headersSent) json(res, 400, { error: error.code === 'ENOENT' ? '文件不存在。' : error.message });
    else res.destroy();
  }
}
const server = http.createServer(handle);
const lanServer = lanEnabled ? http.createServer({headersTimeout:15000,connectionsCheckingInterval:5000},
  await createLanAccess({dataDir,port:lanPort,handle,servePublic:(res,file)=>serveFile(res,path.join(root,'public',file))})) : null;
if (lanServer) {
  lanServer.requestTimeout=2*60*60*1000;
  lanServer.maxConnections=64;
  lanServer.setTimeout(15*60*1000);
}
server.requestTimeout=2*60*60*1000;
let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return; shuttingDown = true;
  worker.stop(); receiver.stop();
  const close = listener => new Promise(done=>listener.close(done));
  Promise.allSettled([receipts.stop(), close(server), ...(lanServer ? [close(lanServer)] : [])]).then(()=>{
    if (!worker.busy && !tools.busy && !repairing) {store.close();process.exit(0);}
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
for (const listener of [server,lanServer].filter(Boolean)) listener.on('error', error => { console.error(error.code === 'EADDRINUSE' ? '端口已被占用；如果工具已启动，请直接打开本地页面。' : error.message); process.exit(1); });
function started() {
  console.log(nasMode ? `NAS 归档服务 v${version} 已启动 · 管理套接字 ${socketPath}` : `在线文章本地保存已启动：${origin}`);
  worker.start(); receiver.start();receipts.start();
}
if (socketPath) server.listen(socketPath, () => {
  if (!lanServer) return started();
  lanServer.listen(lanPort, '0.0.0.0', () => {
    console.log('局域网管理已启用，端口 '+lanPort+'。首次设置码见 data/admin-setup.txt。请勿开放到公网。');
    started();
  });
});
else server.listen(port, '127.0.0.1', () => {
  if (!lanServer) return started();
  lanServer.listen(lanPort, '0.0.0.0', () => {
    console.log('局域网管理已启用，端口 '+lanPort+'。首次设置码见 data/admin-setup.txt。请勿开放到公网。');
    started();
  });
});
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
