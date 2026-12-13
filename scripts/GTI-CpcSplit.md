# Windows智能分流：GTI一键部署
2026-12-13。Redmi已实测，GTI需在本机验收。此前的Test-CpcSplit.ps1仅用于旧架构预检，不再用于安装。

1. 在GTI确认Tailscale在线、已选择CPC出口，CPC代理已允许本机，关闭其他TUN和系统代理。保存工作，切换期间网络可能短暂中断。
2. 优先打开OneDrive的Jerry AI Agent/归档与工具/network-control-panel-20261115/GTI-CpcSplit，等文件同步完成。双击Install-CpcSplit.cmd并允许管理员授权。GitHub源码的scripts目录也可启动，缺少离线包时需要下载并通过固定SHA256校验。
3. 看到Install successful后检查C:\Program Files\CpcSplit\install.log末尾PASS。国内用https://myip.ipip.net 核对本地运营商，海外用https://api.ipify.org 对比CPC出口。用tailscale ping加对端设备名确认直连。重开已有长连接的应用。
4. 安装后Tailscale不再选全局出口，这是预期行为。不要在原面板重新开启全局出口或旧代理。CpcSplit-Mihomo任务负责开机启动。双击Restore-CpcSplit.cmd可移除启动任务、停止分流并恢复CPC全局出口。
5. 分流按进程、目标域名和国内IPv4地址表判断，浏览器按网站分流。CPC代理仅支持TCP，海外UDP不保证可用。未验证实际整机重启、全部应用和手机。安装失败时核实CPC出口已恢复；若未恢复，运行Restore-CpcSplit.cmd。
