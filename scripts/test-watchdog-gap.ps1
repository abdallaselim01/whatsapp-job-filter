# Test of Test-WatchdogGapOnly (distinguishing a monitor gap from a server outage) from watchdog.ps1. It extracts the function from the gap-classify block only.
param([string]$Target, [string]$OutFile)
$ErrorActionPreference = 'Stop'
$src = [IO.File]::ReadAllText($Target, [Text.Encoding]::UTF8)
$m = [regex]::Match($src, '# --- gap-classify-begin ---[\s\S]*?# --- gap-classify-end ---')
if (-not $m.Success) { throw 'gap-classify block not found' }
Invoke-Expression $m.Value
$fail = 0; $out = @()
function Check([bool]$cond, [string]$msg) { if ($cond) { $script:out += "PASS $msg" } else { $script:out += "FAIL $msg"; $script:fail++ } }
$sleep = @{ sleep = (Get-Date); wake = (Get-Date) }
Check ((Test-WatchdogGapOnly $null $true @{ received = 4 }) -eq $true) '1) no sleep + the server continued + it received messages: a monitor-only gap'
Check ((Test-WatchdogGapOnly $sleep $true @{ received = 4 }) -eq $false) '2) a recorded laptop sleep: a real outage (reported as is)'
Check ((Test-WatchdogGapOnly $null $false @{ received = 4 }) -eq $false) '3) the server was restarted in the period: a real outage'
Check ((Test-WatchdogGapOnly $null $true @{ received = 0 }) -eq $false) '4) it received no message at all: no evidence that it was running, an outage'
Check ((Test-WatchdogGapOnly $null $true $null) -eq $false) '5) the stats are not available: no evidence, an outage'
if ($OutFile) { [IO.File]::WriteAllLines($OutFile, $out, [Text.UTF8Encoding]::new($false)) } else { $out }
"RESULT $($out.Count - $fail) PASS / $fail FAIL"
exit $(if ($fail) { 1 } else { 0 })