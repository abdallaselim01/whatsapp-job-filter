<#
  Safe deployment of code changes: deploy.ps1 -Stage <staging folder> [-DryRun]
  The staging folder mirrors the project root (whatsapp-job-filter\src\..., whatsapp-job-filter\ai_chain.json, scripts\...). Only what changed is deployed.
  Steps: syntax check -> backup -> copy -> tests on the deployed copy -> (if src changed) restart + health verification -> if any step fails: roll back to the old copy and verify again.
  prompt.md, .env, domain_terms.json and the database are deliberately outside the deployment.
#>
param(
  [Parameter(Mandatory = $true)][string]$Stage,
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$proj = Split-Path $PSScriptRoot -Parent
$live = Join-Path $proj 'whatsapp-job-filter'
$stage = (Resolve-Path $Stage).Path
$allow = @('whatsapp-job-filter\src\*.js', 'whatsapp-job-filter\ai_chain.json', 'whatsapp-job-filter\settings.json', 'whatsapp-job-filter\package.json', 'whatsapp-job-filter\.env.example', 'whatsapp-job-filter\domain_terms.example.json', 'whatsapp-job-filter\prompt.example.md', 'scripts\*')
$task = 'JobFilter Server (auto-start)'
$restartNeeded = $false

function Say([string]$m) { Write-Output $m }
function Hash([string]$p) { $sha = [Security.Cryptography.SHA256]::Create(); try { [BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($p))) } finally { $sha.Dispose() } }
function Rel([string]$full, [string]$base) { $full.Substring($base.Length).TrimStart('\') }
function Get-HealthPort { $l = Get-Content (Join-Path $live '.env') -Encoding UTF8 -ErrorAction SilentlyContinue | Where-Object { $_ -match '^\s*HEALTH_PORT\s*=' } | Select-Object -First 1; if ($l) { $v = (($l -split '=', 2)[1]).Trim().Trim('"').Trim("'"); if ($v) { return $v } }; return 8787 }
function Test-Health { try { (Invoke-WebRequest "http://localhost:$(Get-HealthPort)/health" -UseBasicParsing -TimeoutSec 4).Content.Trim() -eq 'ok' } catch { $false } }
function Ready-Count { $p = Join-Path $proj 'logs\server.out.log'; if (Test-Path $p) { @(Select-String -Path $p -Pattern 'Connection ready via WhatsApp' -Encoding UTF8).Count } else { 0 } }

# 1) what changed
$changed = @()
Get-ChildItem $stage -Recurse -File | ForEach-Object {
  $rel = Rel $_.FullName $stage
  if ($allow | Where-Object { $rel -like $_ }) {
    $dest = Join-Path $proj $rel
    if (-not (Test-Path $dest) -or (Hash $dest) -ne (Hash $_.FullName)) { $changed += $rel }
  }
}
if ($changed.Count -eq 0) { Say 'No changes to deploy.'; exit 0 }
$restartNeeded = [bool]($changed | Where-Object { $_ -like 'whatsapp-job-filter\src\*' -or $_ -eq 'whatsapp-job-filter\package.json' })
Say ("Will deploy $($changed.Count) files: " + ($changed -join ', '))
Say ("restart: " + $(if ($restartNeeded) { 'required (drops the pending queue)' } else { 'not required' }))

# 2) syntax check before we touch anything
foreach ($rel in $changed) {
  $full = Join-Path $stage $rel
  if ($rel -like '*.js') { & node --check $full 2>&1 | Out-Null; if ($LASTEXITCODE -ne 0) { Say "❌ syntax error in $rel - nothing was deployed"; exit 1 } }
  elseif ($rel -like '*.ps1') { $e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($full, [ref]$null, [ref]$e); if ($e.Count) { Say "❌ syntax error in $rel - nothing was deployed"; exit 1 } }
  elseif ($rel -like '*.json') { try { Get-Content $full -Raw -Encoding UTF8 | ConvertFrom-Json | Out-Null } catch { Say "❌ Invalid JSON in $rel - nothing was deployed"; exit 1 } }
}
Say '✅ Syntax check passed'
if ($DryRun) { Say 'DryRun: nothing was copied.'; exit 0 }

# 3) backup then copy
$bk = Join-Path $proj ('backups\code_bak\pre_' + (Split-Path $stage -Leaf) + '_' + (Get-Date -Format 'yyyy-MM-dd_HHmm'))
$newFiles = @()
foreach ($rel in $changed) {
  $dest = Join-Path $proj $rel
  if (Test-Path $dest) { $b = Join-Path $bk $rel; New-Item -ItemType Directory -Force (Split-Path $b -Parent) | Out-Null; Copy-Item $dest $b -Force } else { $newFiles += $rel }
}
function Roll-Back {
  foreach ($rel in $changed) {
    $dest = Join-Path $proj $rel; $b = Join-Path $bk $rel
    if (Test-Path $b) { Copy-Item $b $dest -Force } elseif ($newFiles -contains $rel -and (Test-Path $dest)) { Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($dest, 'OnlyErrorDialogs', 'SendToRecycleBin') }
  }
}
function Restart-AndVerify {
  $before = @(Get-Process node -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
  $ready = Ready-Count
  Get-Date | Set-Content (Join-Path $proj 'logs\restart.request')
  Start-ScheduledTask $task
  for ($i = 0; $i -lt 70; $i++) {
    Start-Sleep -Seconds 3
    $now = @(Get-Process node -ErrorAction SilentlyContinue | ForEach-Object { $_.Id })
    if (($now | Where-Object { $before -notcontains $_ }).Count -gt 0 -and (Test-Health) -and (Ready-Count) -gt $ready) { return $true }
  }
  return $false
}
$ErrorActionPreference = 'Continue' # stderr from the child node/powershell is not an error
try {
foreach ($rel in $changed) { $dest = Join-Path $proj $rel; New-Item -ItemType Directory -Force (Split-Path $dest -Parent) | Out-Null; Copy-Item (Join-Path $stage $rel) $dest -Force }
Say "✅ Copied (backup: $(Rel $bk $proj))"

# 4) tests on the deployed copy (the server is still running the old code in memory, so there is no risk)
$failed = @()
Get-ChildItem (Join-Path $proj 'scripts') -Filter 'test-*.js' | ForEach-Object { $out = & node $_.FullName 2>&1 | Out-String; if ($LASTEXITCODE -ne 0) { $failed += $_.Name } }
if ($changed -contains 'scripts\watchdog.ps1') {
  $wd = Join-Path $proj 'scripts\watchdog.ps1'; $tmpOut = Join-Path $proj 'logs\_deploy_wdfmt.txt'
  & powershell -NoProfile -File (Join-Path $proj 'scripts\test-watchdog-format.ps1') -Target $wd -OutFile $tmpOut 2>&1 | Out-Null; if ($LASTEXITCODE -ne 0) { $failed += 'test-watchdog-format.ps1' }
  if (Test-Path $tmpOut) { Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($tmpOut, 'OnlyErrorDialogs', 'SendToRecycleBin') }
  # all the small watchdog tests (prune / idle / gap / pending ...) run automatically by the name test-watchdog-*.ps1 (other than the format one above): a new test needs no change here
  Get-ChildItem (Join-Path $proj 'scripts') -Filter 'test-watchdog-*.ps1' | Where-Object { $_.Name -ne 'test-watchdog-format.ps1' } | Sort-Object Name | ForEach-Object { & powershell -NoProfile -File $_.FullName -Target $wd 2>&1 | Out-Null; if ($LASTEXITCODE -ne 0) { $failed += $_.Name } }
}
# the tests' scratch folder (test-tmp inside the project): moved to the Recycle Bin once after every run (no permanent delete)
$tt = Join-Path $proj 'test-tmp'
if (Test-Path $tt) { Add-Type -AssemblyName Microsoft.VisualBasic; try { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($tt, 'OnlyErrorDialogs', 'SendToRecycleBin') } catch {} }
if ($failed.Count) { Roll-Back; Say ('❌ Tests failed: ' + ($failed -join ', ') + ' - the old copy was restored, the server was not touched'); exit 1 }
Say '✅ All tests passed on the deployed copy'

# 5) restart + health verification, and roll back to the old one if it fails
if ($restartNeeded) {
  if (Restart-AndVerify) { Say '✅ Restart done: a new node process + /health ok + connection ready' }
  else {
    Roll-Back; Say '❌ Verification after the restart failed - restoring the old copy and restarting again'
    if (Restart-AndVerify) { Say '↩️ Rollback succeeded: the server is running the old copy'; exit 2 } else { Say '🚨 The server did not come back after the rollback either - manual intervention is needed (see logs\watchdog.log)'; exit 3 }
  }
}


} catch { Roll-Back; Say ('❌ Unexpected error after copying: ' + $_.Exception.Message + ' - the old copy was restored'); exit 1 }

# 6) older code backups: we keep only the last 3
$olds = @(Get-ChildItem (Join-Path $proj 'backups\code_bak') -Directory | Sort-Object LastWriteTime -Descending | Select-Object -Skip 3)
if ($olds.Count) { Add-Type -AssemblyName Microsoft.VisualBasic; foreach ($o in $olds) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($o.FullName, 'OnlyErrorDialogs', 'SendToRecycleBin') }; Say "🧹 $($olds.Count) old backups to the Recycle Bin" }
Say 'Deployment finished.'