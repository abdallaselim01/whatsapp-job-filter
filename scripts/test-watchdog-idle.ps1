# Test of Wait-ServerIdle (waiting for a quiet moment before a restart) from watchdog.ps1 with a fake probe and short timeouts. It extracts the function from the idle-wait block only.
param([string]$Target, [string]$OutFile)
$ErrorActionPreference = 'Stop'
$src = [IO.File]::ReadAllText($Target, [Text.Encoding]::UTF8)
$m = [regex]::Match($src, '# --- idle-wait-begin ---[\s\S]*?# --- idle-wait-end ---')
if (-not $m.Success) { throw 'idle-wait block not found' }
$script:logs = New-Object System.Collections.ArrayList
function Log([string]$x) { [void]$script:logs.Add($x) }
Invoke-Expression $m.Value
$fail = 0; $out = @()
function Check([bool]$cond, [string]$msg) { if ($cond) { $script:out += "PASS $msg" } else { $script:out += "FAIL $msg"; $script:fail++ } }
function Seq([int[]]$vals) { $script:q = New-Object System.Collections.Queue; foreach ($v in $vals) { $script:q.Enqueue($v) }; return { if ($script:q.Count -gt 1) { $script:q.Dequeue() } else { $script:q.Peek() } } }

$script:logs.Clear(); $r = Wait-ServerIdle (Seq @(0)) 2000 60 10
Check ($r -eq $true -and $script:logs.Count -eq 0) '1) idle from the start: returns after the stability period with no log'
$script:logs.Clear(); $r = Wait-ServerIdle (Seq @(2, 2, 1, 0)) 3000 60 10
Check ($r -eq $true -and ($script:logs -join '|') -match 'became idle') '2) work in progress then idle: waits until zero and logs'
$script:logs.Clear(); $r = Wait-ServerIdle (Seq @(0, 1, 0)) 3000 60 10
Check ($r -eq $true -and ($script:logs -join '|') -match 'became idle') '3) zero then 1 then zero: the stability period restarts (it does not exit on the first zero)'
$script:logs.Clear(); $t0 = Get-Date; $r = Wait-ServerIdle (Seq @(1)) 150 60 10
Check ($r -eq $false -and ((Get-Date) - $t0).TotalMilliseconds -lt 1500 -and ($script:logs -join '|') -match 'timed out') '4) endless work in progress: exits at the timeout, logs and continues'
$script:logs.Clear(); $r = Wait-ServerIdle { $null } 2000 60 10
Check ($r -eq $true -and ($script:logs -join '|') -match 'does not expose') '5) the server does not expose /inflight (old/down): continues without waiting'
if ($OutFile) { [IO.File]::WriteAllLines($OutFile, $out, [Text.UTF8Encoding]::new($false)) } else { $out }
"RESULT $($out.Count - $fail) PASS / $fail FAIL"
exit $(if ($fail) { 1 } else { 0 })