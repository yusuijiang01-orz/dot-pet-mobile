$ErrorActionPreference = "Stop"
$managerDir = $PSScriptRoot
$electron = Join-Path $managerDir "node_modules\electron\dist\electron.exe"
if (-not (Test-Path -LiteralPath $electron)) { throw "Electron not found. Run npm install in $managerDir first." }
Start-Process -FilePath $electron -ArgumentList @("`"$managerDir`"") -WorkingDirectory $managerDir -WindowStyle Hidden
