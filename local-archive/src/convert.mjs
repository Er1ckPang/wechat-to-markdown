import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { profiles } from './formats.mjs';
import { launchBrowser, archiveArticle } from './archive.mjs';
import { captureScreenshot } from './screenshot.mjs';
import { articleUrl, safeName } from './urls.mjs';

export async function convert({ input, link, job, names, scale, directory, config, slot, progress }) {
  if (!names.length || names.some((k) => !Object.hasOwn(profiles, k)) || ![1, 2, 3, 4].includes(scale))
    throw new Error('请选择窗口和清晰度。');
  if (link) {
    const result = await archiveArticle(
      { id: 'convert', url: articleUrl(link), source: 'convert' },
      { ...config, showBrowser: false, formats: names, archiveDir: directory, screenshotScale: scale },
      progress,
      { withCaptureSlot: slot }
    );
    return {
      warnings: result.metadata.warnings,
      files: result.metadata.screenshots.map((n) => path.join(result.outputDir, n))
    };
  }
  if (job) {
    const name = job.metadata?.file_names?.html;
    if (!job.output_dir || !name || /[\\/]/.test(name) || !/\.html$/i.test(name))
      throw new Error('该记录没有内嵌 HTML。');
    input = path.join(job.output_dir, name);
  }
  if (!input || (await stat(input)).size > 128 * 1024 * 1024) throw new Error('请选择不超过 128 MB 的内嵌 HTML。');
  return slot(async () => {
    const browser = await launchBrowser({ ...config, showBrowser: false });
    const timer = setTimeout(() => browser.close().catch(() => {}), 300000);
    const warnings = [],
      files = [];
    try {
      const data = await readFile(input);
      // Serve one inert document from a synthetic origin. No file: access or network fall-through.
      const context = await browser.newContext({
        serviceWorkers: 'block',
        deviceScaleFactor: scale,
        locale: 'zh-CN',
        timezoneId: 'Asia/Shanghai'
      });
      const url = 'https://wx2md.invalid/offline';
      await context.route('**/*', (route) => route.abort());
      for (const key of new Set(names)) {
        const profile = profiles[key];
        progress('正在排版' + profile.label + '长图');
        const page = await context.newPage();
        try {
          let sent = false;
          await page.setViewportSize({ width: profile.width, height: profile.height });
          await page.route(url, (route) => {
            if (sent || route.request().resourceType() !== 'document') return route.abort();
            sent = true;
            return route.fulfill({
              contentType: 'text/html; charset=utf-8',
              headers: {
                'Content-Security-Policy':
                  "default-src 'none'; script-src 'none'; object-src 'none'; img-src data:; style-src 'unsafe-inline' data:; font-src data:; base-uri 'none'; frame-src 'none'"
              },
              body: data
            });
          });
          await page.goto(url, { waitUntil: 'load', timeout: 30000 });
          const { title, missing } = await page.evaluate(async () => {
            const body = document.querySelector('[data-wx2md-body],#js_content') || document.body;
            body.setAttribute('data-wx2md-body', '');
            const images = [...body.querySelectorAll('img')];
            await Promise.all(
              images.map((i) => {
                i.loading = 'eager';
                return i.decode().catch(() => {});
              })
            );
            if (!body.innerText.trim() && !images.length && !body.querySelector('svg'))
              throw new Error('没有可用的静态正文。');
            return { title: document.title, missing: images.filter((i) => !i.naturalWidth).length };
          });
          if (missing) warnings.push(profile.label + '视图缺少 ' + missing + ' 张图片，请使用图片内嵌 HTML。');
          const result = await captureScreenshot(page, directory, warnings, scale, progress, {
            stem: safeName(job?.title || title || '离线文章', 58) + '_' + profile.label,
            label: profile.label,
            fitToViewport: true,
            cropToArticle: true,
            singleFile: true
          });
          files.push(...result.files.map((n) => path.join(directory, n)));
        } finally {
          await page.close();
        }
      }
      return { warnings, files };
    } finally {
      clearTimeout(timer);
      await browser.close().catch(() => {});
    }
  });
}
