import test from 'node:test';
import assert from 'node:assert/strict';
import { createSwitch, quotaFromSubscription, createQuotaReader } from '../lib/route-switch.mjs';

function fixture() {
  const state = { exitIp: '192.0.2.25', saved: '', enabled: false, legacy: 'paused', calls: [] };
  const ops = {
    tailscale: async () => ({ available: true, exitIp: state.exitIp, exitOnline: true, exitName: 'sample-exit' }),
    proxy: async () => ({ available: true, enabled: state.enabled, isSaturn: state.enabled, server: '127.0.0.1:54612' }),
    legacy: async () => state.legacy,
    saved: async () => ({ exitIp: state.saved }),
    save: async x => { state.saved = x.exitIp; },
    setExit: async x => { state.calls.push(['exit', x]); state.exitIp = x; },
    checkSaturn: async () => state.calls.push(['check']),
    enableSaturn: async () => { state.calls.push(['enable']); state.enabled = true; },
    disableProxy: async () => { state.calls.push(['disable']); state.enabled = false; },
    restoreProxy: async () => { state.enabled = true; }
  };
  return { state, ops, sw: createSwitch(ops) };
}

test('direct, Saturn and Tailscale transitions remember the original exit node', async () => {
  const f = fixture();
  assert.equal((await f.sw.get()).mode, 'tailscale');
  assert.equal((await f.sw.get()).exitName, 'sample-exit');
  assert.equal((await f.sw.change('direct')).mode, 'direct');
  assert.equal(f.state.saved, '192.0.2.25');
  assert.equal((await f.sw.change('saturn')).mode, 'saturn');
  assert.equal(f.state.enabled, true);
  assert.equal((await f.sw.change('tailscale')).mode, 'tailscale');
  assert.equal(f.state.exitIp, '192.0.2.25');
  assert.equal(f.state.enabled, false);
});
test('other proxies and active legacy tunnel prevent changes', async () => {
  const f = fixture(); f.state.legacy = 'active';
  await assert.rejects(f.sw.change('direct'), /专用通道/);
  assert.deepEqual(f.state.calls, []);
  f.state.legacy = 'paused'; f.ops.proxy = async () => ({ available: true, enabled: true, isSaturn: false });
  await assert.rejects(f.sw.change('saturn'), /其他系统代理/);
  assert.deepEqual(f.state.calls, []);
});
test('legacy pause happens before other changes and a failed pause preserves the current exit', async () => {
  const f = fixture(); f.state.legacy = 'active';
  f.ops.legacyControl = async () => { throw new Error('permission denied'); };
  await assert.rejects(f.sw.change('direct'));
  assert.equal(f.state.exitIp, '192.0.2.25'); assert.deepEqual(f.state.calls, []);
});
test('invalid target and missing saved exit never mutate network state', async () => {
  const f = fixture(); await assert.rejects(f.sw.change('invalid'), /无效/);
  f.state.exitIp = ''; await assert.rejects(f.sw.change('tailscale'), /选择一次/);
  assert.deepEqual(f.state.calls, []);
});
test('failed Saturn enable restores the original Tailscale exit', async () => {
  const f = fixture(); f.ops.enableSaturn = async () => { throw new Error('test failure'); };
  await assert.rejects(f.sw.change('saturn'), /恢复原线路/);
  assert.equal(f.state.exitIp, '192.0.2.25');
  assert.equal(f.state.enabled, false);
});
test('quota is derived from actual subscription bytes and never invents a balance', async () => {
  assert.deepEqual(quotaFromSubscription({data:{transfer_enable:1000,u:200,d:300,expired_at:42}}), {total:1000,used:500,remaining:500,expires:42});
  assert.equal(quotaFromSubscription({data:{}}), null);
  let requests=0; const absent = createQuotaReader({readAuth:async()=>'',request:async()=>{requests++;}});
  assert.equal((await absent()).available, false); assert.equal(requests, 0);
  const read = createQuotaReader({readAuth:async()=>'fixture-auth',request:async()=>{requests++; return {data:{transfer_enable:1000,u:200,d:300}};}});
  assert.equal((await read()).remaining, 500); await read(); assert.equal(requests, 1);
});
