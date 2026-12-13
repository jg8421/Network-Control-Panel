# [新版一键部署与回滚](scripts/GTI-CpcSplit.md)

以下内容仅保留为旧版预检记录，不要用于新版安装。
适用于Windows x64。保留面板的CPC出口，不开旧代理或第二个TUN。只启用一张物理网卡。先用tailscale status确认CPC为exit node。
1. 下载https://github.com/jg8421/Network-Control-Panel 的main分支ZIP并解压，在仓库根目录打开PowerShell。
2. 从https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.35 下载mihomo-windows-amd64-compatible-v1.19.35.zip。用Get-FileHash验证SHA256为ef7dd4dfd66a3c0f89325b6a69a946ca0962f5419c2e35df70d64647cde5dc6a，不一致就停止。将exe解压到仓库外，重命名为mihomo.exe。
3. 执行 .\scripts\Test-CpcSplit.ps1 -Core "D:\Tools\mihomo.exe"（改为实际路径）。仅测试请求使用本机17968端口，测试结束自动关闭测试进程，无需改系统代理。两个IP查询服务分别会看到对应的公网地址。
4. ipify应显示CPC公网IP，myip.ipip.net应显示本地运营商IP；百度和GitHub应分别命中LOCAL-CN和CPC。超时、两者同IP或仅日志命中均不算通过。用tailscale ping加另一台设备名检查direct。
5. 这只是域名样本预检，不处理整个浏览器或原生应用。双出口未通过前不要启用TUN。正式部署还需验证应用进程、国内地址库、DNS、IPv6、设备互联和重启回滚。
