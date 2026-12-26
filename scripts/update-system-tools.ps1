# update-system-tools.ps1 - keeps Node.js (LTS), Git and the GitHub CLI on their newest release through winget.
#
# These three are system-wide installs (Program Files). This script runs with NORMAL rights: the winget upgrade itself is done by the
# task "JobFilter System Tools Install", registered once by an administrator with scripts\install-system-tools-task.ps1.
#
#   * nothing pending            -> one log line, nothing else;
#   * Node pending               -> the server is stopped through the watchdog (maintenance hold, as stop-server.ps1 -Hold), Node is
#                                   upgraded, the server is started again and must answer /health and report the WhatsApp connection
#                                   ready, then the whole test suite runs on the new Node. A failure sends one Telegram message
#                                   (winget cannot step back to an older Node, so there is no automatic rollback for this one);
#   * Git / GitHub CLI pending   -> upgraded, then checked with --version.
# The log is logs\system-tools-update.log. Parameter -Check: report only, never change anything.
param([switch]$Check)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$logs = Join-Path $root 'logs'
$logFile = Join-Path $logs 'system-tools-update.log'
$stateFile = Join-Path $logs 'system-tools-state.json'
$app = Join-Path $root 'whatsapp-job-filter'
$tools = [ordered]@{ 'OpenJS.NodeJS.LTS' = 'node'; 'Git.Git' = 'git'; 'GitHub.cli' = 'gh' }
New-Item -ItemType Directory -Path $logs -Force | Out-Null
function Log($msg) { $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg; Write-Host $line; Add-Content -Path $logFile -Value $line -Encoding utf8 }
function Alert($text) {
  try {
    $env = @{}; foreach ($l in Get-Content (Join-Path $app '.env')) { if ($l -match '^\s*([A-Z_]+)\s*=\s*(.*)$') { $env[$Matches[1]] = $Matches[2].Trim().Trim('"', "'") } }
    if ($env.TELEGRAM_BOT_TOKEN -and $env.TELEGRAM_CHAT_ID) {
      Invoke-RestMethod -Method Post -Uri "https://api.telegram.org/bot$($env.TELEGRAM_BOT_TOKEN)/sendMessage" -ContentType 'application/json' -TimeoutSec 20 `
        -Body (@{ chat_id = $env.TELEGRAM_CHAT_ID; text = $text } | ConvertTo-Json) | Out-Null }
  } catch { Log "alert not sent: $($_.Exception.Message)" }
}
function Server-Healthy {
  try { return ((Invoke-WebRequest -Uri 'http://localhost:8787/health' -UseBasicParsing -TimeoutSec 4).Content.Trim() -eq 'ok') } catch { return $false }
}
function Ready-Count { $p = Join-Path $logs 'server.out.log'; if (Test-Path $p) { @(Select-String -Path $p -Pattern 'Connection ready').Count } else { 0 } }

# once a week unless asked to only check
$state = if (Test-Path $stateFile) { Get-Content $stateFile -Raw | ConvertFrom-Json } else { [pscustomobject]@{} }
if (-not $Check -and $state.lastSuccess -and ((Get-Date) - [datetime]$state.lastSuccess).TotalDays -lt 6) { Log "nothing to do: last successful check $($state.lastSuccess)"; exit 0 }

$listing = (winget upgrade --disable-interactivity 2>&1 | Out-String)
$pending = @($tools.Keys | Where-Object { $listing -match [regex]::Escape($_) })
if (-not $pending) {
  Log 'Node.js LTS, Git and GitHub CLI are on their newest release'
  if (-not $Check) { @{ lastSuccess = (Get-Date).ToString('s'); lastResult = 'up to date' } | ConvertTo-Json | Set-Content $stateFile -Encoding utf8 }
  exit 0
}
Log "pending: $($pending -join ', ')"
if ($Check) { exit 0 }
# This script has no administrator rights. The upgrade itself is the fixed command inside the task $installTask (see
# install-system-tools-task.ps1): nothing in this folder ever runs elevated.
$installTask = 'JobFilter System Tools Install'
if (-not (Get-ScheduledTask -TaskName $installTask -ErrorAction SilentlyContinue)) {
  Log "not installed: run scripts\install-system-tools-task.ps1 once as administrator. Nothing changed."
  Alert "System tools are pending ($($pending -join ', ')). Run scripts\install-system-tools-task.ps1 once as administrator."
  exit 1
}

$failed = @()
$isNode = $pending -contains 'OpenJS.NodeJS.LTS'
if ($isNode) {
  & (Join-Path $PSScriptRoot 'stop-server.ps1') -Hold | Out-Null
  if ($LASTEXITCODE -ne 0) {
    Log 'the server could not be stopped (busy?): nothing upgraded, the next run tries again'
    foreach ($f in 'maintenance.flag', 'stop.request') { Remove-Item -LiteralPath (Join-Path $logs $f) -ErrorAction SilentlyContinue }   # the watchdog's own control files, not data
    exit 1
  }
}
Log "upgrading $($pending -join ', ')"
Start-ScheduledTask -TaskName $installTask
$deadline = (Get-Date).AddMinutes(30)
do { Start-Sleep -Seconds 10 } while ((Get-ScheduledTask -TaskName $installTask).State -eq 'Running' -and (Get-Date) -lt $deadline)
$code = (Get-ScheduledTaskInfo -TaskName $installTask).LastTaskResult
$listing = (winget upgrade --disable-interactivity 2>&1 | Out-String)
$left = @($pending | Where-Object { $listing -match [regex]::Escape($_) })
if ($code -ne 0 -or $left) { $failed += "install task result $code, still pending: $($left -join ', ')"; Log "upgrade FAILED: $($failed[-1])" }

if ($isNode) {
  $before = Ready-Count
  Remove-Item -LiteralPath (Join-Path $logs 'maintenance.flag') -ErrorAction SilentlyContinue
  Start-ScheduledTask -TaskName 'JobFilter Server (auto-start)'
  $up = $false
  for ($i = 0; $i -lt 30 -and -not $up; $i++) { Start-Sleep -Seconds 10; $up = (Server-Healthy) -and ((Ready-Count) -gt $before) }
  if (-not $up) { $failed += 'Node: the server did not come back healthy and connected'; Log 'the server did not come back healthy and connected within 5 minutes' }
  else {
    & node (Join-Path $PSScriptRoot 'run-tests.js') 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { $failed += 'Node: the test suite fails on the new version'; Log 'the test suite FAILS on the new Node' } else { Log 'server back and the test suite passes on the new Node' }
  }
}
if ($failed) {
  Log "FAILED: $($failed -join '; ')"
  Alert "System tools update needs attention: $($failed -join '; '). See logs\system-tools-update.log"
  exit 1
}
@{ lastSuccess = (Get-Date).ToString('s'); lastResult = "updated $($pending -join ', ')" } | ConvertTo-Json | Set-Content $stateFile -Encoding utf8
Log "updated and verified: $($pending -join ', ')"
