# Non-billing preflight. Never display provider account output.
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Run on the target Windows desktop.' }
[Environment]::OSVersion.Version
foreach ($tool in 'codex','claude','node','git','rustc','cargo','docker') {
    $found = Get-Command $tool -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $path = $found.Source
    if (!$path) {
        foreach ($base in "$HOME\.local\bin","$env:APPDATA\npm","$env:LOCALAPPDATA\Programs\$tool","$HOME\.cargo\bin","$env:ProgramFiles\Docker\Docker\resources\bin") {
            foreach ($ext in 'exe','cmd') {
                $candidate = Join-Path $base "$tool.$ext"
                if (Test-Path -LiteralPath $candidate -PathType Leaf) { $path=$candidate; break }
            }
            if ($path) { break }
        }
    }
    if (!$path) { Write-Warning "$tool missing"; continue }
    Write-Output "$tool $path"
    & $path --version
    if ($tool -eq 'codex') { & $path login status *> $null; Write-Output "Login status exit $LASTEXITCODE"; & $path exec --help }
    if ($tool -eq 'claude') { & $path auth status *> $null; Write-Output "Auth status exit $LASTEXITCODE"; & $path --help }
    if ($tool -eq 'docker') { & $path info --format '{{.OSType}} {{.ServerVersion}}' }
}
