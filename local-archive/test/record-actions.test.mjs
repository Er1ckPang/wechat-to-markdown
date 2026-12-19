import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { Store } from '../src/store.mjs';
import { archiveChoices,changeRecord } from '../src/record-actions.mjs';
import { exportZip,importRecords } from '../src/transfer.mjs';

const url='https://mp.weixin.qq.com/s/record-action-fixture';
async function fixture(t){
  const root=await mkdtemp(path.join(os.tmpdir(),'wx2md-action-'));
  const db=new Store(':memory:'),dest=new Store(':memory:');
  t.after(async()=>{db.close();dest.close();await rm(root,{recursive:true,force:true});});
  const failed=db.enqueue(url).job.id;
  db.update(failed,{status:'needs_manual',error:'需要验证',metadata:{requires_verification:true},stage:'打开文章'});
  const article=db.enqueue(url+'?foo=1').job.id;
  const update={status:'partial',output_dir:root,title:'样本',metadata:{format_version:4,file_names:{markdown:'article.md'},account:'样本帐号'}};
  db.update(article,update);
  await writeFile(path.join(root,'article.md'),'example');
  function action(id,kind,opts={}){ return changeRecord(db,id,kind,{updated_at:db.get(id).updated_at,...opts}); }
  return {db,dest,root,action,article,failed,update};
}
test('仅关联同链接的非空正文，关联可撤销，导出只包含一份真实原文',async t=>{
  const {db,dest,root,article,failed,action,update}=await fixture(t);
  const other=db.enqueue(url+'-different').job.id;
  db.update(other,update);
  await assert.rejects(action(failed,'link',{target:other}),/同一链接/);
  const choices=await archiveChoices(db,db.get(failed));assert.deepEqual(choices.map(c=>c.id),[article]);
  await writeFile(path.join(root,'article.md'),'');
  await assert.rejects(action(failed,'link',{target:article}),/同一链接/);
  await writeFile(path.join(root,'article.md'),'example');
  await action(failed,'link',{target:article});
  assert.equal(db.records({status:'linked'}).jobs[0].metadata.resolution.target,article);
  assert.equal(db.records({id:article}).matched,1);
  assert.equal(db.records({group:'saved'}).matched,2);
  assert.equal(db.get(failed).output_dir,null);
  assert.throws(()=>db.retry(article),/撤销关联/);
  await assert.rejects(action(article,'delete',{confirm:true}),/撤销关联/);
  const zip=path.join(root,'test.zip');
  assert.equal((await exportZip(db,{status:'linked'},'standard',zip)).count,1);
  const imported=await importRecords(dest,path.join(root,'dest'),{zip,selection:'standard'});
  assert.equal(imported.count,1);assert.equal(dest.list()[0].status,'partial');
  await action(failed,'reopen');
  assert.equal(db.get(failed).error,'需要验证');
  await assert.rejects(action(article,'delete'),/确认/);
  await action(article,'delete',{confirm:true});
  assert.equal(db.get(article),null);assert.equal(await readFile(path.join(root,'article.md'),'utf8'),'example');
});
test('手动处理与重开不记为归档，不阻止以后再保存，迁移备注可撤销',async t=>{
  const {db,dest,failed,action,article,root}=await fixture(t);
  await action(article,'delete',{confirm:true});
  await action(failed,'handle',{note:'已线下处理'});
  assert.equal(db.records({group:'attention'}).matched,0);
  assert.equal(db.records({group:'saved'}).matched,0);
  assert.equal(db.records({status:'handled'}).jobs[0].metadata.resolution.note,'已线下处理');
  const zip=path.join(root,'handled.zip');
  await exportZip(db,{},'standard',zip);
  assert.equal((await importRecords(dest,path.join(root,'dest'),{zip,selection:'standard'})).count,1);
  const copy=dest.list()[0];assert.equal(copy.status,'handled');
  await changeRecord(dest,copy.id,'reopen',{updated_at:copy.updated_at});
  assert.equal(dest.get(copy.id).status,'needs_manual');
  assert.equal(db.enqueue(url).duplicate,false);
  await action(failed,'reopen');assert.equal(db.get(failed).status,'needs_manual');
  assert.equal(db.get(failed).metadata.requires_verification,true);
});
test('保护队列、过期界面和待生成的飞书回执',async t=>{
  const {db,action,failed}=await fixture(t);
  const id=db.enqueue(url+'-active').job.id;
  await assert.rejects(action(id,'delete',{confirm:true}),/排队/);
  db.claim(id);await assert.rejects(action(id,'delete',{confirm:true}),/排队/);
  await assert.rejects(action(failed,'handle',{updated_at:'different'}),/刷新/);
  const receipt=db.receipts.attach('feishu:test',{appId:'app',replyMessageId:'test'},[{job:db.get(failed)}]);
  await assert.rejects(action(failed,'delete',{confirm:true}),/回执/);
  await assert.rejects(action(failed,'handle'),/回执/);
  assert.ok(db.receipts.freeze(receipt,db.receipts.jobs(receipt),['需要验证']));
  await action(failed,'delete',{confirm:true});
  assert.equal(db.receipts.parts(receipt)[0].text,'需要验证');
});
