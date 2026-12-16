import fs from 'node:fs/promises';
import path from 'node:path';
import { isIPv4, isIP } from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parse } from 'yaml';
import { isWindows, powershell, exists } from './windows.mjs';

const run = promisify(execFile);
const base = process.env.ProgramFiles || 'C:\\Program Files';
const home = path.join(base, 'CpcSplit');
const ts = path.join(base, 'Tailscale', 'tailscale.exe');
const curl = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'curl.exe');
const invoke = async (file, args, timeout = 4500) =>
  (await run(file, args, { timeout, windowsHide: true, maxBuffer: 2 ** 20 })).stdout.trim();
const peersOf = state => Object.values(state?.Peer || {});
const address = peer => peer?.TailscaleIPs?.find(isIPv4);
const isCpc = peer => /^cpc-/i.test(peer.HostName);
const getState = () => invoke(ts, ['status','--json']).then(JSON.parse).catch(() => null);

export function validSplit(config, state) {
  const rules = config?.rules;
  const cpc = config?.proxies?.find?.(p => p.name === 'CPC' && p.type === 'http' && +p.port === 17969);
  return Boolean(config?.mode === 'rule' && config.tun?.enable === true &&
    config.tun['auto-route'] === true && config.tun['route-exclude-address']?.includes('100.64.0.0/10') &&
    Array.isArray(rules) && rules.at(-1) === 'MATCH,CPC' && rules.includes('RULE-SET,china,DIRECT') &&
    cpc && isIPv4(cpc.server) && peersOf(state).some(p => isCpc(p) && address(p) === cpc.server));
}

const probe = String.raw`
$core = Join-Path $env:ProgramFiles 'CpcSplit\mihomo.exe'
$running = @(Get-Process -Name mihomo -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $core -or ($_.SessionId -eq 0 -and !$_.Path) }).Count -gt 0
$up = @([Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object { $_.Name -eq 'Meta' -and $_.OperationalStatus -eq 'Up' }).Count -gt 0
$task = ''
try {
  $svc = New-Object -ComObject Schedule.Service
  $svc.Connect()
  $t = $svc.GetFolder('\').GetTask('CpcSplit-Mihomo')
  if ($t) {
    $boot = @($t.Definition.Triggers | Where-Object { $_.Type -eq 8 -and $_.Enabled }).Count -gt 0
    $task = if (!$t.Enabled) { '任务已禁用' } elseif (!$boot) { '未启用开机触发' } elseif ($t.State -eq 4) { '开机自启 · 正在运行' } else { '开机自启 · 未运行' }
  }
} catch {}
@{running=$running;up=$up;task=$task} | ConvertTo-Json -Compress
`;

const latency = new Map();
async function peerInfo(p, force) {
  const ip = address(p);
  let route = !p.Online ? '离线' : p.CurAddr ? 'P2P 直连' : p.Relay && p.Active ? '中继 · ' + p.Relay : '等待探测';
  if (force && ip && p.Online) {
    const pong = await invoke(ts, ['ping','--c','2','--timeout','2s',ip],5500).catch(e => e.stdout || '');
    const hit = pong.split(/\r?\n/).filter(l => /^pong .* via /.test(l)).at(-1);
    if (hit) route = /via DERP/i.test(hit) ? '中继 · DERP' : /via peer-relay/i.test(hit) ? '设备中继' : 'P2P 直连';
    latency.set(ip, { route, time: Date.now(), value: hit?.match(/ in ([\d.]+\s*(?:ms|s|µs))/)?.[1] || '未响应' });
  }
  const last = latency.get(ip);
  return { name: p.HostName, path: route, latency: p.Online && (last?.route === route || (last?.route.startsWith('中继') && route.startsWith('中继'))) && Date.now()-last.time < 60000 ? last.value : '未测速' };
}

async function inspect(force) {
  const blank = { installed:false, active:false, issue:'', task:'未安装', peers:[], rules:[], custom:[] };
  if (!isWindows) return blank;
  const configPath = path.join(home,'config.yaml');
  if (!(await exists(configPath)) && !(await exists(path.join(home,'mihomo.exe')))) return blank;
  const [cfg, state, local, snapshot, binary, list] = await Promise.all([
    fs.readFile(configPath,'utf8').then(s=>parse(s)).catch(()=>null), getState(),
    powershell(probe,null,6500).then(JSON.parse).catch(()=>null),
    fs.readFile(path.join(home,'startup-check.xml')).then(b=>b.toString(b[0]===255?'utf16le':'utf8')).catch(()=>''),
    exists(path.join(home,'mihomo.exe')), exists(path.join(home,'cn.txt'))
  ]);
  const task = local?.task || (/<BootTrigger\b/.test(snapshot) && /CpcSplit\\mihomo.exe/i.test(snapshot) ? '开机自启已配置（快照，当前权限受限）' : '自启状态待管理员核验');
  const peers = await Promise.all(peersOf(state).filter(p => /^(?:cpc-|redmi|gti)/i.test(p.HostName)).slice(0,8).map(p=>peerInfo(p,force)));
  const rules = Array.isArray(cfg?.rules) ? cfg.rules.filter(r=>typeof r === 'string') : [];
  const custom = Array.isArray(cfg?.['x-panel-rules']) ? cfg['x-panel-rules'].filter(r=>rules.includes(r)) : [];
  const issue = !state || state.BackendState !== 'Running' ? 'Tailscale 未连接' :
    !binary || !list || !validSplit(cfg,state) ? '分流配置或组件不完整' :
    !local ? '无法读取后台状态' : !local.running ? 'Mihomo 未运行' : !local.up ? 'Meta 网卡未启用' :
    state.ExitNodeStatus ? '全局出口与智能分流冲突' :
    !peersOf(state).some(p=>isCpc(p) && p.Online && cfg.proxies.some(x=>x.name==='CPC' && x.server===address(p))) ? 'CPC 离线' : '';
  const global = Boolean(state?.ExitNodeStatus);
  const conflict = !!(global && local?.running);
  const paused = !!(local && !local.running && !global && state?.BackendState==='Running');
  return {installed:true,active:!issue,global,conflict,paused,running:local?.running,
    adapterUp:local?.up, cpcAddress:validSplit(cfg,state) ? cfg.proxies.find(x=>x.name==='CPC').server : null,
    issue:paused || (global && !conflict) ? '' : issue,
    task:!local?.running && !local?.task ? '分流未运行 · 自启状态需管理员核验' : task,peers,rules,custom};
}

let cache, at=0, pending;
export async function splitStatus(force=false,fresh=false) {
  if (!fresh && !force && cache && Date.now()-at < 5000) return cache;
  if (pending) { if (!fresh && !force) return pending; await pending; }
  pending = inspect(force).then(x=>{cache=x; at=Date.now(); return x;}).finally(()=>{pending=null;});
  return pending;
}

async function ip(url, proxy) {
  const s = await invoke(curl,['-q','-4','-fsS','--max-time','9','--max-filesize','4096','--noproxy',proxy?'':'*',...(proxy?['-x',proxy]:[]),url],10500).catch(()=>'');
  return s.split(/[^0-9a-fA-F:.]+/).find(v => isIP(v)) || '检测失败';
}

export async function exits() {
  const api = 'https://api.ipify.org';
  const [domestic, foreign, cpc] = await Promise.all([
    ip('https://myip.ipip.net'), ip(api), getState().then(state=>{
      const nodes = peersOf(state).filter(isCpc);
      const host = nodes.length===1 && address(nodes[0]);
      return host ? ip(api,'http://'+host+':17969') : '未识别 CPC';
    })
  ]);
  return {domestic,foreign,cpc};
}
