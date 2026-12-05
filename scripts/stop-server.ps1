# Stop the silent job-filter server (only this project's processes).
# The server runs under the scheduled task's identity, so a normal shell is usually denied. The stop always goes through the watchdog request file
# so it first waits for a quiet moment (no message mid-evaluation: restart.idleWaitMaxMs in settings.json) and only then stops the server.
# -Hold : watchdog will NOT restart it for 15 minutes (maintenance.flag). Without -Hold the watchdog restarts it.
param([switch]$Hold)
$root = Split-Path $PSScriptRoot -Parent
$logs = Join-Path $root 'logs'
New-Item -ItemType Directory -Force $logs | Out-Null
$envLine = Get-Content (Join-Path $root 'whatsapp-job-filter\.env') -Encoding UTF8 -ErrorAction SilentlyContinue | Where-Object { $_ -match '^\s*HEALTH_PORT\s*=' } | Select-Object -First 1
$port = 8787; if ($envLine) { $v = (($envLine -split '=', 2)[1]).Trim().Trim('"').Trim("'"); if ($v) { $port = [int]$v } }
$req = Join-Path $logs $(if ($Hold) { 'stop.request' } else { 'restart.request' })
if ($Hold) { Set-Content (Join-Path $logs 'maintenance.flag') (Get-Date -Format 's') }
Set-Content $req (Get-Date -Format 's')
try { Start-ScheduledTask 'JobFilter Server (auto-start)' } catch { Write-Host 'Could not start the watchdog task now: it will pick the request up within a minute.' }
# wait until the request is consumed and (for -Hold) the server is really down; max 5 min (idle wait + stop)
$deadline = (Get-Date).AddMinutes(5)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 2
  if (Test-Path $req) { continue }
  if (-not $Hold) { break }
  if (-not (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)) { break }
}
if (Test-Path $req) { Write-Host 'Request not consumed yet (watchdog busy?). Check logs\watchdog.log.'; exit 1 }
Write-Host ('Server stopped.' + $(if ($Hold) { ' (hold: watchdog paused 15 min; delete logs\maintenance.flag to resume now)' } else { ' (watchdog brings it back within a minute)' }))