# Install, upgrade and uninstall check for Spectra's Windows installers (master brief §37).
# Usage: verify-install-windows.ps1 -OldMsi a.msi -NewMsi b.msi -OldSetup a-setup.exe -NewSetup b-setup.exe
# Run on a disposable Windows machine (a CI runner): it installs and removes Spectra.
# The MSI installs for all users and the NSIS setup for the current user; each is checked in turn.
param(
    [Parameter(Mandatory)] [string] $OldMsi,
    [Parameter(Mandatory)] [string] $NewMsi,
    [Parameter(Mandatory)] [string] $OldSetup,
    [Parameter(Mandatory)] [string] $NewSetup,
    [string] $OldVersion = '0.1.0',
    [string] $NewVersion = '0.1.1'
)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Run on Windows.' }
$uninstallKeys = @(
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
function Entries {
    @(Get-ItemProperty -Path $uninstallKeys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -eq 'Spectra' })
}
function Step($text) { Write-Output "== $text" }
function Run($file, [string[]] $arguments) {
    $p = Start-Process -FilePath $file -ArgumentList $arguments -Wait -PassThru
    if ($p.ExitCode -ne 0) { throw "$file $arguments exited $($p.ExitCode)" }
}
function WaitFor([scriptblock] $condition, [string] $what) {
    $deadline = [DateTime]::UtcNow.AddSeconds(90)
    while (-not (& $condition)) {
        if ([DateTime]::UtcNow -gt $deadline) { throw "Timed out waiting for: $what" }
        Start-Sleep -Milliseconds 500
    }
}
function Launch($exe) {
    $process = Start-Process -FilePath $exe -PassThru
    try {
        $deadline = [DateTime]::UtcNow.AddSeconds(60)
        do {
            $process.Refresh()
            if ($process.HasExited) { throw "Installed Spectra exited before showing a window (exit $($process.ExitCode))" }
            if ($process.MainWindowHandle -ne 0 -and $process.MainWindowTitle -eq 'Spectra') { Write-Output 'window shown'; return }
            Start-Sleep -Milliseconds 250
        } while ([DateTime]::UtcNow -lt $deadline)
        throw 'Installed Spectra did not show its main window'
    } finally {
        $process.Refresh()
        if (!$process.HasExited) { Stop-Process -Id $process.Id; $process.WaitForExit(10000) | Out-Null }
    }
}
function CheckInstalled($exe, $version) {
    $entries = Entries
    if ($entries.Count -ne 1) { throw "Expected one Spectra uninstall entry, found $($entries.Count)" }
    if ($entries[0].DisplayVersion -notlike "$version*") { throw "Uninstall entry version is '$($entries[0].DisplayVersion)', expected $version" }
    if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw "$exe missing" }
    $fileVersion = (Get-Item -LiteralPath $exe).VersionInfo.ProductVersion
    if ($fileVersion -notlike "$version*") { throw "$exe reports version '$fileVersion', expected $version" }
    Write-Output "installed $version at $exe"
}

if ((Entries).Count -ne 0) { throw 'Spectra is already installed; use a clean machine.' }
$data = Join-Path $env:LOCALAPPDATA 'dev.spectra.desktop'
New-Item -ItemType Directory -Force -Path $data | Out-Null
Set-Content -LiteralPath (Join-Path $data 'user-file') -Value 'keep'
function CheckData { if ((Get-Content -LiteralPath (Join-Path $data 'user-file')) -ne 'keep') { throw 'User data changed' } }

# --- MSI (per machine) ---
$msiExe = Join-Path $env:ProgramFiles 'Spectra\spectra.exe'
Step "MSI install $OldVersion"
Run 'msiexec.exe' @('/i', "`"$((Resolve-Path $OldMsi).Path)`"", '/qn', '/norestart')
CheckInstalled $msiExe $OldVersion
Launch $msiExe
$before = (Get-FileHash -LiteralPath $msiExe).Hash
Step "MSI upgrade to $NewVersion"
Run 'msiexec.exe' @('/i', "`"$((Resolve-Path $NewMsi).Path)`"", '/qn', '/norestart')
CheckInstalled $msiExe $NewVersion
if ((Get-FileHash -LiteralPath $msiExe).Hash -eq $before) { throw 'The binary did not change on upgrade' }
CheckData
Launch $msiExe
Step 'MSI uninstall'
Run 'msiexec.exe' @('/x', "`"$((Resolve-Path $NewMsi).Path)`"", '/qn', '/norestart')
if ((Entries).Count -ne 0) { throw 'Uninstall entry left behind' }
if (Test-Path -LiteralPath $msiExe) { throw "$msiExe left behind" }
CheckData

# --- NSIS (current user) ---
$nsisDir = Join-Path $env:LOCALAPPDATA 'Spectra'
$nsisExe = Join-Path $nsisDir 'spectra.exe'
Step "NSIS install $OldVersion"
Run (Resolve-Path $OldSetup).Path @('/S')
WaitFor { (Entries).Count -eq 1 -and (Test-Path -LiteralPath $nsisExe) } 'NSIS install'
CheckInstalled $nsisExe $OldVersion
Launch $nsisExe
$before = (Get-FileHash -LiteralPath $nsisExe).Hash
Step "NSIS upgrade to $NewVersion"
Run (Resolve-Path $NewSetup).Path @('/S')
WaitFor { ((Entries) | Select-Object -First 1).DisplayVersion -like "$NewVersion*" } 'NSIS upgrade'
CheckInstalled $nsisExe $NewVersion
if ((Get-FileHash -LiteralPath $nsisExe).Hash -eq $before) { throw 'The binary did not change on upgrade' }
CheckData
Launch $nsisExe
Step 'NSIS uninstall'
$uninstaller = Join-Path $nsisDir 'uninstall.exe'
if (-not (Test-Path -LiteralPath $uninstaller)) { throw "$uninstaller missing" }
Run $uninstaller @('/S')
# The NSIS uninstaller copies itself elsewhere and returns at once.
WaitFor { (Entries).Count -eq 0 -and -not (Test-Path -LiteralPath $nsisExe) } 'NSIS uninstall'
CheckData
Write-Output 'User data kept (the installers do not remove per-user data in silent mode).'
Write-Output 'WINDOWS_PACKAGE_OK'
