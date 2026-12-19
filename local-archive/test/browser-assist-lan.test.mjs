import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp,rm,readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { launchBrowser } from '../src/browser.mjs';
import { createLanAccess } from '../src/lan-access.mjs';
import { getJob,submit,lanOrigin,loginToNas } from '../scripts/browser-assist.mjs';

test('助手仅允许明确的内网地址，不接受凭据、路径、域名和公网',()=>{
  assert.equal(lanOrigin('http://192.168.1.10:17881/'),'http://192.168.1.10:17881');
  for(const bad of ['http://example.org:17881','http://1.1.1.1:17881','http://172.32.1.1:17881',
      'http://u:p@10.1.1.1:17881','http://10.1.1.1:17881/other','http://10.1.1.1:17881?token=x'])
    assert.throws(()=>lanOrigin(bad));
});

test('通过真实登录页读取并回传同一任务，关闭时退出管理员会话',async t=>{
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'wx2md-login-'));
  const id='fe3f982e-bb35-4535-b12c-7c4fd8ecefff';
  const url='https://mp.weixin.qq.com/s/mock';
  let handler,uploaded,logout=false;
  const server=http.createServer((req,res)=>{
    if(req.url==='/auth/logout')logout=true;
    handler(req,res).catch(()=>{res.writeHead(500);res.end();});
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(async()=>{server.close();server.closeAllConnections();await rm(dataDir,{recursive:true,force:true});});
  const {port}=server.address(),base='http://127.0.0.1:'+port;
  handler=await createLanAccess({dataDir,port,
    servePublic:async(res,f)=>{
      res.setHeader('Content-Type',f.endsWith('.js')?'text/javascript':f.endsWith('.css')?'text/css':'text/html');
      res.end(await readFile(new URL('../public/'+f,import.meta.url)));
    },
    handle:async(req,res,token)=>{
      const u=new URL(req.url,base);
      const json=data=>res.end(JSON.stringify(data));
      if(req.url==='/')return res.end('ok');
      if(req.url==='/health')return json({app:'wx2md-local',nasMode:true});
      if(req.url==='/api/session')return json({lan:true,token});
      if(req.headers['x-wx2md-token']!==token){res.writeHead(403);return res.end();}
      if(req.url==='/api/jobs/'+id)return json({id,url,status:'needs_manual'});
      if(u.pathname==='/api/browser-import' && req.method==='POST' && u.searchParams.get('jobId')===id && u.searchParams.get('url')===url){
        const body=[];for await(const chunk of req)body.push(chunk);
        uploaded=Buffer.concat(body).toString();return json({job:{id}});
      }
      res.writeHead(404);res.end();
    }
  });
  const password='fixture-long-password';
  const code=(await readFile(path.join(dataDir,'admin-setup.txt'),'utf8')).trim();
  const setup=await fetch(base+'/auth/setup',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({code,password})});
  assert.equal(setup.status,200);
  const browser=await launchBrowser();
  t.after(()=>browser.close());
  const pending=loginToNas(browser,base);
  pending.catch(()=>{});
  for(let i=0;i<200&&!browser.contexts()[0]?.pages().length;i++)await delay(25);
  const page=browser.contexts()[0]?.pages()[0];
  assert.ok(page);
  await page.locator('[name=password]').fill(password,{timeout:10000});
  await page.click('#submit',{timeout:5000});
  const api=await pending;
  const job=await getJob(id,api);
  await submit(job,Buffer.from('mock snapshot'),api);
  assert.equal(uploaded,'mock snapshot');
  await api.close();
  assert.equal(logout,true);
  assert.equal(browser.contexts().length,0);
});
