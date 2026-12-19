import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {realpath,rm} from 'node:fs/promises';
import path from 'node:path';
import {launchBrowser} from '../src/browser.mjs';
import {preparePreview} from '../scripts/preview-records.mjs';

test('隔离服务实测：验证提示、关联、跳转、手动关闭、撤销和确认删除', {timeout:60000}, async t=>{
  const dir=await preparePreview();
  const listener=createServer().listen(0,'127.0.0.1');await once(listener,'listening');
  const port=listener.address().port;await new Promise(done=>listener.close(done));
  const base='http://127.0.0.1:'+port;
  const child=spawn(process.execPath,['--no-warnings','src/server.mjs'],{cwd:dir,windowsHide:true,
    env:{...process.env,WX2MD_PORT:String(port),WX2MD_NAS:'0'},stdio:['ignore','pipe','pipe']});
  let log='';for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{log+=chunk;});
  let browser;
  t.after(async()=>{
    await browser?.close();
    if(child.exitCode===null && !child.signalCode){const exit=once(child,'exit');child.kill();await exit;}
    const absolute=await realpath(dir);
    assert.equal(path.dirname(absolute),await realpath(new URL('../dist',import.meta.url)));
    assert.match(path.basename(absolute),/^records-preview-[a-zA-Z0-9]+$/);
    await rm(absolute,{force:true,recursive:true,maxRetries:3});
  });
  for(let i=0;i<120;i++){
    if(child.exitCode!==null)assert.fail(log);
    if((await fetch(base+'/health').catch(()=>null))?.ok)break;
    await delay(100);
  }
  const denied=await fetch(base+'/api/jobs/aaaa/delete',{method:'POST'});
  assert.equal(denied.status,403);
  browser=await launchBrowser();
  const page=await browser.newPage({viewport:{width:390,height:840}});
  page.setDefaultTimeout(7000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/status',async route=>{
    const response=await route.fetch();await route.fulfill({response,json:{...await response.json(),nasMode:true}});
  });
  const card=text=>page.locator('article.job').filter({hasText:text});
  const press=(scope,name)=>scope.getByRole('button',{name,exact:true}).click();
  const modal=page.locator('dialog[open]');
  await page.goto(base+'/records.html');
  await press(card('示例一'),'远程人工验证');
  assert.match(await modal.locator('input').inputValue(),/browser-assist\.mjs manual [a-f0-9-]{36}$/);
  await press(modal,'关闭');
  await press(card('示例一'),'处理记录');
  await press(modal,'确认关联');
  await card('示例一').getByText('已完成 · 已关联').waitFor();
  await card('示例一').getByText(/查看归档/).click();
  await page.locator('#result-summary').getByText(/匹配 1 条/).waitFor();
  await press(page,'清空筛选');
  await press(card('示例一'),'撤销处理');await press(modal,'确认撤销');
  await card('示例一').getByText('需要人工确认').waitFor();
  await page.setViewportSize({width:1280,height:880});
  await press(card('示例二'),'处理记录');await modal.locator('input').fill('已经处理');
  await press(modal,'标为手动已处理');await card('示例二').getByText('手动已处理').waitFor();
  await press(card('示例二'),'撤销处理');await press(modal,'确认撤销');
  await card('示例二').getByText('模拟网络错误').waitFor();
  await press(card('示例二'),'删除记录');await press(modal,'取消');
  await press(card('示例二'),'删除记录');await press(modal,'仅删除记录');
  await page.locator('#result-summary').getByText(/匹配 3 条/).waitFor();
  assert.equal(await card('示例二').count(),0);assert.deepEqual(errors,[]);
});
