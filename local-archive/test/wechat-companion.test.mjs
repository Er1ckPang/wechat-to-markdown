import test from 'node:test';
import assert from 'node:assert/strict';
import { launchBrowser } from '../src/browser.mjs';
import { choose, recover, snapshot, watch } from '../extras/wechat-companion/companion.mjs';

const url='https://mp.weixin.qq.com/s/fixture';
const since=Date.parse('2026-01-10T10:00:00Z');
const row={id:'12341234-abcd-4321-bacf-0123456789ab',url,created_at:new Date(since+1000).toISOString(),
  attempts:1,status:'needs_manual',source:'feishu',metadata:{requires_verification:true}};
const token='a'.repeat(64);

test('桌面助手仅选择本次会话的首次飞书验证，跳过重复链接和已有快照',()=>{
  const seen=new Set();
  for (const changes of [{url:'https://mp.weixin.qq.com.example.org/s/x'},{source:'manual'},
    {status:'failed'},{attempts:2},{metadata:{}},{metadata:{...row.metadata,browser_import:{}}},
    {created_at:new Date(since-1).toISOString()}])
    assert.equal(choose([{...row,...changes}],since,seen),undefined);
  assert.equal(choose([row],since,seen),row);
  assert.equal(choose([{...row,id:'another',url:url+'?src=1'}],since,seen),undefined);
});

function mock() {
  const log={posts:0,current:{...row}};
  const api=async (input,auth,bytes)=>{
    if(input==='/health')return {app:'wx2md-local',nasMode:true};
    if(input==='/api/session')return {lan:true,token};
    assert.equal(auth,token);
    if(input==='/api/jobs/'+row.id)return log.current;
    if(input.startsWith('/api/jobs?'))return {jobs:[log.current],pages:1};
    const u=new URL(input,'http://127.0.0.1');
    assert.equal(u.pathname,'/api/browser-import');
    assert.equal(u.searchParams.get('url'),url);
    assert.equal(u.searchParams.get('jobId'),row.id);
    assert.equal(bytes.toString(),'fixture');
    log.posts++;log.current={...row,status:'completed'};
    return {job:log.current};
  };
  api.lan=true;
  return {api,log};
}

test('用户已处理、任务状态改变或电脑也需人工时不上传',async()=>{
  const {api,log}=mock();
  assert.equal(await recover(row,api,{since,capture:async()=>{throw Error('manual');}}),'manual');
  assert.equal(await recover(row,api,{since,capture:async()=>{
    log.current={...row,status:'handled'};return Buffer.from('fixture');
  }}),'skipped');
  assert.equal(log.posts,0);
});

test('同一条飞书消息只回传一次，等待真实任务结果，停止后不继续轮询',async()=>{
  const {api,log}=mock();
  const stop=new AbortController(),output=[];
  let polls=0;
  await watch(api,since,msg=>output.push(msg),stop.signal,async()=>Buffer.from('fixture'),
    async ms=>{if(ms===30000&&++polls>=2)stop.abort();});
  assert.equal(log.posts,1);assert.match(output.at(-1),/完成归档/);
});

test('离线网页样例可生成快照，验证页与缺图页均被拒绝',async()=>{
  const fixture=html=>async()=>{
    const b=await launchBrowser();
    const context=b.newContext.bind(b);
    b.newContext=async options=>{
      const ctx=await context(options);
      const newPage=ctx.newPage.bind(ctx);
      ctx.newPage=async()=>{
        const p=await newPage();
        await p.route('**/*',r=>r.fulfill({contentType:'text/html;charset=utf-8',body:html}));
        return p;
      };return ctx;
    };return b;
  };
  const body='<h1 id="activity-name">离线测试</h1><div id="js_content"><p>可见正文</p></div>';
  const bytes=await snapshot(url,fixture(body));
  assert.match(bytes.toString(),/Snapshot-Content-Location: https:\/\/mp.weixin.qq.com\/s\/fixture/);
  await assert.rejects(snapshot(url,fixture('<div class="weui-msg">当前环境异常，去验证</div>')),/完整正文/);
  await assert.rejects(snapshot(url,fixture(body.replace('</p>','<img src="data:image/png;base64,AA=="></p>'))),/图片/);
  await assert.rejects(snapshot('https://example.org/s/x'),/公众号/);
});
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { run } from '../extras/wechat-companion/companion.mjs';

test('真实浏览器登录隔离 NAS 样例、显示结果、停止并登出',async t=>{
  const {api,log}=mock();
  log.current.created_at=new Date(Date.now()+60000).toISOString();
  let signedOut=false;
  const server=http.createServer(async(req,res)=>{
    const json=value=>res.end(JSON.stringify(value));
    try{
      if(req.url==='/auth/status')return json({setup:false});
      if(req.url==='/login'){
        res.setHeader('Content-Type','text/html');
        return res.end('<button onclick="document.cookie=\'test=yes; Path=/\';location.replace(\'/\')">Sign in</button>');
      }
      if(req.url==='/')return res.end('ok');
      if(req.url==='/auth/logout'){signedOut=true;return json({ok:true});}
      if(req.headers.cookie!=='test=yes'){res.writeHead(403);return res.end();}
      const chunks=[];for await(const c of req)chunks.push(c);
      json(await api(req.url,req.headers['x-wx2md-token'],Buffer.concat(chunks)));
    }catch{res.writeHead(500);res.end();}
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.close();server.closeAllConnections();});
  const browser=await launchBrowser();
  t.after(()=>browser.close());
  const pending=run('http://127.0.0.1:'+server.address().port,{
    browser,capture:async()=>Buffer.from('fixture'),wait:(ms,...args)=>sleep(ms===2000?20:5000,...args)
  });
  pending.catch(()=>{});
  for(let i=0;i<150&&!browser.contexts()[0]?.pages()[0];i++)await sleep(30);
  const page=browser.contexts()[0].pages()[0];
  page.setDefaultTimeout(8500);
  await page.locator('button').click();
  await page.getByText('已在 NAS 完成归档',{exact:false}).waitFor();
  await page.locator('#stop').click();
  await pending;
  assert.equal(log.posts,1);
  assert.equal(signedOut,true);
  assert.equal(browser.isConnected(),false);
});
