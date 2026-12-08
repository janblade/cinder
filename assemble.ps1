# Puts the built app in <Basalt>\app. Node and the agent Harness come from the installed Strata (same version, same licences).
param([Parameter(Mandatory)][string]$Basalt, [Parameter(Mandatory)][string]$Strata)  # Strata: the installed app's folder (holds node and harness)
$ErrorActionPreference = 'Stop'
$app = Join-Path $Basalt 'app'; $src = Join-Path $PSScriptRoot 'app'
if (-not (Test-Path (Join-Path $Basalt 'basalt_config.json'))) { throw "$Basalt has no basalt_config.json" }
if (Get-Process Cinder -ErrorAction SilentlyContinue) { throw 'Close Cinder first.' }
New-Item -ItemType Directory -Force $app | Out-Null
Copy-Item (Join-Path $PSScriptRoot 'target\release\strata-desktop.exe') (Join-Path $app 'Cinder.exe') -Force
Copy-Item (Join-Path $PSScriptRoot 'LICENSE') (Join-Path $app 'LICENSE-Strata.txt') -Force
foreach ($pair in @(@("$src\host\dist", 'host\dist'), @("$src\host\server", 'host\server'), @("$Strata\node", 'node'), @("$Strata\harness", 'harness'), @("$PSScriptRoot\notices", 'notices'))) {
  robocopy $pair[0] (Join-Path $app $pair[1]) /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "copy failed: $($pair[0])" }
}
Copy-Item "$src\host\package.json" "$app\host\package.json" -Force
"assembled $app"; exit 0
