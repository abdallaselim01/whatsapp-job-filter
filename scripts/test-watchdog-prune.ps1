param([string]$Target)
$ErrorActionPreference = 'Stop'
$text = [IO.File]::ReadAllText($Target)
$m = [regex]::Match($text, '(?s)function Remove-OldRotations.*?\r?\n\}\r?\n')
if (-not $m.Success) { Write-Output 'FAIL function not found'; exit 1 }
$script:logged = @(); function Log($x) { $script:logged += $x }
Invoke-Expression $m.Value
$dir = Join-Path (Join-Path (Split-Path $PSScriptRoot -Parent) 'test-tmp') ('wdprune_' + [guid]::NewGuid().ToString('N')); New-Item -ItemType Directory $dir | Out-Null
$file = Join-Path $dir 'server.out.log'
foreach ($s in '20261101-0900','20261102-0900','20261103-0900','20261104-0900','20261105-0900') { Set-Content "$file.$s" 'x' }
Set-Content $file 'live'; Set-Content "$file.notes" 'n'
Remove-OldRotations $file 3
$left = (Get-ChildItem $dir -File).Name -join ','
$gone = -not (Test-Path "$file.20261101-0900") -and -not (Test-Path "$file.20261102-0900")
$kept = (Test-Path "$file.20261103-0900") -and (Test-Path "$file.20261104-0900") -and (Test-Path "$file.20261105-0900") -and (Test-Path $file) -and (Test-Path "$file.notes")
$pass = 0; $fail = 0
if ($gone) { $pass++; 'PASS 1) the oldest 2 were removed from their place (to the Recycle Bin or _old_rotations)' } else { $fail++; 'FAIL 1) the oldest are still there' }
if ($kept) { $pass++; 'PASS 2) the newest 3, the live file and the other files are intact' } else { $fail++; "FAIL 2) $left" }
if ($script:logged.Count -eq 1) { $pass++; 'PASS 3) one log line with the result: ' + $script:logged[0] } else { $fail++; 'FAIL 3) log' }
# scratch inside test-tmp: deploy.ps1 moves it to the Recycle Bin (no permanent delete)
"RESULT $pass PASS / $fail FAIL"; if ($fail) { exit 1 }