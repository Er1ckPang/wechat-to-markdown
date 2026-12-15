const sets = {
  light: ['markdown', 'images', 'metadata'],
  standard: ['markdown', 'images', 'metadata', 'html'],
  full: ['markdown', 'images', 'metadata', 'html', 'mobile', 'desktop']
};
const labels = {
  html: '内嵌图片 HTML',
  markdown: 'Markdown 正文',
  images: 'images 原图',
  metadata: 'metadata.json',
  desktop: '电脑长图',
  mobile: '手机长图'
};
export function picker(host, initial = sets.standard) {
  host.innerHTML =
    '<label>文件范围<select aria-label="文件范围"><option value="light">轻量 · Markdown、原图和元信息</option><option value="standard">标准 · 轻量 + 内嵌 HTML</option><option value="full">完整 · 标准 + 电脑和手机长图</option><option value="custom">自定义</option></select></label><div class="format-list"></div><p class="note" aria-live="polite"></p>';
  const select = host.querySelector('select'),
    boxes = [];
  for (const [k, v] of Object.entries(labels)) {
    const label = document.createElement('label'),
      input = document.createElement('input');
    label.className = 'check';
    input.type = 'checkbox';
    input.value = k;
    label.append(input, v);
    host.querySelector('.format-list').append(label);
    boxes.push(input);
  }
  const get = () => boxes.filter((b) => b.checked).map((b) => b.value);
  function report() {
    const v = get();
    select.value =
      Object.keys(sets).find((k) => sets[k].length === v.length && v.every((f) => sets[k].includes(f))) ||
      'custom';
    host.querySelector('p').textContent = !v.length
      ? '请至少选择一项。'
      : v.includes('markdown') && !v.includes('images')
        ? '未包含原图，Markdown 中的图片可能无法离线显示。'
        : '';
  }
  function set(value) {
    for (const b of boxes) b.checked = value.includes(b.value);
    report();
  }
  select.onchange = () => {
    if (sets[select.value]) set(sets[select.value]);
  };
  for (const b of boxes) b.onchange = report;
  set(initial);
  return { set, get };
}
