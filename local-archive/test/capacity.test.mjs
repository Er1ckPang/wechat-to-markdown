import { test } from 'node:test';
import assert from 'node:assert/strict';
import { containerLimits, recommend, capacityMonitor } from '../src/capacity.mjs';
test('Windows、Mac 和 i3 飞牛保守并发与 cgroup v1/v2 的资源上限', () => {
  const normal = { cpus: 4, total: 8, free: 4, load: 0.12, nasMode: true };
  assert.equal(recommend(normal).limit, 2);
  for (const limits of [{ cpus: 2 }, { total: 4 }, { free: 2 }, { load: 0.73 }, { shots: true }])
    assert.equal(recommend({ ...normal, ...limits }).limit, 1);
  const high = { cpus: 16, total: 32, free: 10, load: 0.1 };
  assert.equal(recommend(high).limit, 3);
  assert.equal(recommend({ ...high, nasMode: true }).limit, 2);
  for (const files of [
    { 'cpu.max': '150000 100000', 'memory.max': '4096', 'memory.current': '1024' },
    {
      'cpu/cpu.cfs_quota_us': '150000',
      'cpu/cpu.cfs_period_us': '100000',
      'memory/memory.limit_in_bytes': '4096',
      'memory/memory.usage_in_bytes': '1024'
    }
  ]) {
    assert.deepEqual(
      containerLimits((k) => files[k] || ''),
      { cpus: 1, total: 4096, free: 3072 }
    );
  }
});
test('并发自动降档、逐步恢复、手动覆盖', () => {
  let time = 0,
    load = null;
  const monitor = capacityMonitor({ now: () => time, sample: () => ({ cpus: 16, total: 32, free: 12, load }) });
  const auto = { concurrency: 'auto' };
  assert.equal(monitor(auto).limit, 1);
  time += 3000;
  load = 0.2;
  assert.equal(monitor(auto).limit, 2);
  time += 9000;
  assert.equal(monitor(auto).limit, 3);
  time += 3000;
  load = 0.88;
  assert.equal(monitor(auto).limit, 1);
  time += 3000;
  load = 0.1;
  assert.equal(monitor(auto).limit, 1);
  time += 6000;
  assert.equal(monitor(auto).limit, 2);
  assert.equal(monitor({ concurrency: 4 }).limit, 4);
});
