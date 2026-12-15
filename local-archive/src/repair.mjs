import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, copyFile, lstat, readdir, unlink } from 'node:fs/promises';
import { launchBrowser } from './browser.mjs';
import { inspectAssets } from './assets.mjs';
import { createResourcePolicy } from './network.mjs';
import { collectMedia, embedMedia, verifyMedia } from './media.mjs';
import { articleUrl, articleSite, hash } from './urls.mjs';
import { importedResourceKey } from './browser-import.mjs';

function info(bytes) { return {bytes:bytes.length,sha256:hash(bytes)}; }
const isMissing = e => { if (e.code !== 'ENOENT') throw e; return false; };
async function plainDirectory(dir) {
  const entry = await lstat(dir).catch(isMissing);
  if (entry && !entry.isDirectory()) throw Error('不能写入链接或非目录。');
  return !!entry;
}

export async function repairArchive(store, id, {dataDir,config,version,includeMedia=false}) {
  const job = store.get(id);
  const dir = job?.output_dir, m = structuredClone(job?.metadata);
  const {markdown,html,metadata} = m?.file_names || {};
  if (!dir || !['completed','partial'].includes(job.status) || !html || !await plainDirectory(dir))
    throw Error('请选择已有内嵌 HTML 的归档。');
  const original = new Map(), writes = new Map(), images = new Map();
  for (const [name,ext] of [[html,'.html'],[markdown,'.md'],[metadata,'.json']]) {
    if (!name) continue;
    if (typeof name !== 'string' || /[\\/:]/.test(name) || !name.endsWith(ext)) throw Error('归档文件名无效。');
    const file = path.join(dir,name), st = await lstat(file);
    if (!st.isFile() || st.size > 192*1024*1024) throw Error('文件不可用或超过修复大小限制。');
    const bytes = await readFile(file);
    if (name !== metadata && hash(bytes) !== m.files?.[name]?.sha256)
      throw Error('文件已被修改或缺少原始校验值，已保留现有文件。');
    if (name === metadata && hash(JSON.stringify(JSON.parse(bytes))) !== hash(JSON.stringify(job.metadata)))
      throw Error('元信息已被修改，已保留现有文件。');
    original.set(name,bytes);
  }
  const browser = await launchBrowser({...config,showBrowser:false});
  const fixed = new Set();
  let mediaChanged = false;
  try {
    const context = await browser.newContext({javaScriptEnabled:false,offline:true,serviceWorkers:'block'});
    await context.route('**/*',route=>route.abort());
    const page = await context.newPage();
    await page.setContent(original.get(html).toString(),{timeout:30000});
    const failures = m.failed_images || [];
    const {links,recovered} = await inspectAssets(page, failures.map(f=>f.url), m.resolved_url || job.url);
    m.qr_links = links;
    if (markdown && failures.length && m.markdown_images?.mode !== 'remote') {
      const folder = path.join(dir,'images');
      const used = new Set(await plainDirectory(folder) ? await readdir(folder) : []);
      let text = original.get(markdown).toString(), next = 1;
      const paths = new Map();
      m.image_files ||= [];
      for (const {url} of failures) {
        const key = importedResourceKey(url), match = recovered.get(key);
        if (!match || !text.includes(']('+url+')')) continue;
        const escaped = url.replace(/[.*+?^\x24{}()|[\]\\]/g,'\\$&');
        const pattern = new RegExp('(!\\[[^\\]\\n]*\\]\\()'+escaped+'\\)','g');
        if (!text.match(pattern)) continue;
        const [header,b64] = match.data.split(',');
        const bytes = Buffer.from(b64,'base64'), sha = hash(bytes);
        let local = paths.get(sha);
        if (!local) {
          const mime = header.slice(5,-7).toLowerCase(), ext = mime.split('/')[1].replace('jpeg','jpg');
          let name;
          do { name = String(next++).padStart(3,'0')+'.'+ext; } while (used.has(name));
          local = 'images/'+name;
          paths.set(sha,local);
          images.set(local,bytes);
          m.files[local] = info(bytes);
          m.image_files.push({path:local,index:match.index+1,mime,source:url,alt:match.alt,
            width:match.width,height:match.height,...info(bytes),recovered_from:'embedded-html'});
        }
        const updated = text.replace(pattern,(_,start)=>start+local+')');
        if (updated !== text) fixed.add(url);
        text = updated;
      }
      if (fixed.size) {
        writes.set(markdown,Buffer.from(text));
        m.failed_images = failures.filter(f=>!fixed.has(f.url));
        m.recovered_images = (m.recovered_images || 0) + fixed.size;
        m.markdown_images = {mode:'local-recovered',directory:'images/',count:m.image_files.length,
          paths:m.image_files.map(f=>f.path),original_bytes_preserved:false};
        if (m.html_images) m.html_images.original_bytes_preserved=false;
        const recoveredKeys = new Set([...fixed].map(importedResourceKey));
        m.failed_resources = (m.failed_resources || []).filter(url=>!recoveredKeys.has(url.split('#')[0]));
        m.warnings = (m.warnings || []).filter(w=>!/^\d+ (张正文原图下载失败|个页面资源未能保存)/.test(w));
        if (m.failed_images.length) m.warnings.push(m.failed_images.length+' 张正文原图下载失败，请检查保存结果。');
        if (m.failed_resources.length) m.warnings.push(m.failed_resources.length+' 个页面资源未能保存，详见元信息。');
      }
    }
    // Network access is opt-in and only for an original publisher card. Never
    // request arbitrary URLs embedded in an imported file during offline repair.
    if (includeMedia && !m.media?.length && !m.browser_import && articleSite(job.url).platform==='wechat') {
      const rows = await collectMedia(page);
      if (rows.length) {
        const source = (await page.content()).replace(/font-src data:;/,'font-src data:; media-src data:;');
        const saved = await embedMedia(source,rows,{url:articleUrl(job.url),allowed:createResourcePolicy('wechat')});
        if (saved.media.some(v=>v.embedded || v.cover)) {
          await page.setContent(saved.html);
          m.media = saved.media;
          m.warnings = (m.warnings || []).filter(w=>!w.startsWith('文章包含视频、音频或交互组件'));
          await verifyMedia(page,m.media,m.warnings);
          writes.set(html,Buffer.from(saved.html));
          mediaChanged=true;
        }
      }
    }
  } finally { await browser.close(); }
  if (!fixed.size && !mediaChanged && JSON.stringify(m.qr_links)===JSON.stringify(job.metadata.qr_links))
    return {fixed:0,links:m.qr_links.length,changed:false};
  m.repair = {at:new Date().toISOString(),version,previous_version:m.tool_version,images:fixed.size,media:mediaChanged};
  m.tool_version = version;
  m.status = m.warnings?.length || m.failed_images?.length || m.failed_resources?.length ? 'partial' : 'completed';
  for (const [name,bytes] of writes) m.files[name]=info(bytes);
  if (metadata) writes.set(metadata,Buffer.from(JSON.stringify(m,null,2)));
  const backup = path.join(dataDir,'repair-backups',randomUUID());
  await mkdir(backup,{recursive:true,mode:0o700});
  await writeFile(path.join(backup,'job-backup.json'),JSON.stringify(job),{mode:0o600});
  for (const name of writes.keys()) await writeFile(path.join(backup,'before-'+path.extname(name).slice(1)),original.get(name),{mode:0o600});
  const changed = [], added = [];
  try {
    if (images.size) await mkdir(path.join(dir,'images'),{recursive:true});
    for (const [file,bytes] of images) {
      const dest = path.join(dir,file);
      await writeFile(dest,bytes,{flag:'wx'});
      added.push(dest);
      if (hash(await readFile(dest))!==hash(bytes)) throw Error('恢复图片校验失败。');
    }
    for (const [name,bytes] of writes) {
      const dest = path.join(dir,name), tmp = path.join(dir,randomUUID()+'.tmp');
      if (!(await lstat(dest)).isFile() || !original.get(name).equals(await readFile(dest))) throw Error('修复期间原文件已变化。');
      await writeFile(tmp,bytes,{flag:'wx'});
      try { await rename(tmp,dest); } catch(e) { await unlink(tmp); throw e; }
      changed.push(name);
    }
    const current=store.get(id);
    if (current.status!==job.status || current.updated_at!==job.updated_at) throw Error('归档状态已变化，请重试。');
    store.update(id,{metadata:m,status:m.status,stage:m.status==='partial'?'修复完成，请查看提示':'修复完成'});
  } catch (error) {
    for (const name of changed.reverse()) await copyFile(path.join(backup,'before-'+path.extname(name).slice(1)),path.join(dir,name));
    for (const file of added) await unlink(file);
    throw error;
  }
  return {fixed:fixed.size,links:m.qr_links.length,changed:true,mediaChanged};
}
