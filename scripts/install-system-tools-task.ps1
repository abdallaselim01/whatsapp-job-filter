# install-system-tools-task.ps1 - registers the two tasks that keep Node.js (LTS), Git and the GitHub CLI current. Run once from an
# elevated PowerShell (right-click PowerShell -> Run as administrator):
#     powershell -ExecutionPolicy Bypass -File scripts\install-system-tools-task.ps1
#
#   * "JobFilter System Tools Update"  (weekly, NORMAL rights): runs scripts\update-system-tools.ps1 (check, stop the server, verify, test).
#   * "JobFilter System Tools Install" (on demand, administrator): runs winget only. Its whole command is stored inside the task, which
#     only an administrator can change. It reads no file from this folder, so editing the project cannot gain administrator rights.
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { Write-Host 'Not elevated: open PowerShell as administrator and run this script again.'; exit 1 }

$elevated = @'
$env:PSModulePath = "$PSHOME\Modules"
$winget = Join-Path (Get-AppxPackage Microsoft.DesktopAppInstaller | Sort-Object Version | Select-Object -Last 1).InstallLocation 'winget.exe'
$failed = 0
foreach ($id in 'OpenJS.NodeJS.LTS', 'Git.Git', 'GitHub.cli') {
  & $winget upgrade --id $id -e --silent --disable-interactivity --accept-package-agreements --accept-source-agreements
  if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne -1978335189) { $failed++ }   # -1978335189: nothing to upgrade
}
exit $failed
'@
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($elevated))
$powershell = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$conhost = "$env:SystemRoot\System32\conhost.exe"
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1)

$action = New-ScheduledTaskAction -Execute $conhost -Argument "--headless $powershell -NoProfile -EncodedCommand $encoded"
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Highest
Register-ScheduledTask -TaskName 'JobFilter System Tools Install' -Action $action -Settings $settings -Principal $principal -Force | Out-Null

$script = Join-Path $PSScriptRoot 'update-system-tools.ps1'
$action = New-ScheduledTaskAction -Execute $conhost -Argument "--headless $powershell -NoProfile -ExecutionPolicy Bypass -File `"$script`"" -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday -At '12:00'
$trigger.StartBoundary = (Get-Date '12:00').ToString('s')   # local wall-clock time, no UTC offset
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName 'JobFilter System Tools Update' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Write-Host 'Registered: JobFilter System Tools Update (weekly, normal rights) and JobFilter System Tools Install (on demand, administrator).'
