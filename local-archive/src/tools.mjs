import { createWriteStream, createReadStream } from 'node:fs';
import { mkdir, mkdtemp, rm, stat, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { runCapture } from './run-capture.mjs';

async function receive(req, filename, limit) {
  let n = 0;
  if (Number(req.headers['content-length']) > limit) throw new Error('上传文件超过大小限制。');
  await pipeline(
    req,
    new Transform({
      transform(chunk, _, callback) {
        n += chunk.length;
        callback(n > limit ? new Error('文件过大。') : null, chunk);
      }
    }),
    createWriteStream(filename, { flags: 'wx', mode: 0o600 })
  );
}
export async function toolbox({ store, worker, dataDir, json, body }) {
  const root = path.join(dataDir, 'tool-cache');
  await mkdir(root, { recursive: true });
  for (const e of await readdir(root, { withFileTypes: true })) {
    if (e.isDirectory() && /^task-[a-z0-9]{6}$/i.test(e.name))
      await rm(path.join(root, e.name), { recursive: true, force: true });
  }
  const downloads = new Map(),
    tasks = new Map();
  let active = false;
  return {
    get busy() {
      return active;
    },
    async download(key, res) {
      const file = downloads.get(key);
      if (!file) return json(res, 404, { error: '文件已过期，请重新生成。' });
      res.writeHead(200, {
        'Content-Length': (await stat(file)).size,
        'Content-Type': file.endsWith('.png') ? 'image/png' : 'application/zip',
        'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(path.basename(file)),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      createReadStream(file)
        .on('error', () => res.destroy())
        .pipe(res);
    },
    async handle(req, res, url, config) {
      const params = url.searchParams,
        type = url.pathname.split('/').pop();
      if (req.method === 'GET')
        return json(res, tasks.has(type) ? 200 : 404, tasks.get(type) || { error: '任务已过期。' });
      if (req.method !== 'POST' || !['export', 'import', 'convert'].includes(type))
        throw new Error('操作不可用。');
      if (active) throw new Error('已有迁移或长图任务运行，请稍后再试。');
      const id = randomUUID(),
        links = [],
        task = { stage: '准备文件', done: false };
      active = true;
      let dir;
      try {
        dir = await mkdtemp(path.join(root, 'task-'));
        let zip,
          input,
          opts = {};
        const format = params.get('upload');
        if (format === 'zip' && type === 'import') {
          zip = path.join(dir, 'import.zip');
          await receive(req, zip, 128 * 2 ** 30);
          opts.selection = params.get('formats')?.split(',');
        } else if (format === 'html' && type === 'convert') {
          input = path.join(dir, 'input.html');
          await receive(req, input, 128 * 1024 * 1024);
          opts = { names: params.get('names')?.split(',') || [], scale: Number(params.get('scale')) };
        } else opts = await body(req);
        const progress = (n, total) => {
          task.stage = total ? '正在处理 ' + n + ' / ' + total : n;
        };
        tasks.set(id, task);
        json(res, 202, { id });
        const offer = (file) => {
          const key = randomUUID();
          downloads.set(key, file);
          links.push(key);
          (task.downloads ??= []).push({ url: '/download/' + key, name: path.basename(file) });
        };
        if (type === 'export') {
          const file = path.join(dir, 'wx2md-' + new Date().toISOString().slice(0, 10) + '.zip');
          const {exportZip} = await import('./transfer.mjs');
          task.result = await exportZip(store, opts.filters || {}, opts.selection, file, progress);
          offer(file);
        } else if (type === 'import') {
          if (!zip && config.nasMode) throw new Error('飞牛请从桌面端导出迁移 ZIP 后上传。');
          const {importRecords} = await import('./transfer.mjs');
          task.result = await importRecords(
            store,
            config.archiveDir,
            { source: opts.source, zip, selection: opts.selection },
            progress
          );
        } else {
          const result = await runCapture('convert', {
            input,
            job: opts.job ? store.get(opts.job) : null,
            link: opts.link,
            names: opts.names || [],
            scale: opts.scale,
            directory: dir,
            config
          }, progress, fn => worker.captureSlot.run(fn));
          task.warnings = result.warnings;
          result.files.forEach(offer);
        }
        task.stage = '处理完成';
      } catch (e) {
        if (!res.headersSent) throw e;
        task.error = e.message;
      } finally {
        active = false;
        task.done = true;
        const clean = () => dir && rm(dir, { recursive: true, force: true }).catch(() => {});
        if (!links.length) await clean();
        setTimeout(() => {
          tasks.delete(id);
          links.forEach((k) => downloads.delete(k));
          if (links.length) void clean();
        }, 3600000).unref();
      }
    }
  };
}
