// Optional desktop companion. Start with the installed desktop app as working directory.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
const root = pathToFileURL(resolve('package.json'));
const { chromium } = createRequire(root)('playwright');
const here = path => import(new URL(path, root));
const { launchBrowser } = await here('src/browser.mjs');
const { createResourcePolicy } = await here('src/network.mjs');
const { articleUrl, articleKey } = await here('src/urls.mjs');
const { inspectArticlePage } = await here('src/sites.mjs');
const { inspectLinkState } = await here('src/link-state.mjs');
const { getJob, submit, captureVerified, loginToNas, lanOrigin } = await here('scripts/browser-assist.mjs');
const site = { platform:'wechat', kind:'article', label:'微信公众号' };

function eligible(row, since) {
  return row?.source === 'feishu' && row.status === 'needs_manual' && row.attempts === 1 &&
    row.metadata?.requires_verification === true && !row.metadata.browser_import &&
    Date.parse(row.created_at) >= since && /^https:\/\/mp\.weixin\.qq\.com\/s[/?]/.test(row.url);
}

// Read public content in a fresh, empty browser context. A challenge is a stop condition.
export async function snapshot(url, launch = () => launchBrowser({nasMode:false, browser:'auto'},
  options => chromium.launch({...options,chromiumSandbox:true}))) {
  if (!/^https:\/\/mp\.weixin\.qq\.com\/s[/?]/.test(url) || articleUrl(url)!==url)
    throw new Error('只读取公众号文章。');
  const browser = await launch();
  const timeout = setTimeout(() => browser.close().catch(()=>{}), 90000);
  try {
    const ctx = await browser.newContext({locale:'zh-CN',timezoneId:'Asia/Shanghai',viewport:{width:432,height:768},
      deviceScaleFactor:3,colorScheme:'light',serviceWorkers:'block',acceptDownloads:false});
    const page = await ctx.newPage();
    const allowed = createResourcePolicy('wechat');
    await ctx.route('**/*',async route=>{
      const request = route.request();
      try {
        if (request.isNavigationRequest() && (request.frame()!==page.mainFrame() ||
          articleKey(request.url())!==articleKey(url))) return await route.abort();
        if (await allowed(request.url())) return await route.continue();
      } catch { /* fail closed */ }
      await route.abort().catch(()=>{});
    });
    const res = await page.goto(url,{waitUntil:'domcontentloaded',timeout:45000});
    if (!res?.ok() || articleKey(page.url()) !== articleKey(url)) throw new Error('未打开目标文章。');
    await page.waitForTimeout(1200);
    const state = await page.evaluate(inspectLinkState,site);
    const info = await page.evaluate(inspectArticlePage,site);
    if (state.state!=='article' || !info.ready || info.restricted || info.collapsed)
      throw new Error('没有可直接读取的完整正文。');
    await loadImages(page);
    return await captureVerified(page,url);
  } finally {clearTimeout(timeout);await browser.close().catch(()=>{});}
}

async function loadImages(page) {
  await page.evaluate(() => {
    document.querySelectorAll('[data-wx2md-body] img, #js_content img').forEach(image => {
      const src = image.getAttribute('data-src');
      if (src && image.getAttribute('src') !== src) image.src = src;
      image.loading = 'eager';
    });
  });
  for (let step = 0; step < 160; step++) {
    const done = await page.evaluate(() => {
      window.scrollBy(0, Math.max(500, innerHeight * 0.85));
      return scrollY + innerHeight >= document.documentElement.scrollHeight - 5;
    });
    await delay(80);
    if (done) break;
  }
  await page.evaluate(async () => {
    await Promise.race([
      Promise.all([...document.querySelectorAll('[data-wx2md-body] img, #js_content img')].map(image => image.decode().catch(() => {}))),
      new Promise(resolve => setTimeout(resolve, 18000))
    ]);
    await Promise.race([document.fonts.ready, new Promise(resolve => setTimeout(resolve, 6000))]);
    scrollTo(0, 0);
  });
  await delay(700);
}

export async function recover(row, api, {since, capture = snapshot, stopped = ()=>false}) {
  if (!eligible(row,since) || stopped()) return 'skipped';
  const job = await getJob(row.id,api);
  if (job.url !== articleUrl(row.metadata.resolved_url || row.url)) return 'skipped';
  const current = async () => (await api('/api/jobs?id='+job.id,job.token)).jobs[0];
  const same = item => item?.id===job.id && item.created_at===row.created_at &&
    item.url===row.url && eligible(item,since) && !stopped();
  if (!same(await current())) return 'skipped';
  let bytes;
  try {bytes=await capture(job.url);} catch {return 'manual';}
  if (!same(await current())) return 'skipped';
  await submit(job,bytes,api);
  return 'submitted';
}

export function choose(rows, since, seen) {
  for (const row of rows) {
    if (!eligible(row,since) || seen.has(row.id)) continue;
    let key;
    try {key=articleKey(row.metadata.resolved_url || row.url);}catch {continue;}
    if (seen.has(key)) continue;
    seen.add(row.id);seen.add(key);
    return row;
  }
}

export async function watch(api, since, report, signal, capture = snapshot, wait = delay) {
  const health=await api('/health');
  const {lan,token}=await api('/api/session');
  if (!health.nasMode || health.app!=='wx2md-local' || !lan || !/^[a-f0-9]{64}$/.test(token))
    throw new Error('请检查 NAS 地址和管理登录。');
  const seen=new Set();
  const stopped=()=>signal.aborted;
  let errors=0;
  while (!stopped()) {
    let row;
    try {
      for(let page=1;page<=100 && !stopped();page++) {
        const r=await api('/api/jobs?site=wechat&status=needs_manual&source=feishu&sort=newest&pageSize=100&page='+page, token);
        row=choose(r.jobs,since,seen);
        if(row || page>=r.pages || !r.jobs.length || Date.parse(r.jobs.at(-1).created_at)<since) break;
      }
      if(row && !stopped()){
        await report('正在电脑上读取这篇公众号文章',row.id);
        let result=await recover(row,api,{since,capture,stopped});
        if (result==='submitted') {
          await report('已回传网页，等待 NAS 归档',row.id);
          for (let i=0;i<60 && !stopped();i++){
            await wait(2000,undefined,{signal});
            result=(await api('/api/jobs/'+row.id,token)).status;
            if (!['pending','processing'].includes(result)) break;
          }
        }
        if(!stopped())await report(({completed:'已在 NAS 完成归档',partial:'已归档，有资源提示，请查看原记录',
          manual:'电脑也未取得完整正文，请人工处理，已停止重试',skipped:'原任务已变化，已跳过',
          processing:'NAS 仍在处理，请查看原记录',pending:'NAS 正在排队，请查看原记录'})[result] || '未确认保存成功，请查看原记录',row.id);
      }
      errors=0;
    }catch(e){
      if(stopped())break;
      if(++errors>=3)throw new Error('NAS 持续不可用或登录已过期，请重新启动助手。');
      await report('任务状态或连接有变化，请检查 NAS。不会重复提交同一篇。',row?.id);
    }
    if(!stopped())await wait(30000,undefined,{signal}).catch(()=>{});
  }
}

export async function run(origin,{browser:provided,capture,wait}={}) {
  const address=lanOrigin(origin);
  const controller=new AbortController();
  const stop=()=>controller.abort();
  const since=Date.now();
  const browser=provided || await launchBrowser({showBrowser:true,browser:'auto',nasMode:false},
    opts=>chromium.launch({...opts,chromiumSandbox:true}));
  let auth, timer;
  process.once('SIGINT',stop);
  try {
    console.log('仅处理启动后由飞书发来的新微信任务，正常打开全文后将网页快照传给 '+address+'。');
    console.log('请在可信网络下核对地址，登录表示开始。关闭助手窗口或按 Ctrl+C 停止。');
    auth=await loginToNas(browser,address);
    const ctx=browser.contexts()[0],page=ctx.pages()[0];
    page.once('close',stop);
    browser.once('disconnected',stop);
    await page.goto('about:blank');
    await page.setContent(await readFile(new URL('./panel.html',import.meta.url),'utf8'));
    await page.locator('#origin').evaluate((el,address)=>el.textContent=address,address);
    await page.exposeFunction('endCompanion',stop);
    await page.locator('#stop').evaluate(el=>el.onclick=()=>window.endCompanion());
    const report=async (msg,id)=>{
      const line=new Date().toLocaleTimeString('zh-CN')+'  '+msg+(id?' · '+id.slice(0,8):'');
      console.log(line);
      if(!page.isClosed())await page.evaluate(line=>{
        const li=document.createElement('li');li.textContent=line;
        const list=document.querySelector('ol');list.prepend(li);
        if(list.children.length>12)list.lastElementChild.remove();
      },line).catch(()=>stop());
    };
    // APIRequestContext buffers response bodies. Dispose each poll before the next.
    const api=async (path,token,body)=>{
      if(controller.signal.aborted)throw new Error('已停止。');
      const response=await ctx.request.fetch(address+path,{
        timeout:body?120000:12000,maxRedirects:0,method:body?'POST':'GET',
        headers:{...(token?{'X-Wx2md-Token':token}:{}),...(body?{Origin:address,'Content-Type':'application/octet-stream'}:{})},
        ...(body?{data:body}:{})
      });
      try {
        if(!response.ok())throw new Error('NAS 会话不可用。');
        return await response.json();
      }finally{await response.dispose();}
    };
    api.lan=true;
    timer=setTimeout(stop,8*3600000);
    await report('已连接，每 30 秒检查一次新任务');
    await watch(api,since,report,controller.signal,capture,wait);
  } finally {
    stop();clearTimeout(timer);
    await auth?.close().catch(()=>{});
    await browser.close().catch(()=>{});
    process.off('SIGINT',stop);
  }
}
if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  run(process.argv[2]).catch(()=>{console.error('助手已退出。请检查 NAS 地址、登录状态和浏览器，必要时重新启动。');process.exitCode=1;});
}
