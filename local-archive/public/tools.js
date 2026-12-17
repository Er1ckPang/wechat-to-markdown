import {startSession, request as sessionFetch} from './session.js';
import { picker } from './formats.js';
const $ = (id) => document.getElementById(id);
const query = new URLSearchParams(location.search),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let token;
function report(message, error = false) {
  $('result').hidden = false;
  $('progress').textContent = message;
  $('progress').className = error ? 'error-text' : '';
}
function detail(text) {
  const p = document.createElement('p');
  p.textContent = text;
  $('details').append(p);
}
async function api(url, value) {
  const headers = { 'X-Wx2md-Token': token };
  const response = await sessionFetch(url, {
    headers,
    ...(value !== undefined ? { method: 'POST', body: value instanceof File ? value : JSON.stringify(value) } : {})
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.error);
  return data;
}
function bind(form, request) {
  $(form).onsubmit = async (event) => {
    event.preventDefault();
    $('details').replaceChildren();
    report('正在准备文件…');
    for (const b of document.querySelectorAll('button')) b.disabled = true;
    try {
      const [suffix, value] = request();
      const { id } = await api('/api/tools/' + form + suffix, value);
      for (;;) {
        const state = await api('/api/tools/' + id);
        if (state.error) throw Error(state.error);
        report(state.stage);
        if (state.done) {
          const r = state.result;
          if (r)
            detail(
              '处理 ' +
                r.count +
                ' 条 · 正文及图片 ' +
                r.files +
                ' 个文件 · 重复 ' +
                (r.duplicates || 0) +
                ' 条 · 跳过 ' +
                r.skipped +
                ' 条'
            );
          for (const issue of r?.issues || state.warnings || []) detail(issue);
          for (const file of state.downloads || []) {
            const a = document.createElement('a');
            a.href = file.url;
            a.download = file.name;
            a.textContent = '下载 ' + file.name;
            $('details').append(a);
          }
          break;
        }
        await sleep(800);
      }
    } catch (e) {
      report(e.message, true);
    } finally {
      for (const b of document.querySelectorAll('button')) b.disabled = false;
    }
  };
}
function file(id) {
  const f = $(id).files[0];
  if (!f) throw Error('请选择文件。');
  return f;
}
try {
  token = await startSession();
  const info = await api('/api/status'),
    origin = $('origin');
  if ($('convert')) {
    const job = query.get('job');
    if (job) {
      origin.options[2].hidden = false;
      origin.value = 'job';
      const saved = await api('/api/jobs/' + job);
      $('source').textContent = saved.url;
    }
    origin.onchange = () => {
      $('file-box').hidden = origin.value !== 'upload';
      $('url-box').hidden = origin.value !== 'link';
      $('source').hidden = origin.value !== 'job';
    };
    origin.onchange();
    $('scale').value = info.config.screenshotScale;
    bind('convert', () => {
      const names = ['mobile', 'desktop'].filter((k) => $(k).checked),
        scale = Number($('scale').value);
      if (!names.length) throw Error('请选择至少一种阅读窗口。');
      if (origin.value === 'upload')
        return ['?upload=html&' + new URLSearchParams({ names, scale }), file('html')];
      return ['', { names, scale, ...(origin.value === 'job' ? { job } : { link: $('link').value.trim() }) }];
    });
  } else {
    const show = (out) => {
      $('in').hidden = out;
      $('out').hidden = !out;
      $('result').hidden = true;
      $('tab-in').classList.toggle('active', !out);
      $('tab-out').classList.toggle('active', out);
    };
    $('tab-in').onclick = () => show(false);
    $('tab-out').onclick = () => show(true);
    show(location.hash === '#export');
    if (info.nasMode) origin.options[1].remove();
    origin.onchange = () => {
      $('zip-box').hidden = origin.value !== 'zip';
      $('folder-box').hidden = origin.value !== 'folder';
    };
    $('target').textContent =
      '导入到 ' + info.archiveDir + '。旧版请先在电脑上选择软件目录导入，再导出 ZIP 传到其他设备。';
    const input = picker($('in-formats')),
      output = picker($('out-formats'));
    query.delete('page');
    query.delete('pageSize');
    query.delete('sort');
    const result = await api('/api/jobs?' + query);
    $('filter-link').href = '/records.html?' + query;
    $('scope').textContent = (query.size ? '筛选结果' : '全部记录') + ' · ' + result.matched + ' 条';
    $('criteria').textContent = query.size
      ? '包含所有匹配页 · ' + Array.from(query.values()).join(' / ')
      : '包括已归档和未完成的记录。';
    bind('export', () => ['', { selection: output.get(), filters: Object.fromEntries(query) }]);
    bind('import', () =>
      origin.value === 'zip'
        ? ['?upload=zip&formats=' + input.get().join(','), file('zip')]
        : ['', { selection: input.get(), source: $('folder').value.trim() }]
    );
  }
} catch (e) {
  report(e.message, true);
}
