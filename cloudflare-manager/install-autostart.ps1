$ErrorActionPreference = "Stop"
$taskName = "Cloudflare Tunnel Manager"
$managerDir = $PSScriptRoot
$launchScript = Join-Path $managerDir "start-manager.ps1"
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$shell = Join-Path $env:WINDIR "System32\WindowsPowerShell\v1.0\powershell.exe"
$action = New-ScheduledTaskAction -Execute $shell -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$launchScript`"" -WorkingDirectory $managerDir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description "Start the local Cloudflare Tunnel Manager minimized to the notification area at user logon." -Force | Out-Null
Write-Host "已设置当前用户登录后启动 Cloudflare Tunnel 管理器。"
