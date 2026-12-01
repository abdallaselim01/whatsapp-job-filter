# Re-link WhatsApp after a logout: stops the server, moves the old session aside (kept in backups\session), starts it again and opens the QR page.
# Run:  powershell -ExecutionPolicy Bypass -File scripts\relink-whatsapp.ps1    then scan the QR with the phone (Linked devices).
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$session = Join-Path $root 'whatsapp-job-filter\session_baileys'
$qr = Join-Path $root 'logs\wa-qr.html'
$global:LASTEXITCODE = 0
& (Join-Path $PSScriptRoot 'stop-server.ps1') -Hold
if ($LASTEXITCODE -ne 0) { throw 'The server did not stop; nothing was changed.' }
if (Test-Path $session) {
  $kept = Join-Path $root ('backups\session\replaced_' + (Get-Date -Format 'yyyyMMdd_HHmmss'))
  New-Item -ItemType Directory -Force (Split-Path $kept -Parent) | Out-Null
  Move-Item $session $kept
  Write-Host "Old session kept in $kept"
}
$since = Get-Date
Add-Type -AssemblyName Microsoft.VisualBasic
$flag = Join-Path $root 'logs\maintenance.flag'
if (Test-Path $flag) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($flag, 'OnlyErrorDialogs', 'SendToRecycleBin') }
Start-ScheduledTask 'JobFilter Server (auto-start)'
Write-Host 'Waiting for the QR code...'
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Seconds 2
  if ((Test-Path $qr) -and (Get-Item $qr).LastWriteTime -gt $since) { Start-Process $qr; Write-Host 'QR page opened: scan it from WhatsApp > Linked devices.'; exit 0 }
}
Write-Host 'No QR yet: check logs\server.out.log.'; exit 1
