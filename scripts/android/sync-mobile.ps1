$ErrorActionPreference = "Stop"
Push-Location (Join-Path $PSScriptRoot "..\..\frontend")
try {
  $env:VITE_MOBILE = "1"
  npx.cmd vite build; if ($LASTEXITCODE -ne 0) { throw "vite build failed" }
  node scripts/check-season-clock.mjs dist; if ($LASTEXITCODE -ne 0) { throw "season clock failed" }
  node ../scripts/catalogue/stage-media.mjs dist; if ($LASTEXITCODE -ne 0) { throw "stage-media failed" }
  npx.cmd cap sync; if ($LASTEXITCODE -ne 0) { throw "cap sync failed" }
  node scripts/check-mobile-bundle.mjs; if ($LASTEXITCODE -ne 0) { throw "bundle check failed" }
  Write-Host "Mobile sync complete." -ForegroundColor Green
} finally {
  Remove-Item Env:VITE_MOBILE -ErrorAction SilentlyContinue
  Pop-Location
}
