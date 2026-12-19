import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { articleKey } from './urls.mjs';

const failed = new Set(['failed', 'needs_manual', 'invalid']);
const archived = new Set(['completed', 'partial']);
const resolved = new Set(['linked', 'handled']);

function identity(row) {
  return articleKey(row.metadata?.resolved_url || row.url);
}

// Only link to records with real, nonempty article files. Metadata alone is insufficient.
async function readable(row) {
  if (!row?.output_dir || !archived.has(row.status)) return false;
  const names = row.metadata?.file_names || { markdown: 'article.md', html: 'original.html' };
  for (const kind of ['html','markdown','mobile','desktop']) {
    const name = names[kind];
    if (typeof name !== 'string' || /[\\/:]/.test(name) || !/\.(html|md|png)$/i.test(name)) continue;
    try {
      const file = path.join(row.output_dir, name);
      const stat = await lstat(file);
      if (stat.isFile() && stat.size && await realpath(file) === path.join(await realpath(row.output_dir),name)) return true;
    } catch { /* May still have a usable second format. */ }
  }
  return false;
}

export async function archiveChoices(store, job) {
  if (!failed.has(job.status)) throw new Error('请选择失败、待确认或失效的记录。');
  const key = identity(job);
  const rows = store.db.prepare(`SELECT id, article_key, json_extract(metadata,'$.resolved_url') AS resolved
    FROM jobs WHERE status IN ('completed','partial') AND output_dir IS NOT NULL
    ORDER BY status='completed' DESC,updated_at DESC`).all();
  const choices = [];
  for (const row of rows) {
    try {
      if ((row.resolved ? articleKey(row.resolved) : row.article_key) !== key) continue;
    } catch { continue; }
    const target = store.get(row.id);
    if (await readable(target)) choices.push({id:target.id, title:target.title, status:target.status, updated_at:target.updated_at});
  }
  return choices;
}

export function requireUnlinked(store,id) {
  if (store.db.prepare("SELECT 1 FROM jobs WHERE status='linked' AND json_extract(metadata,'$.resolution.target')=? LIMIT 1").get(id))
    throw new Error('已有记录关联这份归档，请先在“已完成 · 已关联”中撤销关联。');
}

export async function changeRecord(store, id, action, input) {
  const selected = store.get(id);
  if (!selected || !input?.updated_at || input.updated_at !== selected.updated_at)
    throw new Error('记录已更新或删除，请刷新后重试。');
  const target = action === 'link' && typeof input.target === 'string' ? store.get(input.target) : null;
  if (action === 'link' && (!failed.has(selected.status) || !target || identity(target) !== identity(selected) || !await readable(target)))
    throw new Error('找不到同一链接且有可读正文的归档，请先导入或保存文章。');
  store.db.exec('BEGIN IMMEDIATE');
  try {
    const job = store.get(id);
    if (!job || job.updated_at !== selected.updated_at || job.status !== selected.status)
      throw new Error('记录已发生变化，请刷新后重试。');
    if (['pending','processing'].includes(job.status)) throw new Error('任务排队或运行中，请稍后再操作。');
    if (store.db.prepare(`SELECT 1 FROM feishu_receipt_jobs j JOIN feishu_receipts r ON r.id=j.receipt_id
        WHERE j.job_id=? AND r.state='waiting' LIMIT 1`).get(id))
      throw new Error('飞书回执仍在等待本批结果，请稍后再操作。');
    const metadata = {...job.metadata};
    if (action === 'delete') {
      if (input.confirm !== true) throw new Error('请先确认仅删除记录。');
      requireUnlinked(store,id);
      // Already composed receipts keep their original, immutable text.
      store.db.prepare('DELETE FROM feishu_receipt_jobs WHERE job_id=?').run(id);
      store.db.prepare('DELETE FROM jobs WHERE id=?').run(id);
    } else if (action === 'reopen') {
      const previous = metadata.resolution;
      if (!resolved.has(job.status) || !failed.has(previous?.status)) throw new Error('没有可撤销的处理。');
      delete metadata.resolution;
      store.update(id,{status:previous.status,stage:previous.stage,error:previous.error,metadata});
    } else {
      if (!failed.has(job.status) || !['link','handle'].includes(action)) throw new Error('该记录不支持此操作。');
      const note = String(input.note || '').trim();
      if (note.length > 200) throw new Error('备注最多 200 字。');
      if (target) {
        const current=store.get(target.id);
        if (!current || !archived.has(current.status) || current.updated_at !== target.updated_at ||
            current.output_dir !== target.output_dir || identity(current) !== identity(job))
          throw new Error('关联归档已变化，请重新选择。');
      }
      metadata.resolution = { status:job.status,stage:job.stage,error:job.error,note,at:new Date().toISOString(),
        ...(target ? {target:target.id,title:target.title} : {}) };
      store.update(id,{status:target?'linked':'handled',stage:target?'已关联归档':'手动已处理',error:null,metadata});
    }
    store.db.exec('COMMIT');
    return {ok:true};
  } catch (error) {store.db.exec('ROLLBACK');throw error;}
}
