# install-autostart.ps1 - registers the scheduled tasks of this project: the watchdog (starts the server at boot and every minute, silent, no
# window) and the daily dependency update check (scripts\update-deps.js: newest stable releases, kept only when the tests pass).
# Run once from an elevated PowerShell:  powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
# -OnlyDepsUpdate registers just the dependency update task. The watchdog definition comes from autostart-task.template.xml with your user SID and this project folder filled in.
param([switch]$OnlyDepsUpdate)
$root = Split-Path $PSScriptRoot -Parent
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
if (-not $OnlyDepsUpdate) {
  $xml = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'autostart-task.template.xml'), [Text.Encoding]::Unicode)
  $xml = $xml.Replace('__USER_SID__', $sid).Replace('__PROJECT_ROOT__', $root)
  Register-ScheduledTask -TaskName 'JobFilter Server (auto-start)' -Xml $xml -Force | Out-Null
  Write-Host "Scheduled task registered for $root. It starts the watchdog at boot and every minute."
}
$node = (Get-Command node -ErrorAction Stop).Source
# conhost --headless: node runs with no console window at all
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless `"$node`" scripts\update-deps.js" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Daily -At '11:00'
$trigger.StartBoundary = (Get-Date '11:00').ToString('s')   # a local wall-clock time, no UTC offset (it would drift with daylight saving)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 60)
# Interactive (runs while you are logged on, needs no admin rights): the update stops and restarts the server, which only matters then
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName 'JobFilter Deps Update' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force -ErrorAction Stop | Out-Null
Write-Host 'Scheduled task registered: JobFilter Deps Update (daily check; an update happens about once a week).'
