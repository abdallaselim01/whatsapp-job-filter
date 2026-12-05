# Test of the outage-alert queue (Step-PendingNotices / Read-PendingFromState) from watchdog.ps1: oldest first and no alert is lost. It extracts the pending block only.
param([string]$Target, [string]$OutFile)
$ErrorActionPreference = 'Stop'
$src = [IO.File]::ReadAllText($Target, [Text.Encoding]::UTF8)
$m = [regex]::Match($src, '# --- pending-begin ---[\s\S]*?# --- pending-end ---')
if (-not $m.Success) { throw 'pending block not found' }
$script:logs = New-Object System.Collections.ArrayList
function Log([string]$x) { [void]$script:logs.Add($x) }
Invoke-Expression $m.Value
$fail = 0; $out = @()
function Check([bool]$cond, [string]$msg) { if ($cond) { $script:out += "PASS $msg" } else { $script:out += "FAIL $msg"; $script:fail++ } }
function N($text, $since) { @{ text = $text; since = $since } }
$now = [datetime]'2026-11-23 22:00:00'
$sent = New-Object System.Collections.ArrayList
$ok = { param($t) [void]$sent.Add($t); $true }
$no = { param($t) [void]$sent.Add($t); $false }

$r = Step-PendingNotices @() $now 6 $ok
Check ($r.Count -eq 0 -and $sent.Count -eq 0) '1) empty queue: no sending and no effect'
$r = Step-PendingNotices $null $now 6 $ok
Check ($r.Count -eq 0 -and $sent.Count -eq 0) '1b) $null instead of a queue: no sending and no error'
$sent.Clear(); $r = Step-PendingNotices @((N 'A' '2026-11-23T21:18:00'), (N 'B' '2026-11-23T21:22:00')) $now 6 $ok
Check ($r.Count -eq 0 -and ($sent -join ',') -eq 'A,B') '2) two alerts and sending works: oldest first and the queue empties'
$sent.Clear(); $script:logs.Clear(); $r = Step-PendingNotices @((N 'A' '2026-11-23T21:18:00'), (N 'B' '2026-11-23T21:22:00')) $now 6 $no
Check ($r.Count -eq 2 -and $r[0].text -eq 'A' -and $r[1].text -eq 'B' -and $sent.Count -eq 1) '3) Telegram down: both alerts remain in the same order and only one send attempt per cycle (the 21:18 and 21:22 case: the second does not erase the first)'
$sent.Clear(); $n0 = 0; $seq = { param($t) [void]$sent.Add($t); $script:n0++; $script:n0 -eq 1 }
$r = Step-PendingNotices @((N 'A' '2026-11-23T21:18:00'), (N 'B' '2026-11-23T21:22:00'), (N 'C' '2026-11-23T21:30:00')) $now 6 $seq
Check ($r.Count -eq 2 -and $r[0].text -eq 'B' -and $r[1].text -eq 'C' -and ($sent -join ',') -eq 'A,B') '4) the first was sent and the second failed: the second and third remain, and no attempt on the third in the same cycle'
$sent.Clear(); $script:logs.Clear(); $r = Step-PendingNotices @((N 'OLD' '2026-11-23T10:00:00'), (N 'NEW' '2026-11-23T21:50:00')) $now 6 $ok
Check ($r.Count -eq 0 -and ($sent -join ',') -eq 'NEW' -and ($script:logs -join '|') -match 'removed') '5) an alert older than the limit: removed and recorded in the log (does not vanish silently) and the new one is sent'
$sent.Clear(); $r = Step-PendingNotices @((N 'OLD' '2026-11-23T10:00:00'), (N 'NEW' '2026-11-23T21:50:00')) $now 6 $no
Check ($r.Count -eq 1 -and $r[0].text -eq 'NEW') '6) an expired old one + a new one and sending fails: only the new one remains'
$sent.Clear(); $r = Step-PendingNotices @((N 'EDGE' '2026-11-23T16:00:00')) $now 6 $no
Check ($r.Count -eq 1) '6b) its age is exactly the limit (6 hours): it remains (the limit is exceeded only if it is older)'
$json = (@{ pending = @((N 'X' '2026-11-23T21:50:00')) } | ConvertTo-Json -Compress -Depth 5)
$q = Read-PendingFromState ($json | ConvertFrom-Json)
Check ($json -match '"pending":\[' -and $q.Count -eq 1 -and $q[0].text -eq 'X' -and $q[0].since -eq '2026-11-23T21:50:00') '7) a single item is saved as a list in JSON and read correctly'
$json2 = (@{ pending = @((N 'P' '2026-11-23T21:18:00'), (N 'Q' '2026-11-23T21:22:00')) } | ConvertTo-Json -Compress -Depth 5)
$q2 = Read-PendingFromState ($json2 | ConvertFrom-Json)
$sent.Clear(); $r = Step-PendingNotices $q2 $now 6 $ok
Check ($q2.Count -eq 2 -and ($sent -join ',') -eq 'P,Q' -and $r.Count -eq 0) '8) two items after reading JSON (PSCustomObject): sending in order works'
$legacy = '{"lastOk":"x","fails":0,"pendingNotice":"OLDTXT","pendingSince":"2026-11-23T21:18:00"}' | ConvertFrom-Json
$ql = Read-PendingFromState $legacy
Check ($ql.Count -eq 1 -and $ql[0].text -eq 'OLDTXT' -and $ql[0].since -eq '2026-11-23T21:18:00') '9) the old state file (a single alert): converted into a queue item without being lost'
$qe = Read-PendingFromState ('{"lastOk":"x","fails":0,"pending":[],"pendingNotice":null}' | ConvertFrom-Json)
Check ($qe.Count -eq 0 -and (Read-PendingFromState $null).Count -eq 0) '10) an empty queue or incomplete state: an empty list'
Check (($src -notmatch '\$state\.pendingNotice\s*=') -and ($src -match 'Step-PendingNotices \$state\.pending') -and ($src -match "\`$state\.pending = @\(\`$state\.pending\) \+ @\(@\{ text =")) '11) the main code adds to the queue instead of overwriting a single field, and sends from the queue'
if ($OutFile) { [IO.File]::WriteAllLines($OutFile, $out, [Text.UTF8Encoding]::new($false)) } else { $out }
"RESULT $($out.Count - $fail) PASS / $fail FAIL"
exit $(if ($fail) { 1 } else { 0 })