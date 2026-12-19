import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, rename, lstat, readdir, readFile, writeFile, realpath, mkdtemp } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { crc32 } from 'node:zlib';
import path from 'node:path';
import yazl from 'yazl';
import yauzl from 'yauzl';
import { formats } from './formats.mjs';
import { queryRecords } from './record-query.mjs';
import { articleUrl, articleKey, articleSite, safeName } from './urls.mjs';

const supported = {
  html: /^[^/]+\.html$/i,
  markdown: /^[^/]+\.md$/i,
  metadata: /^[^/]*metadata\.json$/i,
  mobile: /^[^/]+\.png$/i,
  desktop: /^[^/]+\.png$/i,
  images: /^images\/\d+\.(?:png|jpg|webp|gif|svg|avif|bmp)$/i
};
const complete = (row) => ['completed', 'partial'].includes(row.status);
const part = (value) =>
  String(value || '')
    .replaceAll('\\', '/')
    .split('/')
    .filter(Boolean);
const sizeLimit = 2 ** 31;
const jsonLimit = 16 * 1024 * 1024;
const isDir = async (p) => (await lstat(p).catch(() => null))?.isDirectory();
function validate(name, kind) {
  if (
    !supported[kind]?.test(name) ||
    name.length > 190 ||
    /[\\<>:"|?*\x00-\x1f]/.test(name) ||
    name.split('/').some((v) => v === '.' || v === '..' || safeName(v, 200) !== v.normalize('NFC'))
  )
    throw new Error('不安全或不支持的文件名 ' + name);
}
async function localFile(dir, name) {
  const file = path.resolve(dir, name),
    info = await lstat(file);
  if (!info.isFile() || (await realpath(file)) !== path.join(await realpath(dir), name))
    throw new Error('不允许链接或特殊文件');
  if (!info.size || info.size > sizeLimit) throw new Error('文件为空或超过 2 GiB');
  return file;
}
async function digest(file) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk);
    bytes += chunk.length;
  }
  return { bytes, sha256: hash.digest('hex') };
}
function cleanMeta(m) {
  const result = {};
  for (const k of [
    'tool',
    'tool_version',
    'qr_links',
    'recovered_images',
    'media',
    'repair',
    'title',
    'account',
    'author',
    'published_at',
    'site',
    'site_name',
    'article_kind',
    'extraction',
    'original_url',
    'resolved_url',
    'saved_at',
    'timezone',
    'link_state',
    'source',
    'browser',
    'platform',
    'screenshot_scale',
    'screenshot_profiles',
    'html_images',
    'markdown_images',
    'markdown_structure',
    'warnings',
    'offline_check',
    'failed_images',
    'failed_resources',
    'migrations',
    'image_files'
  ]) {
    if (m[k] != null) result[k] = m[k];
  }
  if (result.resolved_url)
    try {
      result.resolved_url = articleUrl(result.resolved_url);
    } catch {
      delete result.resolved_url;
    }
  if (!Array.isArray(result.warnings)) result.warnings = [];
  if (['failed','needs_manual','invalid'].includes(m.resolution?.status) && !m.resolution.target) {
    const r=m.resolution;
    result.resolution={status:r.status,stage:String(r.stage||'').slice(0,200),error:String(r.error||'').slice(0,2000),
      note:String(r.note||'').slice(0,200),at:date(r.at)};
  }
  return result;
}
function selectedMeta(row, chosen, files) {
  const m = cleanMeta(row.metadata || {}),
    names = {},
    images = [],
    profiles = {};
  for (const [name, info] of Object.entries(files)) {
    if (info.kind === 'images') {
      const old = m.image_files?.find((i) => i.path === name);
      images.push({ ...old, path: name, sha256: info.sha256, bytes: info.bytes });
    } else names[info.kind] = name;
  }
  if (chosen.includes('metadata')) names.metadata = safeName(row.title || m.title, 66) + '_metadata.json';
  for (const k of ['mobile', 'desktop'])
    if (names[k]) profiles[k] = { ...m.screenshot_profiles?.[k], file: names[k] };
  if (!names.html) {
    delete m.offline_check;
    delete m.media;
    delete m.html_images;
  }
  if (!names.markdown) delete m.markdown_images;
  else if (m.markdown_images)
    m.markdown_images = { ...m.markdown_images, paths: images.map((i) => i.path), count: images.length };
  return {
    ...m,
    title: String(row.title || m.title || '未命名'),
    original_url: row.url,
    site: articleSite(row.url).platform,
    status: row.status,
    format_version: 4,
    formats: chosen.filter((k) => names[k] || (k === 'images' && images.length)),
    file_names: names,
    files,
    html_files: names.html ? [names.html] : [],
    image_files: images,
    screenshot_profiles: profiles,
    screenshots: Object.values(profiles).map((v) => v.file)
  };
}
async function catalog(row, dir) {
  const m = row.metadata || {},
    n = m.file_names || {},
    list = [];
  const entries = await readdir(dir);
  const legacy = !m.file_names;
  const names = legacy
    ? {
        markdown: 'article.md',
        html: entries.includes('original-singlefile.html') ? 'original-singlefile.html' : 'original.html',
        mobile: 'original.png'
      }
    : n;
  for (const kind of ['markdown', 'html', 'mobile', 'desktop']) {
    const name = names[kind];
    if (name && (!legacy || entries.includes(name))) list.push({ kind, name });
  }
  const paths = (m.image_files || []).map((i) => i.path).filter(Boolean);
  if (!paths.length && entries.includes('images') && (await isDir(path.join(dir, 'images')))) {
    for (const name of await readdir(path.join(dir, 'images')))
      if (supported.images.test('images/' + name)) paths.push('images/' + name);
  }
  for (const name of paths) list.push({ kind: 'images', name });
  return list.map((e) => ({ ...e, ...{ bytes: m.files?.[e.name]?.bytes, sha256: m.files?.[e.name]?.sha256 } }));
}
function subset(list, chosen) {
  const used = new Set();
  return list.filter(({ kind, name }) => {
    if (!Object.hasOwn(supported, kind) || kind === 'metadata') throw new Error('文件类型无效');
    validate(name, kind);
    const key = name.toLowerCase();
    if (used.has(key) || (kind !== 'images' && used.has(kind))) throw new Error('文件名或类型重复');
    used.add(key);
    used.add(kind);
    return chosen.includes(kind);
  });
}
function portableRow(row) {
  return {
    url: articleUrl(row.url),
    source: String(row.source || 'manual').slice(0, 60),
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
    title: row.title,
    error: row.error,
    category: row.category || '',
    tags: row.tags || []
  };
}
export async function exportZip(store, filters, selection, dest, progress = () => {}) {
  const chosen = formats(selection);
  // A link refers to one archive. Never emit a dangling local job ID or duplicate its files.
  const aliases = new Map(store.db.prepare("SELECT id,json_extract(metadata,'$.resolution.target') target FROM jobs WHERE status='linked'").all().map(r=>[r.id,r.target]));
  const ids = [...new Set(queryRecords(store, filters, true).map(id=>aliases.get(id)||id))];
  if (!ids.length) throw new Error('当前条件下没有记录。');
  const zip = new yazl.ZipFile(),
    output = createWriteStream(dest, { flags: 'wx', mode: 0o600 });
  zip.on('error', (error) => zip.outputStream.destroy(error));
  let problem;
  const done = pipeline(zip.outputStream, output).catch((e) => {
    problem = e;
  });
  const summary = { count: 0, skipped: 0, files: 0, issues: [] };
  const put = (key, v) => zip.addBuffer(Buffer.from(JSON.stringify(v, null, 2)), key);
  try {
    for (const id of ids) {
      if (problem) throw problem;
      const row = store.get(id),
        prefix = 'records/' + String(summary.count + 1).padStart(6, '0') + '/';
      const rec = portableRow(row),
        files = {};
      try {
        if (complete(row)) {
          const list = subset(await catalog(row, row.output_dir), chosen);
          for (const item of list) {
            const file = await localFile(row.output_dir, item.name),
              info = await digest(file);
            if (item.sha256 && item.sha256 !== info.sha256) throw new Error('文件内容已改变 ' + item.name);
            files[item.name] = { ...row.metadata.files?.[item.name], ...info, kind: item.kind };
          }
          if (!list.length && !chosen.includes('metadata')) throw new Error('没有选中的文件');
          rec.metadata = selectedMeta(row, chosen, files);
        } else rec.metadata = cleanMeta(row.metadata || {});
      } catch (e) {
        summary.skipped++;
        if (summary.issues.length < 15) summary.issues.push((row.title || row.url) + ' · ' + e.message);
        continue;
      }
      put(prefix + 'record.json', { ...rec, files });
      if (rec.metadata?.file_names?.metadata)
        put(prefix + 'files/' + rec.metadata.file_names.metadata, rec.metadata);
      for (const [name, info] of Object.entries(files)) {
        zip.addFile(path.join(row.output_dir, name), prefix + 'files/' + name, {
          compress: !['desktop', 'mobile', 'images'].includes(info.kind)
        });
        summary.files++;
      }
      progress(++summary.count + summary.skipped, ids.length);
    }
    if (!summary.count) throw new Error('没有可导出的内容。' + (summary.issues[0] || ''));
    put('wx2md.json', { schema: 1, formats: chosen, count: summary.count });
    zip.end();
    await done;
    if (problem) throw problem;
    return summary;
  } catch (e) {
    zip.outputStream.destroy();
    await done;
    throw e;
  }
}

async function openZip(file) {
  const zip = await new Promise((resolve, reject) =>
    yauzl.open(file, { lazyEntries: true, autoClose: false, strictFileNames: true }, (e, z) =>
      e ? reject(e) : resolve(z)
    )
  );
  const index = new Map();
  let total = 0;
  try {
    await new Promise((resolve, reject) => {
      zip
        .on('error', reject)
        .once('end', resolve)
        .on('entry', (e) => {
          const name = e.fileName;
          total += e.uncompressedSize;
          if (
            index.has(name) ||
            index.size > 500000 ||
            name.includes('\\') ||
            name.split('/').includes('..') ||
            e.isEncrypted() ||
            ((e.externalFileAttributes >>> 16) & 0xf000) === 0xa000 ||
            e.uncompressedSize > sizeLimit ||
            total > 256 * 2 ** 30
          )
            return reject(new Error('ZIP 路径重复、含链接、加密或超出安全限额。'));
          index.set(name, e);
          zip.readEntry();
        });
      zip.readEntry();
    });
    async function read(key, target) {
      const entry = index.get(key);
      if (!entry || (!target && entry.uncompressedSize > jsonLimit))
        throw new Error('ZIP 缺少文件或索引过大 ' + key);
      const stream = await new Promise((resolve, reject) =>
        zip.openReadStream(entry, (e, s) => (e ? reject(e) : resolve(s)))
      );
      const data = [];
      let crc = 0;
      const check = new Transform({
        transform(chunk, _, cb) {
          crc = crc32(chunk, crc);
          cb(null, chunk);
        }
      });
      if (target) await pipeline(stream, check, createWriteStream(target, { flags: 'wx' }));
      else
        await pipeline(stream, check, async (chunks) => {
          for await (const chunk of chunks) data.push(chunk);
        });
      if (crc !== entry.crc32) throw new Error('ZIP 校验失败 ' + key);
      if (!target) return JSON.parse(Buffer.concat(data).toString('utf8'));
    }
    const manifest = await read('wx2md.json');
    const records = [...index.keys()].filter((k) => /^records\/\d+\/record\.json$/.test(k));
    if (manifest.schema !== 1 || records.length !== manifest.count || !records.length)
      throw new Error('不是有效的 wx2md 迁移包');
    return {
      records,
      close: () => zip.close(),
      async get(key) {
        const row = await read(key);
        return {
          row,
          list: () => Object.entries(row.files).map(([name, info]) => ({ ...info, name })),
          copy: (name, file) => read(key.replace(/record\.json$/, 'files/' + name), file)
        };
      }
    };
  } catch (e) {
    zip.close();
    throw e;
  }
}

async function legacy(source) {
  if (!source || !path.isAbsolute(source)) throw new Error('请输入旧版软件目录的绝对路径。');
  let root = await realpath(source);
  if (await isDir(path.join(root, 'local-archive', 'data'))) root = path.join(root, 'local-archive');
  const db = new DatabaseSync(path.join(root, 'data/jobs.sqlite'), { readOnly: true });
  const archives = path.join(root, 'archives');
  const dirs = new Map();
  try {
    const records = db
      .prepare("SELECT id FROM jobs ORDER BY status IN ('completed','partial') DESC,created_at DESC,rowid DESC")
      .all();
    const get = db.prepare('SELECT * FROM jobs WHERE id=?');
    if (await isDir(archives))
      for (const account of await readdir(archives, { withFileTypes: true })) {
        if (!account.isDirectory() || account.name.startsWith('.')) continue;
        const base = path.join(archives, account.name);
        for (const article of await readdir(base, { withFileTypes: true }))
          if (article.isDirectory()) {
            dirs.set(article.name, dirs.has(article.name) ? null : path.join(base, article.name));
          }
      }
    return {
      records,
      close: () => db.close(),
      async get({ id }) {
        const row = get.get(id);
        row.metadata = JSON.parse(row.metadata || 'null');
        row.tags = JSON.parse(row.tags || '[]');
        const [account, name] = part(row.output_dir).slice(-2);
        let dir;
        if (complete(row)) {
          if (!name || !account || [account, name].some((v) => v === '..' || v === '.' || v.includes(':')))
            throw new Error('原记录目录无效');
          const candidate = path.join(archives, account, name);
          dir = (await isDir(candidate)) ? candidate : dirs.get(name);
          if (!dir && path.isAbsolute(row.output_dir) && (await isDir(row.output_dir))) dir = row.output_dir;
          if (!dir) {
            const candidates = new Set([...dirs.values()].filter(Boolean));
            if (path.isAbsolute(row.output_dir) && (await isDir(path.dirname(row.output_dir)))) {
              for (const item of await readdir(path.dirname(row.output_dir), { withFileTypes: true })) {
                if (item.isDirectory() && !item.name.startsWith('.'))
                  candidates.add(path.join(path.dirname(row.output_dir), item.name));
              }
            }
            const matches = [];
            for (const candidate of candidates) {
              const file = row.metadata?.file_names?.metadata || 'metadata.json';
              validate(file, 'metadata');
              try {
                const m = JSON.parse(await readFile(await localFile(candidate, file), 'utf8'));
                if (m.original_url === row.url && m.saved_at === row.metadata?.saved_at) matches.push(candidate);
              } catch {}
            }
            if (matches.length === 1) dir = matches[0];
          }
          if (!dir) throw new Error('未找到旧文章目录 ' + name);
        }
        return {
          row,
          list: () => catalog(row, dir),
          async copy(name, file) {
            await pipeline(createReadStream(await localFile(dir, name)), createWriteStream(file, { flags: 'wx' }));
          }
        };
      }
    };
  } catch (e) {
    db.close();
    throw e;
  }
}
function identities(row) {
  const ids = [articleKey(row.url)];
  if (row.metadata?.resolved_url)
    try {
      ids.push(articleKey(row.metadata.resolved_url));
    } catch {}
  return ids;
}
function date(value) {
  return new Date(Number.isFinite(Date.parse(value)) ? Date.parse(value) : Date.now()).toISOString();
}
export async function importRecords(store, root, { zip, source, selection }, progress = () => {}) {
  const chosen = formats(selection),
    used = new Map();
  const summary = { count: 0, duplicates: 0, skipped: 0, issues: [], files: 0, drafts: 0 };
  const staging = path.join(path.resolve(root), '.staging');
  await mkdir(staging, { recursive: true });
  const from = zip ? await openZip(zip) : await legacy(source);
  try {
    for (const row of store.db
      .prepare("SELECT url,status,json_extract(metadata,'$.resolved_url') AS resolved_url FROM jobs")
      .iterate()) {
      for (const key of identities({ ...row, metadata: row }))
        if (!used.has(key) || complete(row)) used.set(key, row.status);
    }
    let n = 0;
    for (const key of from.records) {
      let temp,
        output,
        row,
        published = false;
      try {
        const item = await from.get(key);
        row = item.row;
        const rec = portableRow(row),
          ids = identities(row);
        if (
          ids.some(
            (id) =>
              used.has(id) &&
              (!complete(row) || ['completed', 'partial', 'pending', 'processing'].includes(used.get(id)))
          )
        ) {
          summary.duplicates++;
          continue;
        }
        const id = randomUUID(),
          created = date(rec.created_at),
          files = {};
        let status = rec.status,
          metadata = cleanMeta(row.metadata || {});
        if (complete(row)) {
          const list = subset(await item.list(), chosen);
          if (!list.length && !chosen.includes('metadata')) throw new Error('原文没有选中的文件');
          temp = await mkdtemp(path.join(staging, 'import-'));
          for (const file of list) {
            const target = path.join(temp, file.name);
            if (file.kind === 'images') await mkdir(path.dirname(target), { recursive: true });
            await item.copy(file.name, target);
            const info = await digest(target);
            if (
              !info.bytes ||
              (zip && !file.sha256) ||
              (file.sha256 && info.sha256 !== file.sha256) ||
              (file.bytes && info.bytes !== file.bytes)
            )
              throw new Error('文件校验失败 ' + file.name);
            files[file.name] = {
              ...info,
              kind: file.kind,
              ...(file.width ? { width: file.width, height: file.height } : {})
            };
          }
          metadata = selectedMeta(row, chosen, files);
          if (
            metadata.file_names.markdown &&
            !metadata.image_files.length &&
            /(?:\(|["'])\.?\/?images\//.test(await readFile(path.join(temp, metadata.file_names.markdown), 'utf8'))
          ) {
            metadata.warnings.push('此次迁移没有对应原图，Markdown 的本地图片引用可能无法显示。');
            status = metadata.status = 'partial';
          }
          if (!list.length) {
            status = metadata.status = 'partial';
            metadata.warnings.push('仅迁移了元信息，未包含正文文件。');
          }
          if (metadata.file_names.metadata)
            await writeFile(path.join(temp, metadata.file_names.metadata), JSON.stringify(metadata, null, 2), {
              flag: 'wx'
            });
          const account = safeName(metadata.account || metadata.author || metadata.site_name, 32);
          if (account.startsWith('.')) throw new Error('不支持隐藏目录名');
          const parent = path.join(root, account);
          await mkdir(parent, { recursive: true });
          if (!(await isDir(parent))) throw new Error('目标目录不能为链接');
          output = path.join(
            parent,
            created.slice(0, 10) + '_' + safeName(metadata.title, 48) + '_' + id.slice(0, 8)
          );
          if (
            ids.some((k) =>
              store.db
                .prepare(
                  "SELECT 1 FROM jobs WHERE article_key=? AND status IN ('completed','partial','processing','pending')"
                )
                .get(k)
            )
          ) {
            summary.duplicates++;
            output = null;
            continue;
          }
          await rename(temp, output);
          published = true;
          temp = null;
        } else if (!['invalid', 'needs_manual', 'failed'].includes(status) && !(status==='handled' && metadata.resolution)) status = 'draft';
        store.db.exec('BEGIN IMMEDIATE');
        try {
          store.db
            .prepare(
              'INSERT INTO jobs(id,article_key,url,source,status,created_at,updated_at,title,output_dir,metadata,error,stage) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)'
            )
            .run(
              id,
              ids[0],
              rec.url,
              rec.source,
              status,
              created,
              date(rec.updated_at),
              String(rec.title || metadata.title || ''),
              output || null,
              JSON.stringify(metadata),
              rec.error ? String(rec.error) : null,
              '迁移导入'
            );
          store.classify(id, rec);
          store.db.prepare('UPDATE jobs SET updated_at=? WHERE id=?').run(date(rec.updated_at), id);
          store.db.exec('COMMIT');
        } catch (e) {
          store.db.exec('ROLLBACK');
          throw e;
        }
        output = null;
        for (const k of ids) used.set(k, status);
        summary.count++;
        summary.files += Object.keys(files).length;
        if (status === 'draft') summary.drafts++;
      } catch (e) {
        summary.skipped++;
        if (summary.issues.length < 15)
          summary.issues.push((row?.title || row?.url || '记录') + ' · ' + e.message);
        if (published && output) await rm(output, { recursive: true, force: true });
      } finally {
        if (temp) await rm(temp, { recursive: true, force: true });
        progress(++n, from.records.length);
      }
    }
    return summary;
  } finally {
    from.close();
  }
}
