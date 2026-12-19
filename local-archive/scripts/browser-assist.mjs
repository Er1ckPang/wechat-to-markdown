// Run from the app directory. Uses the installed Playwright and no desktop/NAS database.
import { createRequire } from 'node:module';
import { isIPv4 } from 'node:net';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';

const root = pathToFileURL(resolve('package.json'));
const { chromium } = createRequire(root)('playwright');
const { articleUrl, articleKey, articleSite } = await import(new URL('src/urls.mjs',root));
const { inspectLinkState } = await import(new URL('src/link-state.mjs',root));
const { inspectArticlePage } = await import(new URL('src/sites.mjs',root));
const { createResourcePolicy } = await import(new URL('src/network.mjs',root));
const { launchBrowser } = await import(new URL('src/browser.mjs',root));
const { MAX_IMPORT_BYTES } = await import(new URL('src/browser-import.mjs',root));
const site = {platform:'wechat',kind:'article',label:'微信公众号'};
const loopback = 'http://127.0.0.1:17881';
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

function wechat(input) {
  const url=articleUrl(input);
  if (articleSite(url).platform!=='wechat' || new URL(url).hostname!=='mp.weixin.qq.com')
    throw new Error('仅接受微信公众号文章链接。');
  return url;
}

async function openPage(browser,url,probe){
  const ctx=await browser.newContext({viewport:probe?{width:432,height:768}:{width:1050,height:800},
    deviceScaleFactor:probe?3:1,locale:'zh-CN',timezoneId:'Asia/Shanghai',colorScheme:'light',serviceWorkers:'block',
    acceptDownloads:false});
  const allowed=createResourcePolicy('wechat');
  await ctx.route('**/*',async route=>{
    try {
      if(await allowed(route.request().url())) await route.continue();
      else await route.abort();
    } catch {await route.abort().catch(()=>{});}
  });
  const page=await ctx.newPage();
  const response=await page.goto(url,{waitUntil:'domcontentloaded',timeout:45000});
  return {page,response};
}

export async function probe(input, executablePath) {
  const smoke=input==='--smoke';
  const url=smoke?null:wechat(input);
  if (process.platform==='linux' && process.getuid()===0) throw new Error('需使用普通账号运行，保留浏览器沙箱。');
  const browser=await chromium.launch({headless:true,chromiumSandbox:true,timeout:25000,
    ...(executablePath?{executablePath:resolve(executablePath)}:{channel:'chromium'})});
  try {
    if(smoke){
      const p=await browser.newPage();await p.setContent('<main>browser ready</main>');
      if(await p.textContent('main')!=='browser ready')throw new Error('浏览器渲染测试失败。');
      return {version:browser.version(),smoke:true};
    }
    const {page,response}=await openPage(browser,url,true);
    await page.waitForTimeout(3500);
    const httpStatus=response?.status();
    const result=await page.evaluate(inspectLinkState,{platform:'wechat',httpStatus});
    const info=await page.evaluate(inspectArticlePage,site);
    return {version:browser.version(),httpStatus,redirected:!!response?.request().redirectedFrom(),
      state:result.state,ready:info.ready,images:await page.locator('#js_content img').count()};
  } finally {await browser.close();}
}

async function request(path,token='',body) {
  const response=await fetch(loopback+path,{redirect:'error',signal:AbortSignal.timeout(body?120000:12000),
    method:body?'POST':'GET',headers:{...(token?{'X-Wx2md-Token':token}:{}),
      ...(body?{'Content-Type':'application/octet-stream'}:{})},body});
  if(!response.ok)throw new Error('NAS 请求未完成（HTTP '+response.status+'），请检查隧道和任务状态。');
  return response.json();
}

export function lanOrigin(value) {
  const url=new URL(value);
  if(url.protocol!=='http:' || !isIPv4(url.hostname) ||
     !/^(?:127\.0\.0\.1$|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(url.hostname) ||
     !url.port || ![url.origin,url.origin+'/'].includes(value))
    throw new Error('仅支持可信内网或 VPN 中的 NAS 私有 IPv4 地址及端口。');
  return url.origin;
}

// Keep administrator cookies in a separate, ephemeral context. Never forward them to the article.
export async function loginToNas(browser,address) {
  const origin=lanOrigin(address);
  const ctx=await browser.newContext({serviceWorkers:'block',acceptDownloads:false});
  const page=await ctx.newPage();
  const api=async (path,token='',body)=>{
    const response=await ctx.request.fetch(origin+path,{
      maxRedirects:0,timeout:body?120000:12000,method:body?'POST':'GET',
      headers:{...(token?{'X-Wx2md-Token':token}:{}),...(body?{Origin:origin,'Content-Type':'application/octet-stream'}:{})},
      ...(body?{data:body}:{})
    });
    if (!response.ok())throw new Error('NAS 请求未完成（HTTP '+response.status()+'），请确认登录和任务状态。');
    return response.json();
  };
  api.lan=true;
  api.close=async()=>{
    await ctx.request.post(origin+'/auth/logout',{headers:{Origin:origin},maxRedirects:0,timeout:3500}).catch(()=>{});
    await ctx.close().catch(()=>{});
  };
  try{
    const status=await api('/auth/status');
    if(status.setup!==false)throw new Error('请先在 NAS 管理页面完成首次设置。');
    console.log('请核对地址并在独立窗口登录 wx2md 管理页。仅在可信家庭内网或 VPN 使用 HTTP。');
    await page.goto(origin+'/login',{waitUntil:'domcontentloaded',timeout:15000});
    await page.waitForURL(origin+'/',{waitUntil:'domcontentloaded',timeout:180000});
    return api;
  }catch(e){await api.close();throw e;}
}

export async function getJob(id,api=request) {
  if(!uuid.test(id))throw new Error('请输入原任务 ID。可从“从普通浏览器导入”的地址中复制 importJob 的值。');
  const health=await api('/health');
  if(health.app!=='wx2md-local' || health.nasMode!==true)throw new Error('请先将本机 17881 转发到 NAS 的 data/admin.sock。');
  const {token,lan}=await api('/api/session');
  if(!!lan!==!!api.lan || !/^[a-f0-9]{64}$/.test(token||''))throw new Error('请检查 NAS 登录方式或 SSH 隧道。');
  const job=await api('/api/jobs/'+id,token);
  if(job.id!==id || !['needs_manual','failed'].includes(job.status))throw new Error('原任务已变化，请刷新文章管理页面。');
  return {id,token,url:wechat(job.resolved_url||job.url)};
}

export async function captureVerified(page,url) {
  if(articleKey(wechat(page.url()))!==articleKey(wechat(url)))throw new Error('当前页面不属于这篇文章。');
  const state=await page.evaluate(inspectLinkState,{platform:'wechat'});
  const info=await page.evaluate(inspectArticlePage,site);
  if (state.state!=='article'||!info.ready||info.restricted||info.collapsed)
    throw new Error('尚未显示完整正文，未上传。请在原窗口完成正常验证，或使用普通浏览器导入。');
  const client=await page.context().newCDPSession(page);
  try {
    const {data}=await client.send('Page.captureSnapshot',{format:'mhtml'});
    const location=data.match(/^Snapshot-Content-Location:\s*([^\r\n]+)/mi)?.[1];
    if(!location || articleKey(wechat(location))!==articleKey(url) || articleKey(wechat(page.url()))!==articleKey(url))
      throw new Error('快照地址和原任务不一致，未上传。');
    const bytes=Buffer.from(data);
    if(bytes.length>MAX_IMPORT_BYTES)throw new Error('网页超过 64 MiB，建议使用迁移 ZIP。');
    const missing=await page.locator('#js_content img').evaluateAll(imgs=>imgs.filter(i=>!i.complete || !i.naturalWidth).length);
    if(missing)throw new Error('有 '+missing+' 张图片未加载。请滚动加载后重试或使用 SingleFile。');
    return bytes;
  } finally {await client.detach().catch(()=>{});}
}

export async function submit(job,bytes,api=request) {
  const current=await getJob(job.id,api);
  if(current.url!==job.url || current.token!==job.token)throw new Error('服务或任务已变化，未上传。');
  const args=new URLSearchParams({url:job.url,jobId:job.id,filename:'wechat.mhtml'});
  const result=await api('/api/browser-import?'+args,job.token,bytes);
  if(result.job?.id!==job.id)throw new Error('未确认原任务已接受导入，请在文章管理中查看。');
}

async function manual(id,address) {
  if(!uuid.test(id))throw new Error('请从 NAS 文章管理复制完整验证指令。');
  if(address)lanOrigin(address);
  const browser=await launchBrowser({showBrowser:true,nasMode:false,browser:'auto'},opts=>chromium.launch({...opts,chromiumSandbox:true}));
  const input=createInterface({input:process.stdin,output:process.stdout});
  let api=request;
  try {
    if(address)api=await loginToNas(browser,address);
    const job=await getJob(id,api);
    const limit=AbortSignal.timeout(10*60*1000);
    const {page}=await openPage(browser,job.url,false);
    console.log('请在独立窗口中亲自完成微信验证，确认文章正确，并滚动至文末加载配图。无需提供账号或验证码。');
    let bytes;
    while(!bytes){
      const reply=await input.question('正文就绪后按回车检查。输入 q 退出，窗口最多保留 10 分钟。',{signal:limit});
      if(reply.trim()!=='')return;
      try{bytes=await captureVerified(page,job.url);}
      catch(e){if(page.isClosed())return;console.log(e.message.split('\n')[0].split('?')[0]);}
    }
    await page.context().close();
    const ok=await input.question('网页快照可能包含个人页面信息。向 '+(address||'SSH 隧道中的 NAS')+' 原任务发送 '+(bytes.length/1048576).toFixed(1)+' MiB，输入 SEND 确认，其他输入取消。',{signal:limit});
    if(ok!=='SEND')return;
    await submit(job,bytes,api);
    console.log('已交给原任务处理，等待归档结果…');
    for(let i=0;i<60;i++){
      await delay(2000);
      const result=await api('/api/jobs/'+id,job.token);
      if(['pending','processing'].includes(result.status))continue;
      if(!['partial','completed'].includes(result.status))throw new Error('归档未完成，请在 NAS 查看原任务提示。');
      console.log(result.status==='partial'?'已归档，有提示，请检查资源。':'已归档。');return;
    }
    console.log('尚未确认最终结果，请在 NAS 文章管理中查看。');
  } finally {input.close();await api.close?.();await browser.close();}
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const [mode,arg,binary]=process.argv.slice(2);
  try {
    if(mode==='manual')await manual(arg,binary);
    else if(mode==='probe' && arg)console.log(JSON.stringify(await probe(arg,binary)));
    else throw new Error('用法：probe <微信链接或 --smoke> [完整浏览器路径] 或 manual <失败任务 ID> [NAS 内网管理地址]');
  }catch(error){
    const msg=String(error.message).split('\n').find(line=>/error while loading shared libraries|No usable sandbox/.test(line))||error.message.split('\n')[0];
    console.error(error.name==='AbortError'?'操作超时，已退出。':msg.replace(/https?:\/\/\S+/g,'[地址已省略]'));
    process.exitCode=1;
  }
}
