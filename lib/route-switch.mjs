import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isWindows, jsonFile, atomicWrite, systemProxy, setSystemProxy, powershell, portHints } from './windows.mjs';

const exec = promisify(execFile);
const tail = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe');
const control = path.join(process.env.ProgramData || 'C:\\ProgramData', 'JerryChatGPTRoute', 'control.json');

export function quotaFromSubscription(data) {
  const d = data?.data || data;
  const total = Number(d?.transfer_enable), upload = Number(d?.u), download = Number(d?.d);
  if (![total, upload, download].every(Number.isFinite) || total <= 0 || upload < 0 || download < 0) return null;
  return { total, used: upload + download, remaining: Math.max(0, total - upload - download), expires: Number(d?.expired_at) || null };
}

export function createSwitch(ops) {
  let busy = false, cached = null;
  async function get(force = false) {
    if (!force && cached && Date.now() - cached.at < 10000) return cached.value;
    const [ts, proxy, legacy, saved, extra] = await Promise.all([ops.tailscale(), ops.proxy(), ops.legacy(), ops.saved(), ops.extra ? ops.extra() : {}]);
    const selected = ts.exitIp || saved.exitIp || '';
    const mode = !ts.available || legacy === 'active' || legacy === 'unknown' || (proxy.enabled && !proxy.isSaturn) || (!proxy.enabled && extra.blocking) ? 'other' : ts.exitIp ? (proxy.enabled || !ts.exitOnline ? 'other' : 'tailscale') : proxy.enabled ? 'saturn' : 'direct';
    const value = { mode, available: ts.available, exitAvailable: Boolean(selected), exitName: ts.exitName || '', legacy, proxyAvailable: proxy.available, autoDetect: Boolean(extra.autoDetect) };
    cached = { at: Date.now(), value }; return value;
  }
  async function change(target) {
    if (!['direct', 'tailscale', 'saturn'].includes(target)) throw new Error('线路选项无效');
    if (busy) throw new Error('线路切换正在进行，请稍候');
    busy = true;
    try {
      const [ts, proxy, legacy, saved] = await Promise.all([ops.tailscale(), ops.proxy(), ops.legacy(), ops.saved()]);
      if (!ts.available) throw new Error('Tailscale未连接，请先检查客户端');
      if (legacy === 'unknown') throw new Error('无法确认旧专用通道状态');
      if (!proxy.available) throw new Error('无法确认系统代理状态');
      if (proxy.enabled && !proxy.isSaturn) throw new Error('检测到其他系统代理，请先在原程序中处理');
      const exitIp = ts.exitIp || saved.exitIp || '';
      if (exitIp && !net.isIP(exitIp)) throw new Error('出口节点地址无效');
      if (target === 'tailscale' && !exitIp) throw new Error('请先在Tailscale选择一次出口节点');
      if (target === 'saturn') await ops.checkSaturn();
      if (ts.exitIp) await ops.save({ exitIp: ts.exitIp });
      const proxySnapshot = ops.capture ? await ops.capture() : null;
      let legacyPaused = false, changed = false;
      try {
        if (legacy === 'active') { if (!ops.legacyControl) throw new Error('请先暂停旧专用通道'); await ops.legacyControl('Pause'); legacyPaused = true; }
        changed = true;
        if (target !== 'saturn') await ops.disableProxy();
        await ops.setExit(target === 'tailscale' ? exitIp : '');
        if (target === 'saturn') await ops.enableSaturn();
        let after;
        for (let i = 0; i < 12; i++) {
          after = await get(true);
          if (after.mode === target) return after;
          await new Promise(resolve => setTimeout(resolve, 500));
        }
        throw new Error('线路状态读回不一致');
      } catch (error) {
        try { if (changed) { await ops.disableProxy(); await ops.setExit(ts.exitIp || ''); if (ops.restoreSnapshot && proxySnapshot) await ops.restoreSnapshot(proxySnapshot); else if (proxy.enabled) await ops.restoreProxy(proxy); } if (legacyPaused) await ops.legacyControl('Resume'); } catch { throw new Error('切换未完成，自动恢复未确认，请检查线路状态'); }
        throw new Error('切换未完成，已尝试恢复原线路：' + error.message);
      }
    } finally { busy = false; cached = null; }
  }
  return { get, change };
}

export function windowsSwitch(stateRoot) {
  const stateFile = path.join(stateRoot, 'network-switch.json');
  async function tailscale() {
    if (!isWindows) return { available: false, exitIp: '' };
    try {
      const { stdout } = await exec(tail, ['status', '--json'], { windowsHide: true, timeout: 8000, maxBuffer: 4 * 1024 * 1024 });
      const data = JSON.parse(stdout); const ip = data.ExitNodeStatus?.TailscaleIPs?.[0]?.split('/')[0] || '';
      const selectedPeer = Object.values(data.Peer || {}).find(peer => peer.ID === data.ExitNodeStatus?.ID);
      return { available: data.BackendState === 'Running', exitIp: ip, exitOnline: data.ExitNodeStatus?.Online === true, exitName: selectedPeer?.HostName || '' };
    } catch { return { available: false, exitIp: '' }; }
  }
  const ops = {
    tailscale,
    proxy: async () => { const [p, ports] = await Promise.all([systemProxy(true), portHints()]); return { ...p, isSaturn: p.enabled && p.server === `127.0.0.1:${ports?.[0]}` }; },
    extra: async () => { try { const out = await powershell(`$p=Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'; $s=(netsh winhttp show advproxy | Out-String); $w=$s.Substring($s.IndexOf('{')) | ConvertFrom-Json; $x=([bool]$w.ProxyIsEnabled -or [bool]$w.AutoConfigIsEnabled -or [bool]$p.AutoConfigURL -or [bool][Environment]::GetEnvironmentVariable('HTTP_PROXY','User') -or [bool][Environment]::GetEnvironmentVariable('HTTPS_PROXY','User') -or [bool][Environment]::GetEnvironmentVariable('ALL_PROXY','User')); @{blocking=$x;autoDetect=[bool]$w.AutoDetect}|ConvertTo-Json -Compress`); return JSON.parse(out); } catch { return { blocking: true }; } },
    legacy: async () => { try { await fs.access(control); } catch (e) { return e.code === 'ENOENT' ? 'absent' : 'unknown'; } const x = await jsonFile(control); return x?.mode === 'paused' ? 'paused' : x?.mode === 'enabled' ? 'active' : 'unknown'; },
    saved: async () => await jsonFile(stateFile) || {},
    save: x => atomicWrite(stateFile, JSON.stringify(x) + '\n'),
    capture: async () => {
      const out = await powershell(`$p=Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'; $s=(netsh winhttp show advproxy | Out-String); $w=$s.Substring($s.IndexOf('{')) | ConvertFrom-Json; if($p.AutoConfigURL -or $w.AutoConfigIsEnabled -or ([string]$w.Proxy).Contains('@')){throw 'unsupported proxy configuration'}; @{enabled=[int]$p.ProxyEnable;server=[string]$p.ProxyServer;bypass=[string]$p.ProxyOverride;winhttp=@{Proxy=[string]$w.Proxy;ProxyBypass=[string]$w.ProxyBypass;AutoconfigUrl='';AutoDetect=[bool]$w.AutoDetect};http=[Environment]::GetEnvironmentVariable('HTTP_PROXY','User');https=[Environment]::GetEnvironmentVariable('HTTPS_PROXY','User');all=[Environment]::GetEnvironmentVariable('ALL_PROXY','User')}|ConvertTo-Json -Compress -Depth 4`);
      return JSON.parse(out);
    },
    restoreSnapshot: async x => {
      await powershell(`$ErrorActionPreference='Stop'; $x=([Console]::In.ReadToEnd()|ConvertFrom-Json); $f=Join-Path $env:TEMP ('network-panel-restore-'+[guid]::NewGuid().ToString('N')+'.json'); try { [IO.File]::WriteAllText($f,($x.winhttp|ConvertTo-Json -Compress),[Text.UTF8Encoding]::new($false)); & netsh winhttp set advproxy setting-scope=user ('settings-file='+$f) | Out-Null; if($LASTEXITCODE -ne 0){throw 'winhttp'}; $k='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'; Set-ItemProperty $k ProxyServer ([string]$x.server); Set-ItemProperty $k ProxyOverride ([string]$x.bypass); Set-ItemProperty $k ProxyEnable ([int]$x.enabled); foreach($n in @('http','https','all')){[Environment]::SetEnvironmentVariable(($n.ToUpper()+'_PROXY'),$x.$n,'User')} } finally { Remove-Item -LiteralPath $f -Force -ErrorAction SilentlyContinue }`, x);
    },
    legacyControl: async action => {
      const script = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'JerryChatGPTRoute', 'Control-Route.ps1');
      try { await fs.access(script); } catch { throw new Error('未找到旧专用通道管理入口'); }
      await powershell(`$x=([Console]::In.ReadToEnd()|ConvertFrom-Json); & $x.script -Action $x.action`, { script, action }, 15000);
      const expected = action === 'Pause' ? 'paused' : 'enabled';
      for (let i=0; i<40; i++) { if ((await jsonFile(control))?.mode === expected) return; await new Promise(r => setTimeout(r, 500)); }
      throw new Error('旧专用通道状态未确认，请检查管理员提示');
    },
    setExit: async ip => { await exec(tail, ['set', '--exit-node=' + ip], { windowsHide: true, timeout: 15000 }); },
    checkSaturn: async () => {
      const p = await portHints(); if (!p?.[0]) throw new Error('土星通信后台未就绪');
      await new Promise((resolve, reject) => { const socket = net.createConnection({ host: '127.0.0.1', port: p[0] }); socket.setTimeout(2000); socket.once('connect', () => { socket.destroy(); resolve(); }); const fail = () => { socket.destroy(); reject(new Error('土星通信后台未就绪')); }; socket.once('timeout', fail); socket.once('error', fail); });
    },
    enableSaturn: async () => { const p = await portHints(); await setSystemProxy(true, p?.[0]); },
    restoreProxy: async old => { const m = /^127\.0\.0\.1:(\d+)$/.exec(old.server || ''); if (!m) throw new Error('原代理需要手动恢复'); await setSystemProxy(true, Number(m[1])); },
    disableProxy: async () => {
      const p = await systemProxy(true);
      if (p.enabled) await setSystemProxy(false, 0);
      await powershell(`$ErrorActionPreference='Stop'; $p=Join-Path $env:TEMP ('network-panel-direct-'+[guid]::NewGuid().ToString('N')+'.json'); try { [IO.File]::WriteAllText($p,'{"Proxy":"","ProxyBypass":"","AutoconfigUrl":"","AutoDetect":false}',[Text.UTF8Encoding]::new($false)); & netsh winhttp set advproxy setting-scope=user ('settings-file='+$p) | Out-Null; if($LASTEXITCODE -ne 0){throw 'winhttp'}; foreach($n in @('HTTP_PROXY','HTTPS_PROXY','ALL_PROXY')){[Environment]::SetEnvironmentVariable($n,$null,'User')} } finally { Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue }`);
    }
  };
  return createSwitch(ops);
}

export function createQuotaReader({ readAuth, request, now = Date.now }) {
  let cache = null;
  return async function quota() {
    if (cache && now() - cache.at < 300000) return cache.value;
    let value;
    try {
      const auth = await readAuth();
      if (!auth) value = { available: false, reason: '请先登录土星通信' };
      else { const data = await request(auth); const q = quotaFromSubscription(data); value = q ? { available: true, ...q } : { available: false, reason: '土星未返回可用流量数据' }; }
    } catch { value = { available: false, reason: '暂时无法读取土星流量' }; }
    cache = { at: now(), value }; return value;
  };
}

export const readSaturnQuota = createQuotaReader({
  readAuth: async () => { try { return (await fs.readFile(path.join(process.env.APPDATA || '', 'tidalab', 'auth_data'), 'utf8')).trim(); } catch { return ''; } },
  request: async auth => { const r = await fetch('https://tx0cdn.com/api/v1/user/getSubscribe', { headers: { Authorization: auth }, redirect: 'error', signal: AbortSignal.timeout(8000) }); if (!r.ok) throw new Error('quota unavailable'); return r.json(); }
});
