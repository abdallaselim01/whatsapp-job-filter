# install-autostart.ps1 - registers the watchdog as a scheduled task (starts at boot and every minute, silent, no window).
# Run once from an elevated PowerShell:  powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
# The task definition comes from autostart-task.template.xml with your user SID and this project folder filled in.
$root = Split-Path $PSScriptRoot -Parent
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$xml = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'autostart-task.template.xml'), [Text.Encoding]::Unicode)
$xml = $xml.Replace('__USER_SID__', $sid).Replace('__PROJECT_ROOT__', $root)
Register-ScheduledTask -TaskName 'JobFilter Server (auto-start)' -Xml $xml -Force | Out-Null
Write-Host "Scheduled task registered for $root. It starts the watchdog at boot and every minute."