param([Parameter(Mandatory)][string]$Core)
$ErrorActionPreference = 'Stop'
$Core = (Resolve-Path $Core).Path
$peer = (tailscale status --json | ConvertFrom-Json).Peer.psobject.Properties.Value | Where-Object ExitNode
if (!$peer.Online -or $peer.HostName -notlike 'CPC-*') { throw 'Select the CPC exit first' }
$physical = @(Get-NetAdapter -Physical | Where-Object Status -eq Up | Where-Object { Get-NetRoute -InterfaceIndex $_.ifIndex -DestinationPrefix '0.0.0.0/0' -ErrorAction SilentlyContinue })
if ($physical.Count -ne 1) { throw 'Need one active physical gateway' }
$work = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid()))
$rules = @('DOMAIN,myip.ipip.net,LOCAL-CN')
foreach ($domain in 'openai.com chatgpt.com oaistatic.com oaiusercontent.com anthropic.com claude.ai claude.com google.com googleapis.com gstatic.com googleusercontent.com youtube.com youtu.be googlevideo.com ytimg.com github.com githubusercontent.com githubassets.com x.com twitter.com twimg.com'.Split(' ')) {
    $rules += "DOMAIN-SUFFIX,$domain,CPC"
}
foreach ($domain in 'cn xunlei.com sandai.net qq.com wechat.com weixin.com qpic.cn qlogo.cn tencent.com wps.com wpscdn.com baidu.com bdstatic.com baidupcs.com qianwen.com tongyi.com aliyun.com dingtalk.com feishu.cn feishucdn.com deepseek.com doubao.com taobao.com tmall.com alicdn.com jd.com 360buyimg.com douyin.com douyinvod.com bilibili.com bilivideo.com hdslb.com'.Split(' ')) {
    $rules += "DOMAIN-SUFFIX,$domain,LOCAL-CN"
}
$rules += 'MATCH,CPC'
$config = @{
    'mixed-port'=17968
    'allow-lan'=$false
    'bind-address'='127.0.0.1'
    mode='rule'
    proxies=@(
        @{name='LOCAL-CN'; type='direct'; 'interface-name'=$physical[0].Name}
        @{name='CPC'; type='direct'; 'interface-name'='Tailscale'}
    )
    rules=$rules
}
$path = Join-Path $work.FullName 'config.yaml'
[IO.File]::WriteAllText($path, ($config | ConvertTo-Json -Depth 6))
& $Core -d $work.FullName -t
if ($LASTEXITCODE) { throw 'Config rejected' }
$proc = Start-Process $Core -ArgumentList ('-d "' + $work.FullName + '"') -WindowStyle Hidden -PassThru -RedirectStandardOutput "$work\probe.log"
try {
    foreach ($attempt in 1..20) {
        if ($proc.HasExited) { throw 'Core exited' }
        if (Get-NetTCPConnection -LocalPort 17968 -State Listen -OwningProcess $proc.Id -ErrorAction SilentlyContinue) { break }
        Start-Sleep -Milliseconds 200
    }
    if (!(Get-NetTCPConnection -LocalPort 17968 -State Listen -OwningProcess $proc.Id -ErrorAction SilentlyContinue)) { throw 'No listener' }
    foreach ($url in 'https://api.ipify.org','https://myip.ipip.net','https://www.baidu.com','https://github.com') {
        curl.exe -fsS --max-time 8 --proxy http://127.0.0.1:17968 $url -o "$work\result" -w "%{http_code} $url\n"
        if (!$LASTEXITCODE -and $url -match 'ipify|ipip') { Get-Content "$work\result" -Encoding UTF8 }
    }
} finally {
    if (!$proc.HasExited) { $proc.Kill(); $proc.WaitForExit() }
    Get-Content "$work\probe.log" | Select-String 'using|error'
}
