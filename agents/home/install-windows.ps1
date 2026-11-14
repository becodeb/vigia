# Installs the vigia home agent for the current user (no admin needed).
# Usage: powershell -ExecutionPolicy Bypass -File install-windows.ps1 -Url https://vigia.example.com -Token XXX -PiLanIp 192.168.1.37
param(
    [Parameter(Mandatory = $true)][string]$Url,
    [Parameter(Mandatory = $true)][string]$Token,
    [string]$PiLanIp = '192.168.1.37'
)
$ErrorActionPreference = 'Stop'

$dir = Join-Path $env:LOCALAPPDATA 'vigia'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
Copy-Item -Force (Join-Path $PSScriptRoot 'vigia-home.ps1') (Join-Path $dir 'vigia-home.ps1')
@{ url = $Url; token = $Token; piLanIp = $PiLanIp } | ConvertTo-Json | Set-Content -Encoding UTF8 -Path (Join-Path $dir 'config.json')

$script = Join-Path $dir 'vigia-home.ps1'
# conhost --headless keeps the console from flashing every 5 minutes (-WindowStyle Hidden alone still flashes).
$action = New-ScheduledTaskAction -Execute 'conhost.exe' `
    -Argument "--headless powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$script`""
$every5 = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
# $env:USERDOMAIN is "WORKGROUP" in SSH sessions: use the real account name.
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$logon = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -Hidden -ExecutionTimeLimit (New-TimeSpan -Minutes 2) -MultipleInstances IgnoreNew

$desc = 'vigia home agent: reports whether this PC can reach the Raspberry Pi'
try {
    # S4U: runs even when nobody is logged on, needs no stored password, never shows a window (needs admin).
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType S4U -RunLevel Limited
    Register-ScheduledTask -TaskName 'vigia-home' -Action $action -Trigger @($every5, $logon) -Settings $settings `
        -Principal $principal -Description $desc -Force | Out-Null
    Write-Host 'Registered to run whether or not you are logged on.'
} catch {
    $logon = New-ScheduledTaskTrigger -AtLogOn -User $user
    Register-ScheduledTask -TaskName 'vigia-home' -Action $action -Trigger @($every5, $logon) -Settings $settings `
        -Description $desc -Force | Out-Null
    Write-Host 'Registered to run only while you are logged on (run as admin for always-on).'
}
Start-ScheduledTask -TaskName 'vigia-home'

Write-Host "vigia-home installed in $dir and scheduled every 5 minutes (also at startup)."
Write-Host 'To remove it: Unregister-ScheduledTask -TaskName vigia-home -Confirm:$false; Remove-Item -Recurse $env:LOCALAPPDATA\vigia'
