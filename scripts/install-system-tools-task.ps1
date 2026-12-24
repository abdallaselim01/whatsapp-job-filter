# install-system-tools-task.ps1 - registers the weekly task "JobFilter System Tools Update" (scripts\update-system-tools.ps1: Node.js LTS, Git and
# the GitHub CLI through winget). Those are system-wide installs, so the task must run with administrator rights: run THIS script once from an
# elevated PowerShell (right-click PowerShell -> Run as administrator):
#     powershell -ExecutionPolicy Bypass -File scripts\install-system-tools-task.ps1
$root = Split-Path $PSScriptRoot -Parent
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { Write-Host 'Not elevated: open PowerShell as administrator and run this script again.'; exit 1 }
$script = Join-Path $PSScriptRoot 'update-system-tools.ps1'
# conhost --headless: no console window at all
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$script`"" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday -At '12:00'
$trigger.StartBoundary = (Get-Date '12:00').ToString('s')   # local wall-clock time, no UTC offset
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1)
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest
Register-ScheduledTask -TaskName 'JobFilter System Tools Update' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force -ErrorAction Stop | Out-Null
Write-Host 'Registered: JobFilter System Tools Update (weekly, Sunday 12:00, administrator rights).'