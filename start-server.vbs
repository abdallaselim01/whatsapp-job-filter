' Silent launcher: runs the job-filter watchdog (health-driven supervisor) with NO window.
' The watchdog starts the server if it is not running, restarts it if it hangs, and logs outages.
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh  = CreateObject("WScript.Shell")
root = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = root
sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & root & "\scripts\watchdog.ps1""", 0, False