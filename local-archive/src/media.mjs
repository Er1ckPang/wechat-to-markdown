import { randomUUID } from 'node:crypto';
import { hash } from './urls.mjs';

// Replace players before SingleFile strips scripts/frames. Never load a player
// iframe, a blob URL, a playlist, or a private API to obtain video.
export async function collectMedia(page) {
  return page.evaluate(prefix => {
    const root = document.querySelector('[data-wx2md-body], #js_content');
    const rows = [];
    for (const player of root?.querySelectorAll('video,audio,mpvideo,mpvoice,mp-common-videosnap,iframe.video_iframe,iframe[data-vid]') || []) {
      if (!player.isConnected) continue;
      const native = player.matches('video,audio') ? player : player.querySelector('video,audio');
      const finder = player.matches('mp-common-videosnap');
      const poster = native?.poster || player.dataset.feedcoverurl || player.dataset.cover || '';
      const urls = [native?.currentSrc, native?.getAttribute('src'), native?.dataset.src,
        ...[...native?.querySelectorAll('source') || []].map(e=>e.getAttribute('src')),
        player.dataset.videoUrl, player.dataset.mp4Url, player.dataset.src, player.dataset.url]
        .filter(url=>url && url !== poster && !/^(?:blob|javascript):|\.m3u8(?:[?#]|$)/i.test(url))
        .flatMap(url=>{ try {return [new URL(url,document.baseURI).href];} catch {return [];} });
      const token = prefix + rows.length + '_';
      rows.push({token, kind:player.matches('audio,mpvoice')?'audio':'video',finder,poster,
        urls:[...new Set(urls)].slice(0,4), label:(player.dataset.desc || player.title || '').slice(0,300)});
      const mark = document.createElement('span');
      mark.textContent = token;
      player.replaceWith(mark);
    }
    return rows;
  },'wx2md_media_' + randomUUID() + '_');
}

const limit = 48 * 1024 * 1024;
async function download(url, {allowed, imported, signal}, remaining) {
  if (url.startsWith('data:')) {
    const match = /^data:[^,]*;base64,([\s\S]+)$/i.exec(url);
    if (!match || match[1].length > Math.ceil(remaining/3)*4) throw Error('内嵌媒体无效或过大');
    return Buffer.from(match[1],'base64');
  }
  if (imported) throw Error('导入文件未包含媒体');
  for (let i=0;i<5;i++) {
    if (!/^https?:\/\//i.test(url) || !await allowed(url)) throw Error('媒体来源不在允许范围');
    const response = await fetch(url,{redirect:'manual',signal,headers:{'accept-encoding':'identity'}});
    const redirect = response.headers.get('location');
    if ([301,302,303,307,308].includes(response.status) && redirect) {
      await response.body?.cancel(); url = new URL(redirect,url).href; continue;
    }
    const length = Number(response.headers.get('content-length'));
    if (response.status !== 200 || length > remaining || /mpegurl|text\/html/i.test(response.headers.get('content-type') || '')) {
      await response.body?.cancel();
      throw Error(length > remaining ? '超出本篇媒体容量上限' : '未取得完整媒体文件');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > remaining) throw Error('超出本篇媒体容量上限');
      chunks.push(chunk);
    }
    if (!size || (length && size !== length)) throw Error('媒体内容不完整');
    return Buffer.concat(chunks);
  }
  throw Error('媒体重定向过多');
}

function mime(bytes,kind) {
  if (bytes.toString('ascii',4,8)==='ftyp' && bytes.includes('moov') && bytes.includes('mdat')) return kind + '/mp4';
  if (bytes.subarray(0,4).toString('hex')==='1a45dfa3' && bytes.subarray(0,128).includes('webm') && bytes.includes(Buffer.from([0x1f,0x43,0xb6,0x75]))) return kind + '/webm';
  if (kind==='audio') {
    if (bytes.subarray(0,3).toString()==='ID3' || (bytes[0]===255 && (bytes[1]&224)===224)) return 'audio/mpeg';
    if (bytes.toString('ascii',0,4)==='OggS') return 'audio/ogg';
    if (bytes.toString('ascii',8,12)==='WAVE') return 'audio/wav';
  }
  throw Error('未识别为完整音视频文件');
}
const escape = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export async function embedMedia(html, rows, options) {
  const media = [];
  let remaining = limit;
  const signal = AbortSignal.timeout(60000);
  for (const [index,row] of rows.entries()) {
    const {token,kind,finder} = row;
    if (!['audio','video'].includes(kind) || !/^wx2md_media_[0-9a-f-]+_\d+_$/.test(token)) throw Error('播放器标识无效。');
    const item = {kind,embedded:false};
    media.push(item);
    if (!html.includes(token)) {item.reason='原页面播放器位置不可用';continue;}
    let poster = '', source = '';
    const read = (url,max) => download(url,{...options, signal:AbortSignal.any([signal,AbortSignal.timeout(25000)])},Math.min(max,remaining));
    if (index < 16 && !signal.aborted) {
      for (const url of row.urls) {
        try {
          const b = await read(url,remaining);
          const type = mime(b,kind);
          source = 'data:'+type+';base64,'+b.toString('base64');
          remaining -= b.length;
          Object.assign(item,{embedded:true,type,bytes:b.length,sha256:hash(b)});
          delete item.reason;
          break;
        } catch(error) { item.reason = error.message; }
      }
      if (row.poster && kind==='video') {
        try {
          const b = await read(row.poster,3*1024*1024);
          const type = b[0]===255 && b[1]===216 ? 'jpeg' : b.toString('ascii',1,4)==='PNG' ? 'png' : b.toString('ascii',8,12)==='WEBP' ? 'webp' : '';
          if (type) {poster = 'data:image/'+type+';base64,'+b.toString('base64'); remaining-=b.length;item.cover=true;}
        } catch { /* Optional cover. */ }
      }
    } else item.reason='媒体数量或时间达到上限';
    const label = kind==='audio'?'音频':finder?'视频号':'视频';
    if (!source) item.reason ||= finder ? '视频号卡片未提供视频直链' : '没有可下载的媒体直链';
    const style = 'style="display:block;max-width:100%;width:100%;height:auto"';
    const content = source
      ? '<'+kind+' data-wx2md-media="'+index+'" controls playsinline preload="metadata" '+style+' src="'+source+'"'+(poster?' poster="'+poster+'"':'')+'></'+kind+'>'
      : (poster?'<img data-wx2md-cover alt="视频封面" '+style+' src="'+poster+'">':'')+
        '<a rel="noopener noreferrer" target="_blank" href="'+escape(options.url)+'">'+label+'未内嵌，打开原文查看 ↗</a>';
    html = html.replace(token,()=>'<span style="display:block;margin:12px 0">'+content+ (row.label ? '<small style="display:block">'+escape(row.label)+'</small>' : '') +'</span>');
  }
  return {html,media};
}

export async function verifyMedia(page, media, warnings) {
  if (!media.length) return;
  const states = await page.evaluate(async () => Promise.all([...document.querySelectorAll('video[data-wx2md-media],audio[data-wx2md-media]')].map(async e=>{
    if (!e.error && e.readyState < 2) await new Promise(done=>{
      const timer=setTimeout(done,6000);
      e.onloadeddata=e.onerror=()=>{clearTimeout(timer);done();};
      e.preload='auto';
    });
    return [Number(e.dataset.wx2mdMedia),!e.error && e.readyState>=2 && (e.localName==='audio' || e.videoWidth>0)];
  })));
  media.forEach((v,i)=>{if(v.embedded)v.playable=states.some(([index,ok])=>index===i && ok);});
  const missing = media.filter(v=>!v.embedded);
  if (missing.length) warnings.push(missing.length+' 个音视频未能内嵌（'+ [...new Set(missing.map(v=>v.reason))].join('、')+'），请打开原文查看。');
  if (media.some(v=>v.embedded && !v.playable)) warnings.push('部分内嵌音视频未通过离线播放检查，请核对格式和浏览器支持。');
}
