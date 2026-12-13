import { powershell } from './windows.mjs';

let busy = false;
const messages = {
  enable: '已启动智能分流', resume: '已恢复智能分流', restore: '已切回 CPC 全局出口，智能分流任务已禁用',
  add: '已添加规则并验证分流', remove: '已移除规则并验证分流'
};
export function normalizeAction(request) {
  if (!request || Object.getPrototypeOf(request) !== Object.prototype ||
      typeof request.action !== 'string' || !Object.hasOwn(messages, request.action)) throw new Error('操作无效');
  const { action, kind, value, target } = request;
  if (!['add', 'remove'].includes(action)) {
    if (Object.keys(request).length !== 1) throw new Error('操作参数无效');
    return { action, rule: '' };
  }
  if (Object.keys(request).length !== 4 || !['DIRECT','CPC'].includes(target) ||
      typeof value !== 'string' || !value.length || value.length > 253 || /[^a-zA-Z0-9._-]/.test(value)) throw new Error('规则参数无效');
  const v = value.toLowerCase();
  if (kind === 'domain') {
    if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(v) ||
        /(^|\.)(ts\.net|tailscale\.com|ipify\.org|ipip\.net|local)$/.test(v)) throw new Error('请输入有效域名，不可改写设备互联和出口检测域名');
    return { action, rule: 'DOMAIN-SUFFIX,' + v + ',' + target };
  }
  if (kind !== 'process' || !/^[a-z0-9][a-z0-9_.-]{0,119}\.exe$/.test(v) ||
      /^(tailscale.*|mihomo.*|mstsc|msrdc|svchost|curl|node|powershell|pwsh)\.exe$/.test(v)) throw new Error('请输入普通应用的 .exe 文件名，不可改写网络组件规则');
  return { action, rule: 'PROCESS-NAME,' + v + ',' + target };
}

// Admin input consists exclusively of a validated action and rule, never a path.
export function adminScript(input) {
  const { action, rule } = normalizeAction(input);
  return String.raw`
$ErrorActionPreference='Stop'
$op='${action}'
$rule='${rule}'
$dir="$env:ProgramFiles\CpcSplit"
$path="$dir\config.yaml"
$core="$dir\mihomo.exe"
$ts="$env:ProgramFiles\Tailscale\tailscale.exe"
$task='CpcSplit-Mihomo'
$curl="$env:SystemRoot\System32\curl.exe"
function ReadTask { Get-ScheduledTask -TaskPath '\' -TaskName $task }
function CheckLocal {
  $port=(Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp').PortNumber
  if ($env:SESSIONNAME -like 'RDP-*' -or (Get-NetTCPConnection | Where-Object { $_.State -eq 'Established' -and ($_.LocalPort -in 3389,$port -or $_.RemotePort -eq 3389) })) { exit 10 }
}
function SetExit([string]$ip) {
  if ($ip) { & $ts set "--exit-node=$ip" --exit-node-allow-lan-access=true }
  else { & $ts set '--exit-node=' }
  if ($LASTEXITCODE) { throw 'exit' }
}
function StopSplit {
  if ((ReadTask).State -eq 'Running') { Stop-ScheduledTask -TaskPath '\' -TaskName $task }
  foreach ($n in 1..30) {
    if ((ReadTask).State -ne 'Running' -and !(Get-Process mihomo -ErrorAction SilentlyContinue | Where-Object Path -eq $core)) { return }
    Start-Sleep -Milliseconds 300
  }
  throw 'stop'
}
function StartSplit {
  Enable-ScheduledTask -TaskPath '\' -TaskName $task | Out-Null
  if ((ReadTask).State -ne 'Running') { Start-ScheduledTask -TaskPath '\' -TaskName $task }
  foreach ($n in 1..35) {
    if ((ReadTask).State -eq 'Running' -and (Get-NetAdapter -Name Meta -ErrorAction SilentlyContinue).Status -eq 'Up' -and (Get-Process mihomo -ErrorAction SilentlyContinue | Where-Object Path -eq $core)) { return }
    Start-Sleep -Milliseconds 300
  }
  throw 'start'
}
try { $lock=[IO.File]::Open("$dir\panel.lock",'OpenOrCreate','ReadWrite','None') } catch { exit 11 }
try {
  CheckLocal
  $t=ReadTask
  if (@($t.Actions).Count -ne 1 -or $t.Actions[0].Execute -ne $core -or $t.State -notin 'Disabled','Ready','Running') { exit 12 }
  $running=$t.State -eq 'Running'
  $disabled=$t.State -eq 'Disabled'
  $hash=(Get-FileHash $path).Hash
  $cfg=[IO.File]::ReadAllText($path)|ConvertFrom-Json
  $proxy=@($cfg.proxies|Where-Object name -eq 'CPC')
  $addr=$proxy[0].server
  if ($proxy.Count -ne 1 -or $addr -notmatch '^100\.\d+\.\d+\.\d+$' -or $proxy[0].port -ne 17969 -or $cfg.tun.'route-exclude-address' -notcontains '100.64.0.0/10') { exit 12 }
  $state=& $ts status --json | ConvertFrom-Json
  $peer=@($state.Peer.psobject.Properties.Value|Where-Object { $_.Online -and $_.HostName -like 'CPC-*' -and $_.TailscaleIPs -contains $addr })
  if ($peer.Count -ne 1 -or $state.BackendState -ne 'Running') { exit 13 }
  $hadExit=[bool]$state.ExitNodeStatus
  if ($hadExit -and (!$peer[0].ExitNode -or $op -eq 'enable' -or $rule)) { exit 14 }
  if ($rule -and !$running) { exit 14 }
  if ($op -ne 'restore') {
    $expected=& $curl -q -4 -fsS --max-time 12 -x "http://$($addr):17969" https://api.ipify.org
    if ($LASTEXITCODE -or $expected -notmatch '^\d+\.\d+\.\d+\.\d+$') { exit 13 }
  }
  $backup=$null
  if ($rule) {
    $guard='PROCESS-NAME,tailscaled.exe,DIRECT','PROCESS-NAME,tailscale-ipn.exe,DIRECT','DOMAIN-SUFFIX,tailscale.com,DIRECT','DOMAIN-SUFFIX,ts.net,DIRECT'
    $custom=@()
    if ($cfg.psobject.Properties['x-panel-rules']) { $custom=@($cfg.'x-panel-rules') }
    $offset=4+$custom.Count
    if ($cfg.rules.Count -le $offset -or ($cfg.rules[0..($offset-1)] -join '|') -ne (($guard+$custom) -join '|')) { exit 12 }
    $base=$cfg.rules[$offset..($cfg.rules.Count-1)]
    if ($op -eq 'add') {
      $key=$rule.Substring(0,$rule.LastIndexOf(',')+1)
      if ($custom.Count -ge 128 -or ($custom|Where-Object { $_ -like "$key*" })) { exit 15 }
      $custom=@($rule)+$custom
    } else {
      if ($custom -notcontains $rule) { exit 15 }
      $custom=@($custom|Where-Object { $_ -ne $rule })
    }
    $cfg.rules=$guard+$custom+$base
    $cfg | Add-Member -NotePropertyName 'x-panel-rules' -NotePropertyValue $custom -Force
    $tmp="$dir\panel-$([guid]::NewGuid()).yaml"
    [IO.File]::WriteAllText($tmp,($cfg|ConvertTo-Json -Depth 32))
    & $core -t -d $dir -f $tmp | Out-Null
    if ($LASTEXITCODE) { exit 12 }
  }
  CheckLocal
  if ((Get-FileHash $path).Hash -ne $hash -or (ReadTask).State -ne $t.State) { exit 11 }
  try {
    if ($op -eq 'restore') {
      if (!$hadExit) { SetExit $addr }
      StopSplit
      Disable-ScheduledTask -TaskPath '\' -TaskName $task | Out-Null
      if ((ReadTask).State -ne 'Disabled') { throw 'disable' }
    } else {
      if ($rule) {
        $dest="$path.panel-$([guid]::NewGuid()).bak"
        [IO.File]::Replace($tmp,$path,$dest)
        $backup=$dest
        StopSplit
      }
      if ($hadExit) { SetExit '' }
      StartSplit
    }
    Clear-DnsClientCache
    $current=& $ts status --json | ConvertFrom-Json
    if (!$current -or [bool]$current.ExitNodeStatus -ne ($op -eq 'restore') -or ($op -eq 'restore' -and $current.ExitNodeStatus.TailscaleIPs -notcontains $addr)) { throw 'unexpected route' }
    $ip=& $curl -q --noproxy '*' -4 -fsS --max-time 12 --retry 1 https://api.ipify.org
    if ($LASTEXITCODE -or !$ip -or ($op -ne 'restore' -and $ip -ne $expected)) { throw 'foreign' }
    if ($op -ne 'restore') {
      $cn=& $curl -q --noproxy '*' -4 -fsS --max-time 12 https://myip.ipip.net
      if ($LASTEXITCODE -or $cn -notmatch '(?:\d+\.){3}\d+|[0-9a-f]{1,4}:[0-9a-f:]+:[0-9a-f]{1,4}' -or $Matches[0] -eq $ip) { throw 'domestic' }
    }
  } catch {
    try {
      if ($backup) { [IO.File]::Replace($backup,$path,"$path.panel-$([guid]::NewGuid()).failed") }
      if ($hadExit) { SetExit $addr } else { SetExit '' }
      if (!$running -or $backup) { StopSplit }
      if ($running) { StartSplit }
      elseif ($disabled) { Disable-ScheduledTask -TaskPath '\' -TaskName $task | Out-Null }
      else { Enable-ScheduledTask -TaskPath '\' -TaskName $task | Out-Null }
      Clear-DnsClientCache
    } catch { exit 17 }
    exit 16
  }
} finally { $lock.Dispose() }
exit 0
`;
}

const errors = {
  10:'远程桌面正在使用，请结束远程会话后在本机操作',
  11:'配置或任务正被修改，请稍后刷新',
  12:'任务或配置校验未通过，请检查安装版本',
  13:'CPC 暂不可达，请检查 Tailscale 与云端代理',
  14:'当前线路不允许此操作，请先恢复智能分流',
  15:'规则已存在、数量超限或未找到可删除的自定义规则',
  16:'线路验证失败，已执行回滚，请刷新核对',
  17:'回滚未完成，请在本机检查分流任务和 Tailscale 出口'
};
export async function splitAction(input) {
  if (busy) throw new Error(errors[11]);
  const script=adminScript(input);
  busy=true;
  try {
    const result=await powershell(String.raw`
      $ErrorActionPreference='Stop'
      $port=(Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp').PortNumber
      if ($env:SESSIONNAME -like 'RDP-*' -or (Get-NetTCPConnection | Where-Object { $_.State -eq 'Established' -and ($_.LocalPort -in 3389,$port -or $_.RemotePort -eq 3389) })) { '10'; return }
      $encoded=[Console]::In.ReadToEnd() | ConvertFrom-Json
      $p=Start-Process "$PSHOME\powershell.exe" -WorkingDirectory "$env:SystemRoot\System32" -ArgumentList "-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand $encoded" -Verb RunAs -WindowStyle Hidden -Wait -PassThru
      [string]$p.ExitCode
    `, Buffer.from(script,'utf16le').toString('base64'), 180000);
    if (result !== '0') throw new Error(errors[result] || '未完成操作，请确认管理员授权和分流安装状态');
    return messages[input.action];
  } finally { busy=false; }
}

