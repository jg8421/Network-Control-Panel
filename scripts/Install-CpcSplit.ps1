#Requires -RunAsAdministrator
param([switch]$Restore)
$ErrorActionPreference='Stop'
$homeDir = "$env:ProgramFiles\CpcSplit"
$ts = "$env:ProgramFiles\Tailscale\tailscale.exe"
$state = & $ts status --json | ConvertFrom-Json
$peer = @($state.Peer.psobject.Properties.Value | Where-Object HostName -like 'CPC-*')
if ($peer.Count -ne 1) { throw 'Need one CPC peer' }
$address = $peer[0].TailscaleIPs[0]
if ($address -notmatch '^100\.\d+\.\d+\.\d+$') { throw 'Unexpected relay address' }
$core = "$homeDir\mihomo.exe"
$task = 'CpcSplit-Mihomo'
function Restore-Exit {
    & $ts set "--exit-node=$address" --exit-node-allow-lan-access=true
    if ($LASTEXITCODE) { throw 'Restore exit node failed' }
    if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $task -Confirm:$false
    }
    Get-Process mihomo -ErrorAction SilentlyContinue | Where-Object Path -eq $core | Stop-Process
    Clear-DnsClientCache
}
if ($Restore) { Restore-Exit; return }
if (!$peer[0].ExitNode -or !$peer[0].Online) { throw 'Start with CPC selected and online' }
if (Get-Process mihomo -ErrorAction SilentlyContinue) { throw 'Stop existing Mihomo first' }
$null = New-Item -Type Directory -Force -Path $homeDir
Start-Transcript "$homeDir\install.log" -Force
try {
    $expected = curl.exe -4 -fsS --max-time 12 -x "http://$($address):17969" https://api.ipify.org
    if ($LASTEXITCODE -or $expected -notmatch '^\d+\.\d+\.\d+\.\d+$') { throw 'Relay unreachable' }
    $cache = "$env:LOCALAPPDATA\CpcSplit"
    function Fetch($name,$url,$hash) {
        $target = "$homeDir\$name"
        if (Test-Path "$PSScriptRoot\$name") { Copy-Item "$PSScriptRoot\$name" $target -Force }
        elseif (Test-Path "$cache\$name") { Copy-Item "$cache\$name" $target -Force }
        elseif (!(Test-Path $target)) { curl.exe -fsSL --max-time 300 $url -o $target }
        if ((Get-FileHash $target).Hash -ne $hash) { throw "Hash mismatch: $name" }
    }
    Fetch 'joined.zip' 'https://github.com/MetaCubeX/mihomo/releases/download/v1.19.35/mihomo-windows-amd64-compatible-v1.19.35.zip' 'EF7DD4DFD66A3C0F89325B6A69A946CA0962F5419C2E35DF70D64647CDE5DC6A'
    Fetch 'cn.txt' 'https://raw.githubusercontent.com/17mon/china_ip_list/master/china_ip_list.txt' '1E855B2493221BECFFE6261C97EFCE005F2CEA65BF506E3C6CA1687D7E7551AD'
    Expand-Archive "$homeDir\joined.zip" $homeDir -Force
    Copy-Item "$homeDir\mihomo-windows-amd64-compatible.exe" $core -Force
    $driver = "$env:ProgramFiles\Tailscale\wintun.dll"
    if ((Get-AuthenticodeSignature $driver).Status -ne 'Valid') { throw 'Check Wintun signature' }
    Copy-Item $driver "$homeDir\wintun.dll" -Force
    $rules = @('PROCESS-NAME,tailscaled.exe,DIRECT','PROCESS-NAME,tailscale-ipn.exe,DIRECT','DOMAIN-SUFFIX,tailscale.com,DIRECT','DOMAIN-SUFFIX,ts.net,DIRECT')
    foreach ($domain in 'openai.com chatgpt.com oaistatic.com oaiusercontent.com anthropic.com claude.ai claude.com google.com googleapis.com gstatic.com googleusercontent.com youtube.com youtu.be googlevideo.com ytimg.com github.com githubusercontent.com githubassets.com x.com twitter.com twimg.com'.Split(' ')) {
        $rules += "DOMAIN-SUFFIX,$domain,CPC"
    }
    foreach ($name in 'Thunder WeChat Weixin wemeetapp wps et wpp BaiduNetdisk AlphaEngine Qianwen WorkBuddy DingTalk Feishu QQ Doubao'.Split(' ')) {
        $rules += "PROCESS-NAME,$name.exe,DIRECT"
    }
    foreach ($domain in 'myip.ipip.net cn xunlei.com sandai.net qq.com wechat.com weixin.com qpic.cn qlogo.cn tencent.com wps.com wpscdn.com baidu.com bdstatic.com baidupcs.com qianwen.com tongyi.com aliyun.com quark.cn dingtalk.com feishucdn.com deepseek.com doubao.com taobao.com tmall.com alicdn.com jd.com 360buyimg.com douyin.com douyinvod.com bilibili.com bilivideo.com hdslb.com'.Split(' ')) {
        $rules += "DOMAIN-SUFFIX,$domain,DIRECT"
    }
    $rules += 'RULE-SET,china,DIRECT','MATCH,CPC'
    $config = @{
        mode='rule'; ipv6=$true; 'find-process-mode'='always'; 'log-level'='info'
        proxies=@(@{name='CPC';type='http';server=$address;port=17969;'interface-name'='Tailscale'})
        tun=@{enable=$true;stack='mixed';'auto-route'=$true;'auto-detect-interface'=$true;'dns-hijack'=@('any:53','tcp://any:53');'route-exclude-address'=@('100.64.0.0/10','10.0.0.0/8','172.16.0.0/12','192.168.0.0/16','fd7a:115c:a1e0::/48','fe80::/10')}
        dns=@{enable=$true;ipv6=$false;'enhanced-mode'='fake-ip';'fake-ip-filter'=@('+.ts.net','+.local');nameserver=@('https://223.5.5.5/dns-query','https://1.12.12.12/dns-query')}
        sniffer=@{enable=$true;sniff=@{TLS=@{ports=@(443)};HTTP=@{ports=@(80,8080)}}}
        'rule-providers'=@{china=@{type='file';behavior='ipcidr';format='text';path='./cn.txt'}}
        rules=$rules
    }
    $path = "$homeDir\config.yaml"
    [IO.File]::WriteAllText($path,($config | ConvertTo-Json -Depth 9))
    & $core -t -d $homeDir
    if ($LASTEXITCODE) { throw 'Config rejected' }
    try {
        & $ts set '--exit-node='
        if ($LASTEXITCODE) { throw 'Exit switch failed' }
        $proc = Start-Process $core -WorkingDirectory $homeDir -ArgumentList ('-d "' + $homeDir + '"') -PassThru -WindowStyle Hidden -RedirectStandardOutput "$homeDir\test.log"
        foreach ($attempt in 1..30) {
            if ($proc.HasExited) { throw 'Core exited' }
            if (Get-NetAdapter -Name Meta -ErrorAction SilentlyContinue | Where-Object Status -eq Up) { break }
            Start-Sleep -Milliseconds 250
        }
        Clear-DnsClientCache
        function Probe($url) {
            $body = curl.exe --noproxy '*' -4 -fsS --max-time 10 --retry 1 $url
            if ($LASTEXITCODE) { throw "Failed: $url" }
            return ($body -join '')
        }
        $foreign = Probe 'https://api.ipify.org'
        if ($foreign -ne $expected) { throw 'Foreign exit mismatch' }
        curl.exe --noproxy '*' -fsS --max-time 10 https://myip.ipip.net -o "$homeDir\check.txt"
        if ($LASTEXITCODE) { throw 'Domestic check failed' }
        $answer = [IO.File]::ReadAllText("$homeDir\check.txt")
        $domestic = [regex]::Match($answer,'\d+\.\d+\.\d+\.\d+|(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}').Value
        if ($domestic.Contains(':') -and !(Get-NetIPAddress -IPAddress $domestic -ErrorAction SilentlyContinue)) { throw 'Not local IPv6' }
        if (!$domestic -or $domestic -eq $expected) { throw 'Domestic exit mismatch' }
        $null = Probe 'https://www.baidu.com'
        $null = Probe 'https://api.github.com/zen'
        $logs = Get-Content "$homeDir\test.log" -Raw
        if ($logs -notmatch 'myip.ipip.net:443.*using DIRECT' -or $logs -notmatch 'api.ipify.org:443.*using CPC') { throw 'No route evidence' }
        $config['log-level'] = 'warning'
        [IO.File]::WriteAllText($path,($config | ConvertTo-Json -Depth 9))
        $action = New-ScheduledTaskAction -Execute $core -Argument ('-d "' + $homeDir + '"') -WorkingDirectory $homeDir
        $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
        $boot = New-ScheduledTaskTrigger -AtStartup
        $boot.Delay = 'PT45S'
        $retry = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
        $null = Register-ScheduledTask -TaskName $task -Action $action -Trigger @($boot,$retry) -Settings $settings -User SYSTEM -RunLevel Highest
        $proc.Kill()
        $proc.WaitForExit()
        Start-ScheduledTask -TaskName $task
        foreach ($attempt in 1..35) {
            if (Get-NetAdapter -Name Meta -ErrorAction SilentlyContinue | Where-Object Status -eq Up) { break }
            Start-Sleep -Milliseconds 250
        }
        Clear-DnsClientCache
        if ((Get-ScheduledTask $task).State -ne 'Running' -or (Probe 'https://api.ipify.org') -ne $expected) { throw 'Background check failed' }
        curl.exe --noproxy '*' -fsS --max-time 10 https://myip.ipip.net -o "$homeDir\check.txt"
        if ($LASTEXITCODE -or ![IO.File]::ReadAllText("$homeDir\check.txt").Contains($domestic)) { throw 'Recheck domestic route' }
        Write-Output "PASS: domestic=$domestic overseas=$foreign"
    } catch { Write-Host $_.Exception.Message; Restore-Exit; throw }
} finally { Stop-Transcript }
