import { articleUrl } from './urls.mjs';

// Run on offline data only. Never fetch a URL found in an image.
export async function inspectAssets(page, targets = [], baseUrl = undefined) {
  const assets = await page.evaluate(async ({ targets, baseUrl }) => {
    const key = url => url.split('#')[0];
    const wanted = new Set(targets.map(key));
    const result = [];
    let candidates = 0;
    const images = document.querySelectorAll('[data-wx2md-body] img:not([data-wx2md-cover]), #js_content img:not([data-wx2md-cover])');
    for (const [index, image] of images.entries()) {
      const src = image.getAttribute('src') || '';
      if (!/^data:image\/(png|webp|jpeg|jpg|gif|avif|bmp);base64,/i.test(src)) continue;
      const urls = [image.dataset.src, image.dataset.sfOriginalSrc, image.dataset.wx2mdSource]
        .flatMap(value => {
          if (!value || value.startsWith('data:')) return [];
          try {
            const url = new URL(value,baseUrl);
            return /^https?:$/.test(url.protocol) ? [url.href] : [];
          } catch { return []; }
        });
      const needed = urls.some(url => wanted.has(key(url)));
      if (!needed && candidates >= 48) continue;
      try { await image.decode(); } catch { continue; }
      const width = image.naturalWidth, height = image.naturalHeight;
      if (!width || !height) continue;
      const row = { urls, index: Number(image.dataset.wx2mdNumber || index+1)-1, width, height, alt: image.alt || '' };
      if (needed && src.length <= 35 * 1024 * 1024) row.data = src;
      if (candidates < 48 && Math.min(width,height) >= 80 && width/height >= 0.7 && width/height <= 1.45) {
        candidates++;
        const canvas = document.createElement('canvas'), ratio = Math.min(1, 520 / Math.max(width, height));
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
        try {
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = 'white';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
          row.png = canvas.toDataURL('image/png').split(',')[1];
        } catch { /* The raster may be unavailable in this browser. */ }
      }
      if (row.data || row.png) result.push(row);
    }
    return result;
  }, { targets, baseUrl });
  const recovered = new Map(), links = new Map();
  for (const row of assets) {
    if (row.data) for (const url of row.urls) recovered.set(url.split('#')[0], row);
    if (!row.png) continue;
    try {
      const {default:jsQR} = await import('jsqr');
      const {PNG} = await import('pngjs');
      const { data, width, height } = PNG.sync.read(Buffer.from(row.png, 'base64'));
      const raw = jsQR(new Uint8ClampedArray(data), width, height, { inversionAttempts: 'dontInvert' })?.data;
      if (!raw || raw.length > 2048) continue;
      const url = articleUrl(raw);
      if (/^https?:\/\/weixin\.qq\.com\/r\//.test(url)) continue;
      if (!links.has(url)) links.set(url,{url, image:row.index + 1});
    } catch { /* Non-web QR or damaged image. */ }
    finally { delete row.png; }
    await new Promise(done => setImmediate(done));
  }
  return { recovered, links: [...links.values()] };
}

export function describeAssets(m) {
  const names = m.file_names || {}, check = m.offline_check, result = [];
  if (names.html && check) {
    const missing = Math.max(check.missingImages || 0, check.remoteImages || 0);
    result.push(missing ? 'HTML 有 ' + missing + ' 处图片需检查' :
      check.bodyPresent ? 'HTML 正文可离线查看' + (check.images ? ' · ' + check.images + ' 处图片' : '') : 'HTML 正文未确认');
  }
  if (names.markdown) {
    const n = m.image_files?.length || 0, failed = m.failed_images?.length || 0;
    result.push(m.markdown_images?.mode === 'remote' ? 'Markdown 保留在线配图' :
      'Markdown 本地图片 ' + n + ' 张' + (failed ? ' · 缺 ' + failed + ' 张' : '') +
      (m.recovered_images ? ' · 从网页恢复 ' + m.recovered_images + ' 处' : ''));
  }
  if (names.html && Array.isArray(m.media) && m.media.length) {
    for (const [kind,label] of [['video','视频'],['audio','音频']]) {
      const rows = m.media.filter(v => v?.kind === kind);
      if (rows.length) {
        const ok = rows.filter(v => v.embedded && v.playable).length;
        result.push(label + '离线播放通过 ' + ok + '/' + rows.length);
      }
    }
  }
  return result;
}
