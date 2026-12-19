// Isolated, resettable sample library under dist/. Never touch a user's installed service.
import { cp, mkdir, readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { Store } from '../src/store.mjs';

export async function preparePreview(){
  const root=fileURLToPath(new URL('../',import.meta.url));
  const dist=path.join(root,'dist');
  await mkdir(dist,{recursive:true});
  const dir=await mkdtemp(path.join(dist,'records-preview-'));
  for (const entry of ['package.json','src','public','vendor/singlefile.js']){
    await cp(path.join(root,entry),path.join(dir,entry),{recursive:true});
  }
  for(const page of ['records.html','index.html','transfer.html','screenshots.html']){
    const file=path.join(dir,'public',page);
    const html=await readFile(file,'utf8');
    await writeFile(file,html.replace('<title>','<title>测试库 · ').replace(/<main[^>]*>/,
      '$&<p class="note" role="note"><strong>独立测试库 · 17882</strong>　请使用示例记录，不要填写真实凭据。这里的操作不会修改正式文章库。</p>'));
  }
  const db=new Store(path.join(dir,'data/jobs.sqlite'));
  try {
    const url='https://mp.weixin.qq.com/s/wx2md-preview-sample';
    const folder=path.join(dir,'archives','demo');
    await mkdir(folder,{recursive:true});
    await writeFile(path.join(folder,'demo.md'),'# 记录管理演示\n\n这是临时测试库中的文章。');
    const job=(url,fields)=>db.update(db.enqueue(url,'manual','',true).job.id,fields);
    job(url,{status:'completed',title:'示例归档 · 已有正文',output_dir:folder,metadata:{format_version:4,file_names:{markdown:'demo.md'},account:'测试库'}});
    job(url,{status:'needs_manual',title:'示例一 · 关联同链接归档',stage:'打开文章',error:'模拟微信验证提示',metadata:{site:'wechat',requires_verification:true}});
    job(url+'-failed',{status:'failed',title:'示例二 · 标记处理或删除',stage:'打开文章',error:'模拟网络错误'});
    job(url+'-draft',{status:'draft',title:'示例三 · 未启动归档'});
  } finally {db.close();}
  return dir;
}
if(process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const dir=await preparePreview();
  process.env.WX2MD_PORT='17882';
  process.env.WX2MD_NAS='0';
  console.log('临时测试库 '+dir+'，仅使用示例记录。请勿填写真实配置。');
  console.log('启动后打开 http://127.0.0.1:17882/records.html ，按 Ctrl+C 停止预览。');
  await import(pathToFileURL(path.join(dir,'src/server.mjs')));
}
