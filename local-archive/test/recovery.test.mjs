import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { archiveArticle } from '../src/archive.mjs';
import { articleKey, articleUrl, hash } from '../src/urls.mjs';
import { launchBrowser } from '../src/browser.mjs';
import { repairArchive } from '../src/repair.mjs';
import { createResourcePolicy } from '../src/network.mjs';
import { inspectReceiptJob, buildReceiptParts } from '../src/feishu-receipts.mjs';
import { Store } from '../src/store.mjs';

const pixel='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRZkAAAAASUVORK5CYII=';
const scratch=()=>mkdtemp(path.join(tmpdir(),'wx2md-recovery-'));

test('Transient DNS failures retry together and private results stay blocked',async()=>{
  const url='https://mmbiz.qpic.cn/p.png';
  let n=0;
  const allowed=createResourcePolicy('wechat',{delay:1,timeout:15,resolve:async()=>{
    if (++n<=3) throw Error('EAI_AGAIN');
    return [{address:'8.8.8.8'}];
  }});
  assert.deepEqual(await Promise.all([allowed(url),allowed(url)]),[false,false]);
  assert.equal(n,3);
  assert.equal(await allowed(url),true);
  assert.equal(n,4);
  let calls=0;
  const denied=createResourcePolicy('wechat',{resolve:async()=>{calls++;return [{address:'10.0.0.2'},{address:'8.8.8.8'}];}});
  assert.equal(await denied(url),false);
  assert.equal(await denied(url),false);
  assert.equal(calls,1);
  assert.notEqual(articleKey('https://example.org/#/foo'),articleKey('https://example.org/#/bar'));
  assert.equal(articleUrl('https://example.org/#part'),'https://example.org/');
});

test('Repair matches URLs, deduplicates, protects edits and verifies receipts',async t=>{
  const dir=await scratch(),store=new Store(path.join(dir,'jobs.sqlite'));
  t.after(()=>store.close());
  const job=store.enqueue('https://example.org/old').job;
  const urls=['https://example.org/a?a=1#i','https://example.org/b'];
  const html='<main data-wx2md-body>'+urls.map(u=>'<img data-src="'+u+'" src="data:image/png;base64,'+pixel+'">').join('')+'</main>';
  const md=urls.map(u=>'![测试]('+u+')').join('\n');
  const m={status:'partial',format_version:4,formats:['markdown','html','images','metadata'],file_names:{markdown:'a.md',html:'a.html',metadata:'a_metadata.json'},
    files:{},failed_images:urls.map(url=>({url})),warnings:['2 张正文原图下载失败，请检查保存结果。'],offline_check:{bodyPresent:true,images:2}};
  for(const [name,data] of [['a.md',md],['a.html',html]]){
    await writeFile(path.join(dir,name),data);
    m.files[name]={bytes:Buffer.byteLength(data),sha256:hash(data)};
  }
  await writeFile(path.join(dir,'a_metadata.json'),JSON.stringify(m));
  store.update(job.id,{output_dir:dir,metadata:m,status:'partial'});
  const repair=()=>repairArchive(store,job.id,{dataDir:dir,config:{},version:'1.6.1.p'});
  assert.equal((await repair()).fixed,2);
  const updated=store.get(job.id);
  assert.equal(updated.metadata.image_files.length,1);
  assert.equal(updated.status,'completed');
  const receipt=await inspectReceiptJob(updated);
  assert.equal(receipt.resultStatus,'completed');
  assert.match(buildReceiptParts([receipt])[0],/恢复 2 处/);
  assert.equal((await repair()).changed,false);
  assert.equal((await readdir(path.join(dir,'repair-backups'))).length,1);
  await writeFile(path.join(dir,'a.md'),'user edits');
  await assert.rejects(repair,/已被修改/);
});

test('Direct video is preserved byte-for-byte and plays offline, cover-only cards are reported',{timeout:90000},async t=>{
  const dir=await scratch(), browser=await launchBrowser({});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const frames=await page.evaluate(()=>['#ff0000','#0000ff'].map(color=>{
    const c=document.createElement('canvas');c.width=32;c.height=32;
    const ctx=c.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,32,32);
    return c.toDataURL('image/webp').split(',')[1];
  }));
  // Build a two-frame WebM from the browser's own opaque WebP (VP8) frames.
  const hex=value=>Buffer.from(value,'hex');
  const tag=(id,...parts)=>{
    const data=Buffer.concat(parts);
    const size=Buffer.alloc(2);
    size.writeUInt16BE(0x4000+data.length);
    return Buffer.concat([hex(id),size,data]);
  };
  function vp8(frame) {
    const b=Buffer.from(frame,'base64');
    const offset=b.indexOf('VP8 ');
    assert.ok(offset>0);
    return b.subarray(offset+8,offset+8+b.readUInt32LE(offset+4));
  }
  const bytes=Buffer.concat([
    tag('1a45dfa3',tag('4286',hex('01')),tag('42f7',hex('01')),tag('42f2',hex('04')),tag('42f3',hex('08')),
      tag('4282',Buffer.from('webm')),tag('4287',hex('02')),tag('4285',hex('02'))),
    tag('18538067',
      tag('1549a966',tag('2ad7b1',hex('0f4240')),tag('4d80',Buffer.from('test')),tag('5741',Buffer.from('test'))),
      tag('1654ae6b',tag('ae',tag('d7',hex('01')),tag('73c5',hex('01')),tag('83',hex('01')),
        tag('86',Buffer.from('V_VP8')),tag('e0',tag('b0',hex('20')),tag('ba',hex('20'))))),
      tag('1f43b675',tag('e7',hex('00')),...frames.map((frame,i)=>tag('a3',hex(i?'8101f480':'81000080'),vp8(frame))))
    )
  ]);
  const server=createServer((req,res)=>{
    if(req.url==='/broken.png'){res.writeHead(404);return res.end();}
    if(req.url==='/vid'){res.writeHead(200,{'Content-Type':'video/webm','Content-Length':bytes.length});return res.end(bytes);}
    if(req.url==='/poster'){res.writeHead(200,{'Content-Type':'image/png'});return res.end(Buffer.from(pixel,'base64'));}
    res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'});
    res.end('<h1 id="activity-name">媒体测试</h1><div id="js_content"><p>这是一段本地生成用于测试保存媒体的正文。</p><img data-src="/broken.png#imgIndex=1" onerror="this.src=\'data:image/png;base64,'+pixel+'\'"><video controls><source src="/vid"></video><mp-common-videosnap data-url="/poster"></mp-common-videosnap></div>');
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>server.close());
  const origin='http://127.0.0.1:'+server.address().port;
  const result=await archiveArticle({id:randomUUID(),url:origin+'/s/fixture'},{archiveDir:dir},()=>{},{fixtureOrigin:origin});
  const m=result.metadata;
  assert.equal(m.media[0].sha256,hash(bytes));
  assert.equal(m.media[0].playable,true);
  assert.equal(m.media[1].embedded,false);
  assert.equal(m.status,'partial');
  assert.equal(m.failed_images.length,0);
  assert.equal(m.recovered_images,1);
  assert.match(await readFile(path.join(result.outputDir,m.file_names.markdown),'utf8'),/images\/001.png/);
  const html=await readFile(path.join(result.outputDir,m.file_names.html),'utf8');
  await page.context().setOffline(true);
  await page.setContent(html);
  assert.equal(await page.locator('video').count(),1);
  assert.equal(await page.locator('video').evaluate(async video=>{video.muted=true;await video.play();return !video.paused;}),true);
});
