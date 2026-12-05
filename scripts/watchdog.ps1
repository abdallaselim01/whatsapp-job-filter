# watchdog.ps1 : a health-driven server supervisor. It runs from a scheduled task every minute, short-lived and with no pending state.
# - the server is not running at all -> start it immediately.
# - running but /health does not answer 3 times in a row -> kill it and start it again.
# - records every outage period (from the last success to the first success) in logs\outages.jsonl, and if it is >= 3 minutes sends a Telegram alert to the owner.
# - the file logs\maintenance.flag (less than 15 minutes old) = maintenance mode, it does nothing.
# - restart.request / stop.request: it waits for a moment with no message in the middle of processing (/inflight) before stopping the server (restart.* in settings.json).
$ErrorActionPreference = 'Continue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$root  = Split-Path $PSScriptRoot -Parent
$proj  = Join-Path $root 'whatsapp-job-filter'
$logs  = Join-Path $root 'logs'
New-Item -ItemType Directory -Force $logs | Out-Null
$wlog      = Join-Path $logs 'watchdog.log'
$stateFile = Join-Path $logs 'watchdog-state.json'
$outageLog = Join-Path $logs 'outages.jsonl'
$outLog    = Join-Path $logs 'server.out.log'
$flag      = Join-Path $logs 'maintenance.flag'
$nodeExe   = 'C:\Program Files\nodejs\node.exe'
if (-not (Test-Path $nodeExe)) { $c = (Get-Command node -ErrorAction SilentlyContinue).Source; if ($c) { $nodeExe = $c } }
# Log limits from settings.json (the watchdog section + logs.keepRotations). The supervisor is the safety net, so it must work even if settings.json is momentarily unreadable:
# the fallback values in the calls are used in that case only (identical to the current values in the file).
$script:cfg = $null
function Get-Setting([string]$section, [string]$name, $fallback) {
  try {
    if ($null -eq $script:cfg) { $script:cfg = Get-Content (Join-Path $proj 'settings.json') -Raw -Encoding UTF8 | ConvertFrom-Json }
    $v = $script:cfg.$section.$name
    if ($null -ne $v -and [double]$v -gt 0) { return $v }
  } catch {}
  return $fallback
}

function Send-ToBin([string]$path) { try { Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($path, 'OnlyErrorDialogs', 'SendToRecycleBin') } catch { Log ('could not move to the Recycle Bin: ' + $path + ' (' + $_.Exception.Message + ')') } }
function Log([string]$m) { Add-Content -Path $wlog -Value ('{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m) -Encoding UTF8 }

# exclusive lock: the OS releases it automatically if the process dies for any reason, so it cannot get poisoned like the old mutex
try { $lock = [IO.File]::Open((Join-Path $logs 'watchdog.lock'), 'OpenOrCreate', 'ReadWrite', 'None') } catch { exit 0 }

# log trimming
try { if ((Test-Path $wlog) -and (Get-Item $wlog).Length -gt (Get-Setting 'watchdog' 'logTrimBytes' 2MB)) { $tail = Get-Content $wlog -Tail (Get-Setting 'watchdog' 'logKeepLines' 3000) -Encoding UTF8; Set-Content $wlog $tail -Encoding UTF8 } } catch { Log ('log trim failed: ' + $_.Exception.Message) }

function Get-EnvValue([string]$name) {
  $line = Get-Content (Join-Path $proj '.env') -Encoding UTF8 -ErrorAction SilentlyContinue | Where-Object { $_ -match "^\s*$name\s*=" } | Select-Object -First 1
  if ($line) { return (($line -split '=', 2)[1]).Trim().Trim('"').Trim("'") }
  return $null
}
$port = Get-EnvValue 'HEALTH_PORT'; if (-not $port) { $port = 8787 }

function Test-Health {
  try { $r = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$port/health" -TimeoutSec 4; return ($r.StatusCode -eq 200 -and $r.Content.Trim() -eq 'ok') } catch { return $false }
}
function Get-ServerProcs {
  @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'src[\\/]index\.js' })
}
function Get-Listener { @(Get-NetTCPConnection -LocalPort ([int]$port) -State Listen -ErrorAction SilentlyContinue) }
# start time of the current server process (measured directly from Windows), or $null if it was not measured (instead of guessing)
function Get-ServerStart {
  $p = @(Get-ServerProcs | Sort-Object CreationDate | Select-Object -First 1)
  if ($p.Count -gt 0) { return [datetime]$p[0].CreationDate }
  # some contexts hide the command line from Win32_Process: the start time (CreationDate) stays available for the process holding the health port, and from it we measure without guessing
  try { $l = @(Get-Listener | Select-Object -First 1); if ($l.Count -gt 0) { $c = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $l[0].OwningProcess) -ErrorAction Stop; if ($c -and $c.CreationDate) { return [datetime]$c.CreationDate } } } catch {}
  return $null
}
function Stop-Server {
  Get-ServerProcs | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Get-Listener | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 2
}
function Remove-OldRotations([string]$file, [int]$keep) {
  # old rotated log (<file>.YYYYMMDD-HHMM): we keep the newest $keep and the older ones go to the Recycle Bin, and if that did not work in this session they are moved to _old_rotations
  try {
    $leaf = Split-Path $file -Leaf; $dir = Split-Path $file -Parent
    $old = @(Get-ChildItem $dir -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -match ('^' + [regex]::Escape($leaf) + '\.\d{8}-\d{4,6}$') } | Sort-Object Name -Descending | Select-Object -Skip $keep)
    if ($old.Count -eq 0) { return }
    Add-Type -AssemblyName Microsoft.VisualBasic
    foreach ($f in $old) { try { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($f.FullName, 'OnlyErrorDialogs', 'SendToRecycleBin') } catch {} }
    $moved = 0
    foreach ($f in $old) { if (Test-Path $f.FullName) { $d = Join-Path $dir '_old_rotations'; New-Item -ItemType Directory -Force $d | Out-Null; Move-Item $f.FullName (Join-Path $d $f.Name) -Force; $moved++ } }
    Log "old log ($leaf): $($old.Count - $moved) to the Recycle Bin, $moved moved to _old_rotations"
  } catch {}
}
function Start-Server {
  if (-not (Test-Path $nodeExe)) { Log "node.exe not found ($nodeExe): maintenance/update in progress, will retry in a minute"; return $false }
  try { if ((Test-Path $outLog) -and (Get-Item $outLog).Length -gt (Get-Setting 'watchdog' 'serverLogRotateBytes' 25MB)) { Move-Item $outLog ("$outLog." + (Get-Date -Format 'yyyyMMdd-HHmm')) -Force } } catch {}
  Remove-OldRotations $outLog (Get-Setting 'logs' 'keepRotations' 3)
  $cmd = 'cmd.exe /c ""' + $nodeExe + '" src\index.js >> "' + $outLog + '" 2>&1"'
  # ShowWindow=0: no window at all (important: a visible window could be hit with Ctrl+C by any automation tool and kill the server)
  $startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
  $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd; CurrentDirectory = $proj; ProcessStartupInformation = $startup } -ErrorAction SilentlyContinue
  if (-not $r -or $r.ReturnValue -ne 0) {
    Log "WMI create failed ($($r.ReturnValue)), trying the other method"
    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = 'cmd.exe'; $psi.Arguments = '/c ""' + $nodeExe + '" src\index.js >> "' + $outLog + '" 2>&1"'
    $psi.WorkingDirectory = $proj; $psi.CreateNoWindow = $true; $psi.UseShellExecute = $false
    [void][Diagnostics.Process]::Start($psi)
  }
  for ($i = 0; $i -lt 25; $i++) { Start-Sleep -Seconds 2; if (Test-Health) { return $true } }
  return $false
}
function Send-Owner([string]$text) {
  try {
    $token = Get-EnvValue 'TELEGRAM_BOT_TOKEN'; $chat = ((Get-EnvValue 'TELEGRAM_CHAT_ID') -split '[,;\s]+' | Where-Object { $_ } | Select-Object -First 1)
    if (-not $token -or -not $chat) { Log 'No Telegram token/chat in .env'; return $false }
    $body = [Text.Encoding]::UTF8.GetBytes((@{ chat_id = $chat; text = $text } | ConvertTo-Json -Compress))
    $resp = Invoke-RestMethod -Uri "https://api.telegram.org/bot$token/sendMessage" -Method Post -Body $body -ContentType 'application/json; charset=utf-8' -TimeoutSec 15
    return [bool]$resp.ok
  } catch { $em = $_.Exception.Message; if ($token) { $em = $em.Replace($token, '***') }; Log ('Telegram failed: ' + $em); return $false }
}
# The outage cause from recorded Windows events only (sleep/charger). If there is no event it returns '' and no cause is guessed; measured facts are shown by Get-OutageFacts. (23 Nov 2026)
function Get-OutageHint([datetime]$from, [datetime]$to) {
  try {
    $ev = Get-WinEvent -FilterHashtable @{ LogName = 'System'; StartTime = $from.AddMinutes(-2); EndTime = $to } -ErrorAction SilentlyContinue | Where-Object { ($_.ProviderName -eq 'Microsoft-Windows-Kernel-Power' -and $_.Id -in 42, 105) -or ($_.ProviderName -eq 'Microsoft-Windows-Kernel-General' -and $_.Id -in 12, 13) }
    $acOff = $false; $slept = $false
    foreach ($e in $ev) {
      if ($e.Id -eq 105) { $x = [xml]$e.ToXml(); $ac = ($x.Event.EventData.Data | Where-Object Name -eq 'AcOnline').'#text'; if ($ac -eq 'false') { $acOff = $true } }
      else { $slept = $true }
    }
    $parts = @(); if ($acOff) { $parts += 'the charger was unplugged' }; if ($slept) { $parts += 'the laptop slept or was shut down' }
    if ($parts.Count -eq 0) { return '' }
    return ($parts -join ' + ')
  } catch { return '' }
}

# --- format-helpers-begin ---
# Outage message format: every fact on its own line with a title (so numbers and dates are easy to scan),
# time in 12-hour format (AM/PM), duration in hours and minutes, and instead of any probabilistic wording we put measured numbers from stats_log.jsonl
# (if a measurement is not available the line is removed instead of guessing). (19 Oct 2026)
$script:MonthNames = @('January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December')
$script:DayNames = @('Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday')
function Format-Time12([datetime]$d) {
  $h = $d.Hour % 12; if ($h -eq 0) { $h = 12 }
  $ap = 'AM'; if ($d.Hour -ge 12) { $ap = 'PM' }
  return ('{0}:{1:00} {2}' -f $h, $d.Minute, $ap)
}
function Format-DateText([datetime]$d) {
  return ('{0} {1} {2} {3}' -f $script:DayNames[[int]$d.DayOfWeek], $d.Day, $script:MonthNames[$d.Month - 1], $d.Year)
}
function Format-Duration([int]$totalMinutes) {
  $h = [int][Math]::Floor($totalMinutes / 60); $m = $totalMinutes % 60
  $parts = @()
  if ($h -gt 0) { $parts += ('{0} h' -f $h) }
  if ($m -gt 0 -or $h -eq 0) { $parts += ('{0} min' -f $m) }
  return ($parts -join ' ')
}
# Counts the messages that arrived from the moment $since (UTC converts automatically) until now, from stats_log.jsonl (events are recorded in UTC).
# It returns $null if the file does not exist or the read did not cover the whole period (instead of a partial number), so the message says nothing unconfirmed.
function Get-RecoveryStats([datetime]$since, [string]$statsPath) {
  try {
    if (-not (Test-Path $statsPath)) { return $null }
    $s = $since.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss')
    $lines = @(Get-Content $statsPath -Tail 6000 -Encoding UTF8)
    if ($lines.Count -eq 0) { return $null }
    if ($lines.Count -ge 6000 -and $lines[0] -match '"timestamp":"([^"]+)"' -and [string]::CompareOrdinal($Matches[1], $s) -ge 0) { return $null }
    $recv = 0; $acc = 0; $unc = 0
    foreach ($line in $lines) {
      if ($line -notmatch '"timestamp":"([^"]+)"') { continue }
      if ([string]::CompareOrdinal($Matches[1], $s) -lt 0) { continue }
      if ($line -match '"bucket":"raw_message_received"') { $recv++ }
      elseif ($line -match '"bucket":"final_decision"') {
        if ($line -match '"decision":"Accepted"') { $acc++ } elseif ($line -match '"decision":"Unclear"') { $unc++ }
      }
    }
    return @{ received = $recv; accepted = $acc; unclear = $unc }
  } catch { return $null }
}
# Name of the sleep/wake reason in plain English (Windows records the English values, and any unknown value is shown as is)
function ConvertTo-SleepReason([string]$r) {
  if ($r -match '^Button or Lid') { return 'Button or lid (a hardware event, Windows does not say which one)' }
  if ($r -match '^Application API') { return 'Request from a program or the Start menu (Application API)' }
  if ($r -match '^System Idle') { return 'Idle' }
  if ($r -match 'Hibernate') { return 'Hibernate after a fixed timeout' }
  if ($r) { return $r }
  return 'Not recorded'
}
function ConvertTo-WakeSource([string]$w) {
  if ($w -match '^Power Button') { return 'Power button' }
  if ($w -match '^Unknown') { return 'Unknown' }
  if ($w -match 'Hibernate') { return 'Switched to Hibernate' }
  if ($w) { return $w }
  return 'Unknown'
}
function ConvertFrom-EventUtc([string]$raw) {
  $s = ($raw -replace '[\u200E\u200F]', '') -replace '(\.\d{3})\d*Z$', '$1Z'
  return [datetime]::Parse($s, [Globalization.CultureInfo]::InvariantCulture, ([Globalization.DateTimeStyles]::AssumeUniversal -bor [Globalization.DateTimeStyles]::AdjustToUniversal)).ToLocalTime()
}
# The real sleep and wake time from Windows events (Power-Troubleshooter 1 + Kernel-Power 42/105) instead of the watchdog's own check.
# It returns $null if there is no sleep event in the period (for example the process crashed), so the message falls back to the normal format without guessing.
function Get-SleepWindow([datetime]$from, [datetime]$to) {
  try {
    $ts = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-Power-Troubleshooter'; Id = 1; StartTime = $from.AddMinutes(-3); EndTime = $to.AddMinutes(12) } -ErrorAction SilentlyContinue | Sort-Object TimeCreated)
    if ($ts.Count -eq 0) { return $null }
    $msg = ($ts[$ts.Count - 1].Message -replace '[\u200E\u200F]', '')
    if ($msg -notmatch 'Sleep Time:\s*(\S+)') { return $null }
    $sleep = ConvertFrom-EventUtc $Matches[1]
    if ($msg -notmatch 'Wake Time:\s*(\S+)') { return $null }
    $wake = ConvertFrom-EventUtc $Matches[1]
    # a sleep event whose wake was before the start of this gap = belongs to an earlier outage (the background search window picks it up), not the cause of the current gap (22 Nov 2026: the 14:25 alert repeated the 13:48-13:53 sleep)
    if ($wake -le $from) { return $null }
    $ws = ''; if ($msg -match 'Wake Source:\s*([^\r\n]+)') { $ws = $Matches[1].Trim() }
    # the oldest "enter sleep" event (42) from the last healthy check until the final wake = the real start of the outage and its original cause.
    # (The final wake record keeps the Hibernate entry time, not the original sleep time: if only that were used, an overnight sleep would look shorter and with a wrong cause.)
    $reason = ''; $hib = $false
    $k42 = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-Kernel-Power'; Id = 42; StartTime = $from.AddSeconds(-10); EndTime = $wake } -ErrorAction SilentlyContinue | Sort-Object TimeCreated)
    if ($k42.Count -gt 0) {
      $sleep = $k42[0].TimeCreated
      if (($k42[0].Message -replace '[\u200E\u200F]', '') -match 'Sleep Reason:\s*([^\r\n]+)') { $reason = $Matches[1].Trim() }
      foreach ($e in $k42) { if ($e.Message -match 'Hibernate') { $hib = $true } }
    }
    foreach ($e in $ts) { if ($e.Message -match 'Hibernate') { $hib = $true } }
    $onBat = $null
    # the charger unplug/plug event (105) is usually recorded in the same second the sleep begins (unplugging + closing the lid together), so we accept up to 10 seconds after the sleep time.
    # (22 Oct 2026: the charger unplug was recorded in the same second 11:54:10 so it was missed and the message wrongly said "charger")
    $p = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; ProviderName = 'Microsoft-Windows-Kernel-Power'; Id = 105; StartTime = $sleep.AddDays(-7); EndTime = $sleep.AddSeconds(10) } -MaxEvents 1 -ErrorAction SilentlyContinue)
    if ($p.Count -gt 0) { $ac = (([xml]$p[0].ToXml()).Event.EventData.Data | Where-Object Name -eq 'AcOnline').'#text'; if ($ac -eq 'false') { $onBat = $true } elseif ($ac -eq 'true') { $onBat = $false } }
    return @{ sleep = $sleep; wake = $wake; reason = $reason; wakeSource = $ws; hibernated = $hib; onBattery = $onBat }
  } catch { return $null }
}
# Measured facts about a gap with no sleep event (23 Nov 2026: the 21:22 alert said "the process crashed" while the process had been running since 10:56 without a restart): the process start time ($null = not measured so the line is removed) and the number of failed /health probes recorded.
function Get-OutageFacts($serverStart, [datetime]$last, [datetime]$to, [int]$failedProbes, [string]$hint) {
  $f = @()
  if ($null -ne $serverStart) {
    $when = Format-Time12 $serverStart
    if ($serverStart.Date -ne $to.Date) { $when = ('{0}, {1}' -f (Format-DateText $serverStart), $when) }
    if ($serverStart -lt $last) { $f += ('The server was not restarted (the process has been running since {0})' -f $when) } else { $f += ('The server was restarted (the current process started {0})' -f $when) }
  }
  $f += ('Failed /health probes recorded in the period: {0}' -f $failedProbes)
  if (-not $hint) { $f += 'No sleep or charger-unplug event recorded in Windows in the period' }
  return ,$f
}
function Format-OutageNotice([datetime]$from, [datetime]$to, [int]$minutes, [string]$hint, $stats = $null, $sleep = $null, $facts = @()) {
  if ($sleep) {
    $m2 = [int][Math]::Round(($sleep.wake - $sleep.sleep).TotalMinutes); if ($m2 -lt 1) { $m2 = 1 }
    $fromLine = ('{0}, {1}' -f (Format-DateText $sleep.sleep), (Format-Time12 $sleep.sleep))
    if ($sleep.sleep.Date -eq $sleep.wake.Date) { $toLine = Format-Time12 $sleep.wake } else { $toLine = ('{0}, {1}' -f (Format-DateText $sleep.wake), (Format-Time12 $sleep.wake)) }
    $lines = @('⚠️ The server was down', '', ('⏱ Duration: {0}' -f (Format-Duration $m2)), ('🔻 Slept: {0}' -f $fromLine), ('🔺 Woke: {0}' -f $toLine))
    if ($null -ne $sleep.onBattery) { $src = 'charger'; if ($sleep.onBattery) { $src = 'battery' }; $lines += ('🔌 Power source at sleep: {0}' -f $src) }
    $lines += ('💡 Sleep reason recorded by Windows: {0}' -f (ConvertTo-SleepReason $sleep.reason))
    $lines += ('🔔 Woken by: {0}' -f (ConvertTo-WakeSource $sleep.wakeSource))
    if ($sleep.hibernated) { $lines += '🧊 Switched to Hibernate during sleep' }
  } else {
    $fromLine = ('{0}, {1}' -f (Format-DateText $from), (Format-Time12 $from))
    if ($from.Date -eq $to.Date) { $toLine = Format-Time12 $to } else { $toLine = ('{0}, {1}' -f (Format-DateText $to), (Format-Time12 $to)) }
    $lines = @('⚠️ The server was down', '', ('⏱ Duration: {0}' -f (Format-Duration $minutes)), ('🔻 From: {0}' -f $fromLine), ('🔺 To: {0}' -f $toLine))
    if ($hint) { $lines += ('💡 Reason: {0}' -f $hint) }
    foreach ($x in @($facts)) { $lines += ('📌 ' + $x) }
  }
  $lines += ''
  if ($stats) { $lines += ('📥 Received since the outage began: {0} messages (Accepted: {1} · Unclear: {2})' -f $stats.received, $stats.accepted, $stats.unclear) }
  $lines += '✅ Back up and running now.'
  return ($lines -join "`n")
}
# --- format-helpers-end ---
# ---------- state ----------
# --- pending-begin ---
# Queue of outage alerts (23 Nov 2026: a new alert used to erase the old one that was not yet sent when Telegram was down): oldest first, and each alert is removed only if it was sent or exceeded its maximum age (and that is recorded in the log).
# If sending fails we stop trying in this cycle and continue next minute without anything being erased.
function Step-PendingNotices($Pending, [datetime]$Now, [double]$MaxAgeHours, [scriptblock]$Send) {
  $keep = @(); $blocked = $false
  foreach ($n in @($Pending)) {
    if ($null -eq $n) { continue }
    $age = 0.0
    if ($n.since) { try { $age = ($Now - [datetime]::Parse([string]$n.since, [Globalization.CultureInfo]::InvariantCulture)).TotalHours } catch { $age = 0.0 } }
    if ($age -gt $MaxAgeHours) { Log ('Outage alert removed without being sent (older than {0} hours)' -f $MaxAgeHours); continue }
    if (-not $blocked -and (& $Send ([string]$n.text))) { Log 'Outage alert sent'; continue }
    $blocked = $true; $keep += $n
  }
  return ,@($keep)
}
# Reading the queue from the state file; the old state file (a single alert in pendingNotice/pendingSince) is converted into a queue item
function Read-PendingFromState($o) {
  if ($null -eq $o) { return ,@() }
  if ($o.pending) { return ,@(@($o.pending) | ForEach-Object { @{ text = [string]$_.text; since = [string]$_.since } }) }
  if ($o.pendingNotice) { return ,@(@{ text = [string]$o.pendingNotice; since = [string]$o.pendingSince }) }
  return ,@()
}
# --- pending-end ---
$state = @{ lastOk = $null; fails = 0; failedProbes = 0; pending = @() }
if (Test-Path $stateFile) { try { $o = Get-Content $stateFile -Raw -Encoding UTF8 | ConvertFrom-Json; foreach ($k in @('lastOk', 'fails', 'failedProbes')) { if ($null -ne $o.$k) { $state[$k] = $o.$k } }; $state.pending = Read-PendingFromState $o } catch {} }
function Save-State { try { ($state | ConvertTo-Json -Compress -Depth 5) | Set-Content $stateFile -Encoding UTF8 } catch { Log ('state not saved: ' + $_.Exception.Message) } }

# --- idle-wait-begin ---
# Before any requested restart/stop (restart.request / stop.request): we wait until no message is in the middle of processing (an AI evaluation or a pending retry), so a matching message is not lost.
# The server exposes the count on /inflight. $Probe returns the count, or $null if the server does not expose it (old or down), and then we continue without waiting.
function Wait-ServerIdle([scriptblock]$Probe, [int]$MaxMs, [int]$StableMs, [int]$PollMs) {
  $sw = [Diagnostics.Stopwatch]::StartNew(); $stable = $null; $seenBusy = $false
  while ($true) {
    $n = & $Probe
    if ($null -eq $n) { Log 'idle-wait: the server does not expose /inflight, continuing without waiting'; return $true }
    if ($n -eq 0) {
      if ($null -eq $stable) { $stable = $sw.ElapsedMilliseconds }
      if ($sw.ElapsedMilliseconds - $stable -ge $StableMs) {
        if ($seenBusy) { Log ('idle-wait: the server became idle after {0} s' -f [int]($sw.ElapsedMilliseconds / 1000)) }
        return $true
      }
    } else { $stable = $null; $seenBusy = $true }
    if ($sw.ElapsedMilliseconds -ge $MaxMs) { Log ('idle-wait: timed out ({0} s) and the server still has {1} in processing, continuing' -f [int]($MaxMs / 1000), $n); return $false }
    Start-Sleep -Milliseconds $PollMs
  }
}
# --- idle-wait-end ---
function Wait-ServerIdleFromSettings {
  try {
    $c = (Get-Content (Join-Path $proj 'settings.json') -Raw -Encoding UTF8 | ConvertFrom-Json).restart
    $probe = { try { $x = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$port/inflight" -TimeoutSec 3; [int](($x.Content | ConvertFrom-Json).inFlight) } catch { $null } }
    [void](Wait-ServerIdle $probe ([int]$c.idleWaitMaxMs) ([int]$c.idleStableMs) ([int]$c.idlePollMs))
  } catch { Log ('idle-wait: failed ({0}), continuing without waiting' -f $_.Exception.Message) }
}
# --- gap-classify-begin ---
# A gap between two watchdog checks is not necessarily a server outage (20 Nov 2026: 25 minutes were recorded as "the process itself crashed" while the server was receiving messages the whole time).
# We treat it as a monitor-only gap (without an outage alert) if all these conditions hold: no recorded laptop sleep (sleep is reported as is),
# and the server process was born before the last healthy check (it was not restarted), and it received at least one message in the period (from stats_log.jsonl).
function Test-WatchdogGapOnly($Sleep, [bool]$Continuous, $Stats) {
  return ($null -eq $Sleep -and $Continuous -and $null -ne $Stats -and [int]$Stats.received -ge 1)
}
# --- gap-classify-end ---
# ---------- control requests (any lower-privilege tool can request through a file, because the server runs under a scheduled-task identity and is not killed from outside) ----------
# logs\restart.request = restart the server now | logs\stop.request = stop it and enter 15-minute maintenance mode (delete maintenance.flag to return immediately)
$reqStop = Join-Path $logs 'stop.request'; $reqRestart = Join-Path $logs 'restart.request'
if (Test-Path $reqStop) {
  Send-ToBin $reqStop
  Set-Content $flag (Get-Date -Format 's'); Log 'stop.request: stopping the server + 15-minute maintenance mode'; Wait-ServerIdleFromSettings; Stop-Server; exit 0
}
if (Test-Path $reqRestart) {
  Send-ToBin $reqRestart
  Log 'restart.request: restart requested'; Wait-ServerIdleFromSettings; Stop-Server
  if (Start-Server) { Log 'The server is running again after the request' } else { Log 'Requested restart: the server is still not running, the normal retry will continue' }
}
# ---------- maintenance ----------
if (Test-Path $flag) {
  if (((Get-Date) - (Get-Item $flag).LastWriteTime).TotalMinutes -lt 15) { exit 0 }
  Send-ToBin $flag; Log 'Old maintenance.flag removed'
}
$msi = @(Get-CimInstance Win32_Process -Filter "Name='msiexec.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -match 'node' -or $_.CommandLine -match 'nodejs' })
if ($msi.Count -gt 0) { Log 'A Node installation is running (msiexec): waiting'; exit 0 }

# ---------- check and repair ----------
$healthy = Test-Health
if (-not $healthy) {
  $procs = Get-ServerProcs; $lis = Get-Listener
  if ($procs.Count -eq 0 -and $lis.Count -eq 0) {
    Log 'The server is not running: starting immediately'
    $healthy = Start-Server
  } else {
    $state.fails = [int]$state.fails + 1; $state.failedProbes = [int]$state.failedProbes + 1
    Log "The server is running but /health does not answer ($($state.fails)/3)"
    if ($state.fails -ge 3) {
      Log 'Confirmed hang: killing and restarting'
      Stop-Server
      $healthy = Start-Server
      $state.fails = 0
    }
  }
  if ($healthy) { Log 'The server is running again' } else { Log 'The server is still not running after the attempt' }
}

$now = Get-Date
if ($healthy) {
  if ($state.lastOk) {
    if ($state.lastOk -is [datetime]) { $last = $state.lastOk } else { $last = [datetime]::Parse([string]$state.lastOk, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind) }
    $gap = ($now - $last).TotalSeconds
    if ($gap -gt 150) {
      $mins = [int][Math]::Round($gap / 60)
      $hint = Get-OutageHint $last $now
      $sw = Get-SleepWindow $last $now
      $rsGap = Get-RecoveryStats $last (Join-Path $proj 'stats_log.jsonl')
      $srvStart = Get-ServerStart
      $continuous = ($null -ne $srvStart -and $srvStart -lt $last)
      $facts = Get-OutageFacts $srvStart $last $now ([int]$state.failedProbes) $hint
      $gapOnly = Test-WatchdogGapOnly $sw $continuous $rsGap
      if ($gapOnly) { $hint = ('The server was running the whole period (it received {0} messages); it was the monitor itself that did not run' -f $rsGap.received) }
      $hintRec = $hint; if (-not $gapOnly) { $hintRec = ((@($hint) + @($facts)) | Where-Object { $_ }) -join ' | ' }
      $rec = [ordered]@{ from = $last.ToString('s'); to = $now.ToString('s'); minutes = $mins; hint = $hintRec }
      if ($srvStart) { $rec.serverStart = $srvStart.ToString('s') }; $rec.failedProbes = [int]$state.failedProbes
      if ($sw) { $rec.sleep = $sw.sleep.ToString('s'); $rec.wake = $sw.wake.ToString('s'); $rec.reason = $sw.reason; $rec.wakeSource = $sw.wakeSource; $rec.onBattery = $sw.onBattery; $rec.hibernated = $sw.hibernated }
      if ($gapOnly) { $rec.watchdogGapOnly = $true }
      Add-Content -Path $outageLog -Value ($rec | ConvertTo-Json -Compress) -Encoding UTF8
      if ($gapOnly) { Log "Monitor-only gap: $mins minutes (the server was running, no outage alert)" } else { Log "Outage recorded: $mins minutes ($hintRec)" }
      if ($mins -ge 3 -and -not $gapOnly) {
        $sinceStats = $last; if ($sw) { $sinceStats = $sw.sleep }
        $rs = Get-RecoveryStats $sinceStats (Join-Path $proj 'stats_log.jsonl')
        $state.pending = @($state.pending) + @(@{ text = (Format-OutageNotice $last $now $mins $hint $rs $sw $facts); since = $now.ToString('s') })
      }
    }
  }
  $state.lastOk = $now.ToString('o'); $state.fails = 0; $state.failedProbes = 0
}
# Sending pending alerts: it tries every minute, oldest first, until the maximum age (watchdog.pendingNoticeMaxAgeHours in settings.json) if the internet is down
if (@($state.pending).Count -gt 0) { $state.pending = Step-PendingNotices $state.pending $now ([double](Get-Setting 'watchdog' 'pendingNoticeMaxAgeHours' 6)) { param($t) Send-Owner $t } }
Save-State