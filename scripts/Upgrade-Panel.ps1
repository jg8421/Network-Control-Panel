# Run from the extracted, trusted release root. No route or adapter changes.
[CmdletBinding()]
param([ValidateRange(1024,65535)][int]$Port = 18791)
$ErrorActionPreference = 'Stop'
$source = Split-Path -Parent $PSScriptRoot
$state = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'JerryNetworkPanel'
$app = Join-Path $state 'app'
$backup = Join-Path $state ('backups\panel-' + (Get-Date -Format yyyyMMdd-HHmmss) + '-' + $PID)
$files = @('public\app.js','public\index.html','public\styles.css','server.mjs','package.json','package-lock.json','lib\windows.mjs','lib\split-actions.mjs','lib\split-status.mjs','lib\recovery.mjs','scripts\Install-CpcSplit.ps1','scripts\Upgrade-Panel.ps1','README.md')
$node = Join-Path $app 'runtime\node.exe'
if (!(Test-Path -LiteralPath $node -PathType Leaf)) { $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source }
function Read-PanelEndpoint([string]$endpoint) {
    if ($endpoint -eq 'health') {
        $socket = [Net.Sockets.TcpClient]::new()
        try {
            $pending = $socket.BeginConnect('127.0.0.1',$Port,$null,$null)
            if (!$pending.AsyncWaitHandle.WaitOne(300)) {
                if (!(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object LocalPort -eq $Port)) { return $null }
                throw 'Panel port is busy'
            }
            $socket.EndConnect($pending)
        } catch [Net.Sockets.SocketException] {
            if ($_.Exception.SocketErrorCode -eq 'ConnectionRefused') { return $null }
            throw
        } finally { $socket.Dispose() }
    }
    $req = [Net.HttpWebRequest]::Create("http://127.0.0.1:$Port/api/$endpoint")
    $req.Proxy = $null
    $req.KeepAlive = $false
    $req.Timeout = if ($endpoint -eq 'health') { 1500 } else { 30000 }
    $req.ReadWriteTimeout = $req.Timeout
    try { $response = $req.GetResponse() }
    catch [Net.WebException] {
        if ($endpoint -eq 'health' -and $_.Exception.Status -eq [Net.WebExceptionStatus]::ConnectFailure) { return $null }
        throw
    }
    try {
        $reader = New-Object IO.StreamReader($response.GetResponseStream(),[Text.Encoding]::UTF8)
        try { return ($reader.ReadToEnd() | ConvertFrom-Json) } finally { $reader.Dispose() }
    } finally { $response.Dispose() }
}
function Confirm-Panel([string]$version) {
    $h = Read-PanelEndpoint 'health'
    if (!$h.ok -or $h.app -ne 'jerry-network-panel' -or $h.version -ne $version) { throw "Unexpected health response for $version" }
    $s = Read-PanelEndpoint 'status'
    if ($s.version -ne $version -or !$s.routeMode.mode) { throw "Invalid status for $version" }
    Write-Output "Ready: $version at 127.0.0.1:$Port ($($s.routeMode.mode))"
}
function Start-UpgradedPanel([string]$version) {
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = $node
    $info.WorkingDirectory = $app
    $info.Arguments = '"' + (Join-Path $app 'server.mjs') + '" --port ' + $Port
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.EnvironmentVariables['PANEL_STATE_DIR'] = $state
    $info.EnvironmentVariables['PANEL_PORT'] = [string]$Port
    $script:child = [Diagnostics.Process]::Start($info)
    foreach ($n in 1..80) {
        Start-Sleep -Milliseconds 250
        if ($script:child.HasExited) { throw "Panel $version exited on startup" }
        if (Read-PanelEndpoint 'health') { Confirm-Panel $version; return }
    }
    throw 'Panel startup timeout'
}
function Copy-PanelFile([string]$from,[string]$to) {
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($to))
    [IO.File]::Copy($from,$to,$true)
    if ((Get-FileHash -LiteralPath $from).Hash -ne (Get-FileHash -LiteralPath $to).Hash) { throw "Verification failed: $to" }
}
$lock = New-Object Threading.Mutex($false,("Local\JerryNetworkPanel-Launcher-" + $Port))
$held = $false
try {
    $held = $lock.WaitOne(5000)
    if (!$held) { throw 'Another launcher is active.' }
    if ($source -eq $app) { throw 'Use a separate source folder.' }
    $old = (Get-Content -LiteralPath "$app\package.json" -Raw | ConvertFrom-Json).version
    $next = (Get-Content -LiteralPath "$source\package.json" -Raw | ConvertFrom-Json).version
    if ($next -ne '1.6.2' -or $old -notin @('1.5.1','1.6.0','1.6.1','1.6.2')) { throw "Unsupported package: $old to $next" }
    $running = Read-PanelEndpoint 'health'
    if ($running) { Confirm-Panel $old }
    if ($old -eq $next -and $running -and !($files | Where-Object { !(Test-Path -LiteralPath "$app\$_") -or (Get-FileHash -LiteralPath "$app\$_").Hash -ne (Get-FileHash -LiteralPath "$source\$_").Hash })) { return }
    $before = @{}
    foreach ($file in $files) {
        if (!(Test-Path -LiteralPath "$source\$file" -PathType Leaf)) { throw "Missing source $file" }
        if (Test-Path -LiteralPath "$app\$file" -PathType Leaf) {
            Copy-PanelFile "$app\$file" "$backup\$file"
            $before[$file] = (Get-FileHash -LiteralPath "$backup\$file").Hash
        }
    }
    Write-Output "Backup: $backup"
    if ($running) {
        & "$app\scripts\Stop-Panel.ps1" -Port $Port -Quiet
        foreach ($n in 1..40) {
            Start-Sleep -Milliseconds 250
            if (!(Read-PanelEndpoint 'health')) { break }
        }
        if (Read-PanelEndpoint 'health') { throw 'Panel still running. Files unchanged.' }
    }
    $script:child = $null
    $changed = @()
    $retired = @()
    try {
        foreach ($file in $files) {
            $current = if (Test-Path -LiteralPath "$app\$file") { (Get-FileHash -LiteralPath "$app\$file").Hash } else { $null }
            if ($current -ne $before[$file]) { throw "Concurrent change: $file" }
            $changed += $file
            Copy-PanelFile "$source\$file" "$app\$file"
        }
        foreach ($name in 'auto-route','controller','direct-guard','network-route','regions','route-switch','saturn-profile') {
            $file = "lib\$name.mjs"
            if (Test-Path -LiteralPath "$app\$file" -PathType Leaf) {
                [IO.File]::Move("$app\$file","$backup\$file")
                $retired += $file
            }
        }
        Start-UpgradedPanel $next
    } catch {
        $reason = $_.Exception.Message
        if ($script:child -and !$script:child.HasExited) { $script:child.Kill(); $script:child.WaitForExit() }
        foreach ($file in $retired) { [IO.File]::Move("$backup\$file","$app\$file") }
        foreach ($file in $changed) {
            if ($before.ContainsKey($file)) { Copy-PanelFile "$backup\$file" "$app\$file" }
            elseif (Test-Path -LiteralPath "$app\$file" -PathType Leaf) { Move-Item -LiteralPath "$app\$file" -Destination "$backup\failed-$([IO.Path]::GetFileName($file))" }
        }
        if ($running) { Start-UpgradedPanel $old }
        throw "Panel files rolled back: $reason"
    }
} finally {
    if ($held) { $lock.ReleaseMutex() }
    $lock.Dispose()
}
