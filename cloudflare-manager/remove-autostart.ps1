$ErrorActionPreference = "Stop"
Unregister-ScheduledTask -TaskName "Cloudflare Tunnel Manager" -Confirm:$false -ErrorAction SilentlyContinue
Write-Host "已移除 Cloudflare Tunnel 管理器的登录启动任务。"
