import os from 'node:os';
import { readFileSync } from 'node:fs';
import { concurrency } from './limits.mjs';
const GiB = 2 ** 30;
const read = (file) => {
  try {
    return readFileSync('/sys/fs/cgroup/' + file, 'utf8').trim();
  } catch {
    return '';
  }
};

export function containerLimits(get = read) {
  const [quota, period] = get('cpu.max').split(/\s+/);
  const cpu = Number(quota || get('cpu/cpu.cfs_quota_us')) / Number(period || get('cpu/cpu.cfs_period_us'));
  const max = Number(get('memory.max') || get('memory/memory.limit_in_bytes'));
  const used = Number(get('memory.current') || get('memory/memory.usage_in_bytes'));
  return {
    cpus: cpu > 0 && Number.isFinite(cpu) ? Math.max(1, Math.floor(cpu)) : Infinity,
    total: max > 0 ? max : Infinity,
    free: max > 0 ? Math.max(0, max - used) : Infinity
  };
}
export function recommend({ cpus, total, free, load, nasMode = false, shots = false }) {
  // Leave room for a foreground app or the NAS file cache. Never interrupt a running article.
  if (!Number.isFinite(load)) return { limit: 1, reason: '等待负载采样' };
  if (load >= 0.65) return { limit: 1, reason: 'CPU 繁忙' };
  if (cpus < 4) return { limit: 1, reason: '可用处理器不足 4 线程' };
  const reserve = shots ? 5 : 3.5;
  if (total < 6 || free < reserve) return { limit: 1, reason: '为其他应用预留内存' };
  if (load >= 0.5) return { limit: 1, reason: '当前系统负载较高' };
  if (!nasMode && cpus >= 12 && total >= 16 && free >= (shots ? 12 : 8) && load < 0.3)
    return { limit: 3, reason: '处理器和内存充裕' };
  return { limit: 2, reason: nasMode ? 'NAS 保守上限' : '保留前台应用资源' };
}

export function capacityMonitor({ now = Date.now, sample } = {}) {
  let previous,
    cached,
    sampledAt = -Infinity,
    lastIncrease = -Infinity;
  const inspect = () => {
    const times = os.cpus().map((cpu) => cpu.times);
    const idle = times.reduce((n, t) => n + t.idle, 0);
    const totalTicks = times.reduce((n, t) => n + Object.values(t).reduce((x, y) => x + y, 0), 0);
    const load =
      previous && totalTicks > previous.totalTicks
        ? Math.min(1, Math.max(0, 1 - (idle - previous.idle) / (totalTicks - previous.totalTicks)))
        : null;
    previous = { idle, totalTicks };
    const c =
      process.platform === 'linux' ? containerLimits() : { cpus: Infinity, total: Infinity, free: Infinity };
    return {
      cpus: Math.min(os.availableParallelism(), c.cpus),
      total: Math.min(os.totalmem(), c.total) / GiB,
      free: Math.min(os.freemem(), process.availableMemory?.() ?? Infinity, c.free) / GiB,
      load
    };
  };
  return (config) => {
    if (config.concurrency !== 'auto')
      return { mode: 'manual', limit: concurrency(config.concurrency), reason: '手动设置' };
    const time = now();
    if (cached && time - sampledAt < 3000) return cached;
    sampledAt = time;
    const resources = (sample || inspect)();
    const shots =
      ['full'].includes(config.formats) || ['desktop', 'mobile'].some((k) => config.formats?.includes(k));
    let { limit, reason } = recommend({ ...resources, nasMode: config.nasMode, shots });
    const old = cached?.limit || 1;
    if (limit > old) {
      if (time - lastIncrease < 9000) {
        limit = old;
        reason = '负载回落，等待稳定';
      } else {
        limit = old + 1;
        lastIncrease = time;
      }
    } else if (limit < old) lastIncrease = time;
    cached = {
      mode: 'auto',
      limit,
      reason,
      cpus: resources.cpus,
      freeGiB: Number(resources.free.toFixed(1)),
      cpuPercent: Number.isFinite(resources.load) ? Math.round(resources.load * 100) : null
    };
    return cached;
  };
}
