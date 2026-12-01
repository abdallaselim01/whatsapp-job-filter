param([string]$Target, [string]$OutFile)
$ErrorActionPreference = 'Stop'
$src = [IO.File]::ReadAllText($Target, [Text.Encoding]::UTF8)
$m = [regex]::Match($src, '# --- format-helpers-begin ---[\s\S]*?# --- format-helpers-end ---')
if (-not $m.Success) { throw 'helpers block not found' }
Invoke-Expression $m.Value
$out = New-Object System.Collections.Generic.List[string]; $fail = 0; $pass = 0
function T($name, $cond) { if ($cond) { $script:pass++; $out.Add("PASS $name") } else { $script:fail++; $out.Add("FAIL $name") } }
T 'time 00:07 -> 12:07 AM' ((Format-Time12 ([datetime]'2026-10-19 00:07')) -eq '12:07 AM')
T 'time 06:26 -> 6:26 AM'  ((Format-Time12 ([datetime]'2026-10-19 06:26')) -eq '6:26 AM')
T 'time 12:00 -> 12:00 PM' ((Format-Time12 ([datetime]'2026-10-19 12:00')) -eq '12:00 PM')
T 'time 13:05 -> 1:05 PM'  ((Format-Time12 ([datetime]'2026-10-19 13:05')) -eq '1:05 PM')
T 'time 23:59 -> 11:59 PM' ((Format-Time12 ([datetime]'2026-10-19 23:59')) -eq '11:59 PM')
T 'time 00:00 -> 12:00 AM' ((Format-Time12 ([datetime]'2026-10-19 00:00')) -eq '12:00 AM')
$d = @{ 379 = '6 h 19 min'; 60 = '1 h'; 61 = '1 h 1 min'; 120 = '2 h'; 125 = '2 h 5 min'; 45 = '45 min'; 3 = '3 min'; 10 = '10 min'; 11 = '11 min'; 2 = '2 min'; 1 = '1 min'; 660 = '11 h'; 671 = '11 h 11 min'; 180 = '3 h'; 1500 = '25 h'; 602 = '10 h 2 min' }
foreach ($k in ($d.Keys | Sort-Object)) { T ("duration $k min") ((Format-Duration ([int]$k)) -eq $d[$k]) }
# ---- Get-RecoveryStats on synthetic files (UTC) ----
$tmpDir = Join-Path (Split-Path $PSScriptRoot -Parent) 'test-tmp'; New-Item -ItemType Directory -Force $tmpDir | Out-Null
$sf = Join-Path $tmpDir '_tmp_stats_synth.jsonl'
$mk = { param($ts, $b, $dec) if ($dec) { '{"timestamp":"' + $ts + '","bucket":"' + $b + '","decision":"' + $dec + '"}' } else { '{"timestamp":"' + $ts + '","bucket":"' + $b + '"}' } }
$syn = @(
  (& $mk '2026-10-19T02:00:00.000Z' 'raw_message_received' $null),
  (& $mk '2026-10-19T03:21:00.000Z' 'raw_message_received' $null),
  (& $mk '2026-10-19T03:22:00.000Z' 'raw_message_received' $null),
  (& $mk '2026-10-19T03:22:05.000Z' 'final_decision' 'Accepted'),
  (& $mk '2026-10-19T03:23:00.000Z' 'final_decision' 'Unclear'),
  (& $mk '2026-10-19T03:24:00.000Z' 'final_decision' 'Rejected'),
  (& $mk '2026-10-19T03:25:00.000Z' 'final_decision' 'Accepted'),
  (& $mk '2026-10-19T03:25:30.000Z' 'excluded_duplicate' $null),
  'corrupt line, not JSON'
)
[IO.File]::WriteAllLines($sf, $syn, (New-Object Text.UTF8Encoding($false)))
$since = [datetime]::new(2026, 10, 19, 3, 20, 0, [DateTimeKind]::Utc)
$r = Get-RecoveryStats $since $sf
T 'stats: received=2 (the old event before since is excluded)' ($r -and $r.received -eq 2)
T 'stats: accepted=2 (two Accepted events)' ($r -and $r.accepted -eq 2)
T 'stats: unclear=1 (Rejected and the other events are not counted)' ($r -and $r.unclear -eq 1)
T 'stats: missing file -> $null' ($null -eq (Get-RecoveryStats $since (Join-Path $tmpDir '_no_such_file.jsonl')))
$big = New-Object System.Collections.Generic.List[string]; for ($i = 0; $i -lt 6001; $i++) { $big.Add((& $mk '2026-10-19T04:00:00.000Z' 'raw_message_received' $null)) }
[IO.File]::WriteAllLines($sf, $big, (New-Object Text.UTF8Encoding($false)))
T 'stats: the read did not cover the period (6001 lines after since) -> $null instead of a partial number' ($null -eq (Get-RecoveryStats $since $sf))
# scratch inside test-tmp: deploy.ps1 moves it to the Recycle Bin (no permanent delete)
# ---- message text ----
$st = @{ received = 34; accepted = 0; unclear = 0 }
$n = Format-OutageNotice ([datetime]'2026-10-19 00:07') ([datetime]'2026-10-19 06:26') 379 'the laptop slept or was shut down' $st
$nl = $n -split "`n"
T 'notice: 9 lines'                      ($nl.Count -eq 9)
T 'notice: duration line'                ($nl[2] -eq '⏱ Duration: 6 h 19 min')
T 'notice: from line (weekday+12h)'      ($nl[3] -eq '🔻 From: Monday 19 October 2026, 12:07 AM')
T 'notice: to line same day = time only' ($nl[4] -eq '🔺 To: 6:26 AM')
T 'notice: hint label without "probably"'   ($nl[5] -eq '💡 Reason: the laptop slept or was shut down')
T 'notice: measured stats line'          ($nl[7] -eq '📥 Received since the outage began: 34 messages (Accepted: 0 · Unclear: 0)')
T 'notice: no probabilistic wording'     (($n -notmatch 'maybe') -and ($n -notmatch 'probably') -and ($n -notmatch 'not evaluated'))
T 'notice: no 24h time / no digit-hyphen-digit' (($n -notmatch '\b(1[3-9]|2[0-3]):\d\d') -and ($n -notmatch '\d-\d') -and ($n -notmatch '\b00:\d\d'))
$n3 = Format-OutageNotice ([datetime]'2026-10-19 00:07') ([datetime]'2026-10-19 06:26') 379 'the laptop slept or was shut down' $null
T 'stats unavailable -> stats line omitted, nothing guessed' ((($n3 -split "`n").Count -eq 8) -and ($n3 -notmatch '📥'))
$n2 = Format-OutageNotice ([datetime]'2026-10-18 23:50') ([datetime]'2026-10-19 00:20') 30 '' $null
$n2l = $n2 -split "`n"
T 'cross-midnight: to line has date + 12:20 AM' ($n2l[4] -eq '🔺 To: Monday 19 October 2026, 12:20 AM')
T 'cross-midnight: from is Sunday 11:50 PM'     ($n2l[3] -eq '🔻 From: Sunday 18 October 2026, 11:50 PM')
T 'empty hint + no stats -> no 💡/📥 lines'    (($n2 -notmatch '💡') -and ($n2 -notmatch '📥'))
# ---- message with the real sleep time from Windows ----
$sl = @{ sleep = [datetime]'2026-10-19 18:51:39'; wake = [datetime]'2026-10-19 19:07:14'; reason = 'Button or Lid'; wakeSource = 'Power Button'; hibernated = $false; onBattery = $true }
$ns = Format-OutageNotice ([datetime]'2026-10-19 18:50:59') ([datetime]'2026-10-19 19:13:14') 22 'x' @{ received = 4; accepted = 0; unclear = 0 } $sl
$nsl = $ns -split "`n"
T 'sleep notice: 11 lines'                   ($nsl.Count -eq 11)
T 'sleep notice: duration from sleep window (16 not 22)' ($nsl[2] -eq '⏱ Duration: 16 min')
T 'sleep notice: sleep line'                 ($nsl[3] -eq '🔻 Slept: Monday 19 October 2026, 6:51 PM')
T 'sleep notice: wake line (same day=time only)' ($nsl[4] -eq '🔺 Woke: 7:07 PM')
T 'sleep notice: power source = battery'     ($nsl[5] -eq '🔌 Power source at sleep: battery')
T 'sleep notice: recorded reason'            ($nsl[6] -eq '💡 Sleep reason recorded by Windows: Button or lid (a hardware event, Windows does not say which one)')
T 'sleep notice: wake source'                ($nsl[7] -eq '🔔 Woken by: Power button')
T 'sleep notice: stats line'                 ($nsl[9] -eq '📥 Received since the outage began: 4 messages (Accepted: 0 · Unclear: 0)')
T 'sleep notice: no "or"/probabilistic wording' (($ns -notmatch 'slept or was') -and ($ns -notmatch 'probably') -and ($ns -notmatch 'maybe'))
$sl2 = @{ sleep = [datetime]'2026-10-19 00:08:52'; wake = [datetime]'2026-10-19 06:20:52'; reason = 'Application API'; wakeSource = 'Unknown'; hibernated = $true; onBattery = $null }
$ns2 = (Format-OutageNotice ([datetime]'2026-10-19 00:07:59') ([datetime]'2026-10-19 06:26:54') 379 'x' $null $sl2) -split "`n"
T 'overnight: duration 6h12m from real window' ($ns2[2] -eq '⏱ Duration: 6 h 12 min')
T 'overnight: unknown power source -> line omitted' (($ns2 -join "`n") -notmatch '🔌')
T 'overnight: hibernate line + Application API wording' ((($ns2 -join "`n") -match '🧊') -and (($ns2 -join "`n") -match 'Application API') -and (($ns2 -join "`n") -match 'Unknown'))
$sl3 = @{ sleep = [datetime]'2026-10-18 23:50:00'; wake = [datetime]'2026-10-19 00:20:00'; reason = 'System Idle'; wakeSource = 'Power Button'; hibernated = $false; onBattery = $false }
$ns3 = (Format-OutageNotice ([datetime]'2026-10-18 23:49:00') ([datetime]'2026-10-19 00:26:00') 37 'x' $null $sl3) -split "`n"
T 'cross-midnight sleep: wake line carries the date' ($ns3[4] -eq '🔺 Woke: Monday 19 October 2026, 12:20 AM' -and $ns3[3] -eq '🔻 Slept: Sunday 18 October 2026, 11:50 PM')
T 'AC power source wording'                  ($ns3[5] -eq '🔌 Power source at sleep: charger')
T 'reason/wake maps: idle, unknown raw text kept' ((ConvertTo-SleepReason 'System Idle') -eq 'Idle' -and (ConvertTo-SleepReason 'Weird New Reason') -eq 'Weird New Reason' -and (ConvertTo-WakeSource 'Lid Open') -eq 'Lid Open' -and (ConvertTo-SleepReason '') -eq 'Not recorded')
T 'utc parse with 9 fractional digits + LRM chars' ((ConvertFrom-EventUtc ([string][char]0x200E + '2026-10-19T15:51:39.836766200Z')).ToUniversalTime().ToString('HH:mm:ss') -eq '15:51:39')
# ---- Get-SleepWindow with fake Windows events (Get-WinEvent replaced by a function) ----
$script:MockEvents = @()
function New-MockEv($time, $provider, $id, $msg, $acOnline) {
  $o = [pscustomobject]@{ TimeCreated = [datetime]$time; ProviderName = $provider; Id = $id; Message = $msg; Ac = $acOnline }
  $o | Add-Member -MemberType ScriptMethod -Name ToXml -Value { "<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><EventData><Data Name='AcOnline'>$($this.Ac)</Data></EventData></Event>" }
  return $o
}
function Get-WinEvent {
  param($FilterHashtable, $MaxEvents, $ErrorAction)
  $f = $FilterHashtable
  $r = @($script:MockEvents | Where-Object { $_.ProviderName -eq $f.ProviderName -and $_.Id -eq $f.Id -and $_.TimeCreated -ge $f.StartTime -and $_.TimeCreated -le $f.EndTime } | Sort-Object TimeCreated -Descending)
  if ($MaxEvents) { $r = @($r | Select-Object -First $MaxEvents) }
  return $r
}
function U($local) { ([datetime]$local).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffffff') + '00Z' }
$lrm = [string][char]0x200E
function PT1($evTime, $sleepL, $wakeL, $src) { New-MockEv $evTime 'Microsoft-Windows-Power-Troubleshooter' 1 ("The system has returned from a low power state.`r`n`r`nSleep Time: $lrm" + (U $sleepL) + "`r`nWake Time: $lrm" + (U $wakeL) + "`r`nWake Source: $src") $null }
function K42($evTime, $reason) { New-MockEv $evTime 'Microsoft-Windows-Kernel-Power' 42 ("The system is entering sleep.`r`n`r`nSleep Reason: $reason") $null }
function K105($evTime, $ac) { New-MockEv $evTime 'Microsoft-Windows-Kernel-Power' 105 'Power source change.' $ac }
# 1) a simple evening: button/lid, on battery
$script:MockEvents = @((K42 '2026-10-19 18:51:40' 'Button or Lid'), (PT1 '2026-10-19 19:07:14' '2026-10-19 18:51:39' '2026-10-19 19:07:14' 'Power Button'), (K105 '2026-10-19 16:49:43' 'false'), (K105 '2026-10-18 22:58:30' 'false'))
$w = Get-SleepWindow ([datetime]'2026-10-19 18:50:59') ([datetime]'2026-10-19 19:13:14')
T 'SleepWindow evening: window + reason + wake source + battery' ($w -and $w.sleep.ToString('HH:mm:ss') -eq '18:51:40' -and $w.wake.ToString('HH:mm:ss') -eq '19:07:14' -and $w.reason -eq 'Button or Lid' -and $w.wakeSource -eq 'Power Button' -and $w.onBattery -eq $true -and -not $w.hibernated)
# 2) a whole night: Application API sleep then Hibernate after 3 hours, and the final record carries the Hibernate time (the bug that was fixed)
$script:MockEvents = @((K42 '2026-10-19 00:08:52' 'Application API'), (K42 '2026-10-19 03:08:52' 'Hibernate from Sleep - Fixed Timeout'),
  (PT1 '2026-10-19 03:08:53' '2026-10-19 03:08:52' '2026-10-19 03:08:52' 'S4 Doze to Hibernate'), (PT1 '2026-10-19 06:20:53' '2026-10-19 03:08:52' '2026-10-19 06:20:52' 'Unknown'), (K105 '2026-10-18 22:58:30' 'false'))
$w = Get-SleepWindow ([datetime]'2026-10-19 00:07:59') ([datetime]'2026-10-19 06:26:54')
T 'SleepWindow night chain: starts at the ORIGINAL sleep (00:08:52), not the hibernate entry (03:08:52)' ($w -and $w.sleep.ToString('HH:mm:ss') -eq '00:08:52' -and $w.wake.ToString('HH:mm:ss') -eq '06:20:52')
T 'SleepWindow night chain: original reason Application API + hibernated + unknown wake' ($w -and $w.reason -eq 'Application API' -and $w.hibernated -eq $true -and $w.wakeSource -eq 'Unknown')
T 'SleepWindow night chain: real stop = 372 min' ($w -and [Math]::Round(($w.wake - $w.sleep).TotalMinutes) -eq 372)
# 3) an old sleep before the last healthy check by two minutes is not counted
$script:MockEvents = @((K42 '2026-10-19 10:00:00' 'System Idle'), (PT1 '2026-10-19 10:09:00' '2026-10-19 10:00:00' '2026-10-19 10:09:00' 'Power Button'), (K42 '2026-10-19 10:30:00' 'Button or Lid'), (PT1 '2026-10-19 10:40:00' '2026-10-19 10:30:00' '2026-10-19 10:40:00' 'Power Button'))
$w = Get-SleepWindow ([datetime]'2026-10-19 10:29:30') ([datetime]'2026-10-19 10:42:00')
T 'SleepWindow ignores an earlier, unrelated sleep that ended before the outage began' ($w -and $w.sleep.ToString('HH:mm:ss') -eq '10:30:00' -and $w.reason -eq 'Button or Lid')
# 4) no sleep events at all = $null
$script:MockEvents = @()
T 'SleepWindow: no power events -> $null (falls back to gap-based notice)' ($null -eq (Get-SleepWindow ([datetime]'2026-10-19 10:00:00') ([datetime]'2026-10-19 10:20:00')))
# 5) power source: charger / unknown
$script:MockEvents = @((K42 '2026-10-19 18:51:40' 'Application API'), (PT1 '2026-10-19 19:07:14' '2026-10-19 18:51:39' '2026-10-19 19:07:14' 'Power Button'), (K105 '2026-10-19 08:55:36' 'true'))
$w = Get-SleepWindow ([datetime]'2026-10-19 18:50:59') ([datetime]'2026-10-19 19:13:14')
T 'SleepWindow: AC online before sleep -> onBattery=false' ($w -and $w.onBattery -eq $false)
$script:MockEvents = @((K42 '2026-10-19 18:51:40' 'Application API'), (PT1 '2026-10-19 19:07:14' '2026-10-19 18:51:39' '2026-10-19 19:07:14' 'Power Button'))
$w = Get-SleepWindow ([datetime]'2026-10-19 18:50:59') ([datetime]'2026-10-19 19:13:14')
T 'SleepWindow: no power-source event in 7 days -> onBattery=$null (nothing guessed)' ($w -and $null -eq $w.onBattery)
# 6) charger unplug in the same second as the sleep (the 22 Oct case): it must count as "battery" even if the charger event came one second after the sleep event
$script:MockEvents = @((K42 '2026-10-22 11:54:10' 'Button or Lid'), (PT1 '2026-10-22 17:58:38' '2026-10-22 11:54:10' '2026-10-22 17:58:37' 'Unknown'), (K105 '2026-10-22 11:54:11' 'false'), (K105 '2026-10-22 08:55:36' 'true'))
$w = Get-SleepWindow ([datetime]'2026-10-22 11:53:59') ([datetime]'2026-10-22 18:04:38')
T 'SleepWindow: AC-unplug logged 1s AFTER the sleep event -> onBattery=true (was wrongly AC)' ($w -and $w.onBattery -eq $true)
# 7) a power event 20 seconds after the sleep (not the same moment as the sleep) does not change the state
$script:MockEvents = @((K42 '2026-10-22 11:54:10' 'Button or Lid'), (PT1 '2026-10-22 17:58:38' '2026-10-22 11:54:10' '2026-10-22 17:58:37' 'Unknown'), (K105 '2026-10-22 11:54:30' 'true'), (K105 '2026-10-22 11:00:00' 'false'))
$w = Get-SleepWindow ([datetime]'2026-10-22 11:53:59') ([datetime]'2026-10-22 18:04:38')
T 'SleepWindow: a power event 20s after sleep is ignored (still onBattery=true from the earlier event)' ($w -and $w.onBattery -eq $true)
# 8) the normal case: charger connected hours before the sleep and no change = charger
$script:MockEvents = @((K42 '2026-10-22 11:54:10' 'Application API'), (PT1 '2026-10-22 17:58:38' '2026-10-22 11:54:10' '2026-10-22 17:58:37' 'Power Button'), (K105 '2026-10-22 08:55:36' 'true'))
$w = Get-SleepWindow ([datetime]'2026-10-22 11:53:59') ([datetime]'2026-10-22 18:04:38')
T 'SleepWindow: AC online hours before sleep, no later change -> onBattery=false' ($w -and $w.onBattery -eq $false)
# 9) an old sleep event whose wake was before the start of the gap (the 14:25 alert on 22 Nov repeated the 13:48-13:53 sleep): it must be ignored and return $null
$script:MockEvents = @((K42 '2026-11-22 13:48:42' 'Button or Lid'), (PT1 '2026-11-22 13:53:23' '2026-11-22 13:48:42' '2026-11-22 13:53:23' 'Power Button'), (K105 '2026-11-22 13:48:42' 'false'))
T 'SleepWindow: previous outage''s sleep (woke before this gap began) is ignored -> $null' ($null -eq (Get-SleepWindow ([datetime]'2026-11-22 13:53:25') ([datetime]'2026-11-22 14:25:34')))
$w = Get-SleepWindow ([datetime]'2026-11-22 13:32:59') ([datetime]'2026-11-22 13:53:25')
T 'SleepWindow: the same sleep is still reported for the outage it belongs to' ($w -and $w.wake.ToString('HH:mm:ss') -eq '13:53:23' -and $w.sleep.ToString('HH:mm:ss') -eq '13:48:42')
# ---- measured outage facts (23 Nov 2026): no guessed cause ----
$fTo = [datetime]'2026-11-23 21:22:11'; $fLast = [datetime]'2026-11-23 21:18:02'
$f1 = Get-OutageFacts ([datetime]'2026-11-23 10:56:14') $fLast $fTo 0 ''
T 'facts: a process running before the last healthy check = "not restarted" + start time' ($f1[0] -eq 'The server was not restarted (the process has been running since 10:56 AM)')
T 'facts: the number of failed probes is written as a number (even zero)' ($f1[1] -eq 'Failed /health probes recorded in the period: 0')
T 'facts: no Windows event = the absence of an event is stated explicitly' ($f1[2] -eq 'No sleep or charger-unplug event recorded in Windows in the period')
$f2 = Get-OutageFacts ([datetime]'2026-11-23 21:20:00') $fLast $fTo 2 'the charger was unplugged'
T 'facts: a process that started after the last healthy check = "restarted", and with a cause from an event = no absence line, and 2 probes' ($f2.Count -eq 2 -and $f2[0] -eq 'The server was restarted (the current process started 9:20 PM)' -and $f2[1] -match ': 2$')
$f3 = Get-OutageFacts $null $fLast $fTo 0 ''
T 'facts: the process start time was not measured = the start line is removed (no guessing)' ($f3.Count -eq 2 -and $f3[0] -match 'Failed /health probes')
$f4 = Get-OutageFacts ([datetime]'2026-11-22 08:00:00') $fLast $fTo 0 ''
T 'facts: a start on an earlier day is written with the date' ($f4[0] -eq 'The server was not restarted (the process has been running since Sunday 22 November 2026, 8:00 AM)')
$nf = Format-OutageNotice $fLast $fTo 4 '' $null $null $f1
$nfl = $nf -split "`n"
T 'notice+facts: 📌 fact lines without a 💡 and without "crashed"' ((($nf -match '📌 The server was not restarted') -ne $null) -and ($nf -notmatch '💡') -and ($nf -notmatch 'crashed') -and ((@($nfl | Where-Object { $_ -like '📌*' })).Count -eq 3))
T 'notice+facts: the last line is the back-up line, and no probabilistic wording' (($nfl[-1] -eq '✅ Back up and running now.') -and ($nf -notmatch 'maybe') -and ($nf -notmatch 'probably'))
$nh = Format-OutageNotice $fLast $fTo 4 'the charger was unplugged' $null $null $f2
T 'notice+hint+facts: line 💡 for the measured cause followed by 📌' (($nh -match '💡 Reason: the charger was unplugged') -and ($nh -match '📌 The server was restarted'))
Remove-Item function:\Get-WinEvent -ErrorAction SilentlyContinue
$out.Add('--- sample ---'); foreach ($l in $nl) { $out.Add($l) }
$out.Add("RESULT $pass PASS / $fail FAIL")
[IO.File]::WriteAllLines($OutFile, $out, (New-Object Text.UTF8Encoding($false)))
exit $(if ($fail) { 1 } else { 0 })