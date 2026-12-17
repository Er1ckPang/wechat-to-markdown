import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import {createLanAccess} from '../src/lan-access.mjs';

test('NAS 登录与首次设置保护网页、下载和 API，密码与会话分离', async t=>{
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'wx2md-auth-'));
  let handler, time=0;
  const server=http.createServer((req,res)=>handler(req,res));
  t.after(async()=>{
    await new Promise(r=>server.close(r));
    await rm(dataDir,{recursive:true,force:true});
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const port=server.address().port;
  const init=()=>createLanAccess({dataDir,port,now:()=>time,
    servePublic:(res,file)=>res.end(file),
    handle:(req,res,token)=>res.end(token)
  });
  const base='http://127.0.0.1:'+port;
  let cookie='';
  const get=(route,headers={})=>fetch(base+route,{redirect:'manual',headers:{cookie,...headers}});
  const post=(route,data,origin=base)=>fetch(base+'/auth/'+route,{method:'POST',headers:{cookie,origin,'content-type':'application/json'},body:JSON.stringify(data)});
  const codePath=path.join(dataDir,'admin-setup.txt');
  handler=await init();
  const code=(await readFile(codePath,'utf8')).trim();
  const password='twelve digits 00';
  const current=password;
  for(const file of ['/api/session','/api/jobs','/files/x/test','/files/x/hidden.html','/download/x','/view/x','/health'])
    assert.equal((await get(file)).status,401);
  assert.equal((await get('/')).headers.get('location'),'/login');
  assert.equal(await (await get('/login')).text(),'login.html');
  assert.equal((await get('/auth/status',{'origin':'http://example.invalid'})).status,403);
  assert.equal((await post('setup',{code,password},'null')).status,403);
  assert.equal((await post('setup',{code,password:'abc'})).status,400);
  assert.equal((await post('setup',{password})).status,401);
  const attempts=await Promise.all([post('setup',{code,password}),post('setup',{code,password})]);
  assert.deepEqual(attempts.map(r=>r.status).sort(),[200,409]);
  const header=attempts.find(r=>r.ok).headers.get('set-cookie');
  assert.match(header,/HttpOnly; SameSite=Strict/);
  cookie=header.split(';')[0];
  assert.equal((await get('/api/session')).status,200);
  assert.equal((await get('/download/x')).status,200);
  await assert.rejects(readFile(codePath),{code:'ENOENT'});
  assert.ok(!(await readFile(path.join(dataDir,'admin-auth.json'),'utf8')).includes(password));
  const old=cookie;
  assert.equal((await post('setup',{code,password})).status,409);
  const updated=await post('change',{current,password:password+'x'});
  assert.equal(updated.status,200);
  assert.equal((await get('/files/x')).status,401);
  cookie=updated.headers.get('set-cookie').split(';')[0];
  assert.notEqual(cookie,old);
  assert.equal((await get('/api/session')).status,200);
  assert.ok((await post('logout',{})).ok);
  assert.equal((await get('/api/session')).status,401);
  const login=()=>post('login',{password:password+'x'});
  assert.equal((await post('login',{password})).status,401);
  cookie=(await login()).headers.get('set-cookie').split(';')[0];
  handler=await init();
  assert.equal((await get('/api/session')).status,401);
  assert.equal((await (await get('/auth/status')).json()).setup,false);
  cookie=(await login()).headers.get('set-cookie').split(';')[0];
  time+=12*3600000;
  assert.equal((await get('/api/session')).status,401);
  for(let n=0;n<5;n++)assert.equal((await post('login',{password})).status,401);
  assert.equal((await login()).status,429);
  time+=60001;
  assert.equal((await login()).status,200);
  await writeFile(path.join(dataDir,'admin-auth.json'),'{}');
  await assert.rejects(init(),/损坏/);
  await assert.rejects(readFile(codePath),{code:'ENOENT'});
});
