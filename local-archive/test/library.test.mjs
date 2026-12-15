import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, mkdir, readdir, readFile, writeFile, rm } from 'node:fs/promises';
import { Store } from '../src/store.mjs';
import { formats } from '../src/formats.mjs';
import { importRecords, exportZip } from '../src/transfer.mjs';
import { convert } from '../src/convert.mjs';
import { articleKey, hash } from '../src/urls.mjs';
import { inspectReceiptJob } from '../src/feishu-receipts.mjs';

async function fixture(t) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'wx2md-library-'));
  const extra = [],
    db = (name) => new Store(path.join(home, name, 'data/jobs.sqlite'));
  const store = db('old'),
    target = db('new');
  t.after(async () => {
    for (const conn of extra) conn.close();
    store.close();
    target.close();
    await rm(home, { recursive: true, force: true });
  });
  return { home, store, target, extra };
}
test('标准、轻量、完整、自定义校验，未启动的记录不会自动进入队列', async (t) => {
  const { store } = await fixture(t);
  assert.deepEqual(formats(), ['markdown', 'images', 'metadata', 'html']);
  assert.equal(formats('light').length, 3);
  assert.equal(formats('full').length, 6);
  assert.deepEqual(formats(['desktop', 'desktop']), ['desktop']);
  for (const bad of [[], ['oops'], 'constructor', null]) assert.throws(() => formats(bad));
  const [{ job }] = store.enqueueBatch(['https://example.org/post'], false, true);
  assert.equal(store.next(), null);
  store.classify(job.id, { category: '研究', tags: '待看，设计,设计' });
  assert.equal(store.records({ tag: '设计', category: '研究', status: 'draft' }).matched, 1);
  store.retry(job.id);
  assert.equal(store.next().id, job.id);
});
test('1.4 跨平台路径重建、文件校验、去重、分组筛选 ZIP 往返和草稿', async (t) => {
  const { home, store, target, extra } = await fixture(t),
    url = 'https://mp.weixin.qq.com/s/sample';
  const dir = path.join(home, 'old', 'archives', '账号', 'post');
  await mkdir(path.join(dir, 'images'), { recursive: true });
  const files = { '例.md': '![图](images/001.jpg)', '例.html': '<p>静态正文</p>', 'images/001.jpg': 'bytes' };
  const info = {};
  for (const [name, content] of Object.entries(files)) {
    await writeFile(path.join(dir, name), content);
    info[name] = { sha256: hash(content), bytes: Buffer.byteLength(content) };
  }
  const { job } = store.enqueue(url);
  store.update(job.id, {
    status: 'completed',
    title: '例',
    output_dir: 'D:\\old\\archives\\账号\\post',
    metadata: {
      author: '作者',
      account: '账号',
      site: 'wechat',
      tool_version: '1.4.0.p',
      file_names: { markdown: '例.md', html: '例.html', metadata: '例_metadata.json' },
      files: info,
      image_files: [{ path: 'images/001.jpg' }],
      offline_check: { bodyPresent: true }
    }
  });
  store.classify(job.id, { category: '技术', tags: '数据库，阅读' });
  store.enqueue('https://example.org/wait');
  const root = path.join(home, 'new', 'articles'),
    args = { source: path.join(home, 'old'), selection: 'standard' };
  const stats = await importRecords(target, root, args);
  assert.equal(stats.count, 2);
  assert.equal(stats.drafts, 1);
  assert.equal((await importRecords(target, root, args)).duplicates, 2);
  assert.equal(target.next(), null);
  const row = target.get(
    target.records({ category: '技术', author: '作者', account: '账号', tag: '数据库' }).jobs[0].id
  );
  assert.ok(row.output_dir.startsWith(root));
  assert.equal(row.article_key, articleKey(url + '?from=test'));
  assert.equal((await inspectReceiptJob(row)).resultStatus, 'completed');
  const zip = path.join(home, 'x.zip');
  assert.equal((await exportZip(target, { category: '技术' }, 'light', zip)).count, 1);
  const empty = new Store(path.join(home, 'third.sqlite'));
  extra.push(empty);
  assert.equal(
    (await importRecords(empty, path.join(home, 'final'), { zip, selection: ['markdown', 'images'] })).count,
    1
  );
  const last = empty.list()[0];
  assert.deepEqual(last.tags, ['数据库', '阅读']);
  assert.deepEqual((await readdir(last.output_dir)).sort(), ['images', '例.md']);
  assert.equal((await inspectReceiptJob(last)).resultStatus, 'completed');
  await writeFile(path.join(row.output_dir, '例.md'), 'altered');
  await assert.rejects(
    exportZip(target, { group: 'saved' }, 'standard', path.join(home, 'err.zip')),
    /文件内容已改变/
  );
  store.update(job.id, { metadata: { file_names: { markdown: '../unsafe.md' } } });
  const bad = new Store(path.join(home, 'bad.sqlite'));
  extra.push(bad);
  assert.equal((await importRecords(bad, path.join(home, 'bad'), args)).skipped, 1);
});
test('本地 HTML 断网渲染双视图，脚本和远程资源不执行', { timeout: 60000 }, async (t) => {
  const { home } = await fixture(t),
    input = path.join(home, 'input.html');
  await writeFile(
    input,
    '<!doctype html><meta charset="utf-8"><title>示例</title><article><h1>标题</h1><p style="height:1250px">正文</p><img src="https://example.invalid/a.png"></article><script>document.body.remove()</script>'
  );
  const result = await convert({
    input,
    directory: home,
    config: {},
    names: ['mobile', 'desktop'],
    scale: 1,
    slot: (f) => f(),
    progress: () => {}
  });
  assert.equal(result.files.length, 2);
  assert.ok(result.warnings.some((w) => w.includes('缺少')));
  for (const file of result.files) {
    const b = await readFile(file);
    assert.equal(b.toString('ascii', 1, 4), 'PNG');
    assert.ok(b.readUInt32BE(20) > 1200);
  }
});
