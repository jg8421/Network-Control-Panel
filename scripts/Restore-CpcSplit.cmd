@echo off
setlocal
set "SPLIT_SCRIPT=%~dp0Install-CpcSplit.ps1"
powershell.exe -NoProfile -Command "$process=Start-Process -FilePath powershell.exe -ArgumentList ('-NoProfile -File '+[char]34+$env:SPLIT_SCRIPT+[char]34+' -Restore') -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ErrorAction Stop; exit $process.ExitCode"
if errorlevel 1 (echo Failed. Check C:\Program Files\CpcSplit\install.log) else (echo Restore successful.)
pause
