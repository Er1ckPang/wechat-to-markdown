export const modes = {
  light: ['markdown', 'images', 'metadata'],
  standard: ['markdown', 'images', 'metadata', 'html'],
  full: ['markdown', 'images', 'metadata', 'html', 'mobile', 'desktop']
};
export function formats(value = 'standard') {
  const list = typeof value === 'string' && Object.hasOwn(modes, value) ? modes[value] : value;
  if (!Array.isArray(list) || !list.length || list.some((item) => !modes.full.includes(item))) {
    throw new Error('请至少选择一种有效的保存格式。');
  }
  return modes.full.filter((item) => list.includes(item));
}
export const profiles = {
  mobile: { width: 432, height: 768, ratio: '9:16', label: '手机' },
  desktop: { width: 1280, height: 720, ratio: '16:9', label: '电脑' }
};
