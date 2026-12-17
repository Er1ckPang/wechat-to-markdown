import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp,rm} from 'node:fs/promises';
import {Store} from '../src/store.mjs';
import {runCapture} from '../src/run-capture.mjs';
import {CaptureSlot} from '../src/limits.mjs';

test('独立修复进程失败时不重置主服务队列，不占用截图锁',async t=>{
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'wx2md-capture-'));
  const store=new Store(path.join(dataDir,'jobs.sqlite'));
  t.after(async()=>{store.close();await rm(dataDir,{recursive:true,force:true});});
  const job=store.enqueue('https://mp.weixin.qq.com/s/offline-example').job;
  store.claim(job.id);
  const config={nasMode:true};
  const slot=new CaptureSlot();
  const capture=(type,payload)=>runCapture(type,{...payload,config},()=>{},fn=>slot.run(fn));
  await assert.rejects(capture('repair',{id:job.id,dataDir}),/已有内嵌 HTML/);
  assert.equal(store.get(job.id).status,'processing');
  await assert.rejects(capture('convert',{names:[],scale:3}),/清晰度/);
  assert.equal(slot.active,0);
});
