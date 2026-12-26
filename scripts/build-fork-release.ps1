param(
  [string]$OutDir = ""
)

$ErrorActionPreference = "Stop"

function Invoke-Checked {
  param(
    [Parameter(Mandatory = $true)][string]$Label,
    [Parameter(Mandatory = $true)][scriptblock]$Action
  )
  Write-Host "==> $Label" -ForegroundColor Cyan
  $global:LASTEXITCODE = 0
  & $Action
  if ($LASTEXITCODE -ne 0) {
    throw "$Label failed with exit code $LASTEXITCODE"
  }
}

function Resolve-ApkSigner {
  param(
    [Parameter(Mandatory = $true)][string]$LocalPropsPath
  )

  $cmd = Get-Command apksigner.bat, apksigner -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd) {
    return $cmd.Source
  }

  $candidates = @()
  if ($env:ANDROID_HOME) { $candidates += $env:ANDROID_HOME }
  if ($env:ANDROID_SDK_ROOT) { $candidates += $env:ANDROID_SDK_ROOT }
  if (Test-Path -LiteralPath $LocalPropsPath) {
    $sdkLine = Get-Content -LiteralPath $LocalPropsPath | Where-Object { $_ -match '^\s*sdk\.dir\s*=' } | Select-Object -First 1
    if ($sdkLine) {
      $rawDir = ($sdkLine -replace '^\s*sdk\.dir\s*=\s*', '').Trim()
      $unescaped = $rawDir.Replace('\:', ':').Replace('\\', '\')
      if ($unescaped) { $candidates += $unescaped }
    }
  }
  if ($env:LOCALAPPDATA) {
    $candidates += (Join-Path $env:LOCALAPPDATA "Android\Sdk")
  }

  foreach ($sdk in ($candidates | Select-Object -Unique)) {
    $btDir = Join-Path $sdk "build-tools"
    if (-not (Test-Path -LiteralPath $btDir)) { continue }
    $verDirs = Get-ChildItem -LiteralPath $btDir -Directory -ErrorAction SilentlyContinue |
      ForEach-Object {
        $parsed = $null
        if ([version]::TryParse($_.Name, [ref]$parsed)) {
          [pscustomobject]@{ Version = $parsed; Path = $_.FullName }
        }
      } |
      Sort-Object -Property Version -Descending
    foreach ($vd in $verDirs) {
      foreach ($name in @("apksigner.bat", "apksigner")) {
        $candidate = Join-Path $vd.Path $name
        if (Test-Path -LiteralPath $candidate) {
          return $candidate
        }
      }
    }
  }

  throw "apksigner not found. Install Android SDK Build-Tools and set ANDROID_HOME/ANDROID_SDK_ROOT or sdk.dir in frontend/android/local.properties."
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$frontendDir = Join-Path $repoRoot "frontend"
$androidDir = Join-Path $frontendDir "android"
$pkgPath = Join-Path $frontendDir "package.json"
$buildGradlePath = Join-Path $androidDir "app\build.gradle"
$keystorePropsPath = Join-Path $androidDir "keystore.properties"
$localPropsPath = Join-Path $androidDir "local.properties"
$releaseApkDir = Join-Path $androidDir "app\build\outputs\apk\sideload\release"

if ([string]::IsNullOrWhiteSpace($OutDir)) {
  $resolvedOutDir = $releaseApkDir
} elseif ([System.IO.Path]::IsPathRooted($OutDir)) {
  $resolvedOutDir = $OutDir
} else {
  $resolvedOutDir = [System.IO.Path]::GetFullPath((Join-Path (Get-Location).Path $OutDir))
}

# Stage 1 - Pre-flight & version checks
Write-Host "==> Pre-flight & version checks" -ForegroundColor Cyan

if (-not (Test-Path -LiteralPath $keystorePropsPath)) {
  throw "Missing $keystorePropsPath. Create this gitignored file with storeFile, storePassword, keyAlias (and optional keyPassword)."
}

$apksigner = Resolve-ApkSigner -LocalPropsPath $localPropsPath
Write-Host "    apksigner: $apksigner"

$pkgJson = Get-Content -LiteralPath $pkgPath -Raw | ConvertFrom-Json
$pkgVer = [string]$pkgJson.version
if ([string]::IsNullOrWhiteSpace($pkgVer)) {
  throw "Missing version in $pkgPath"
}

$gradleText = Get-Content -LiteralPath $buildGradlePath -Raw
$verNameMatch = [regex]::Match($gradleText, 'versionName\s+"([^"]+)"')
$verCodeMatch = [regex]::Match($gradleText, 'versionCode\s+(\d+)')
if (-not $verNameMatch.Success -or -not $verCodeMatch.Success) {
  throw "Could not parse versionName and versionCode from $buildGradlePath"
}
$gradleVerName = $verNameMatch.Groups[1].Value
$gradleVerCode = [int]$verCodeMatch.Groups[1].Value

if ($pkgVer -ne $gradleVerName) {
  throw "Version mismatch: frontend/package.json says '$pkgVer', build.gradle versionName says '$gradleVerName'."
}

$global:LASTEXITCODE = 0
$tags = @(git -C $repoRoot tag -l "v*" --sort=-v:refname)
if ($LASTEXITCODE -ne 0) {
  throw "git tag lookup failed with exit code $LASTEXITCODE"
}
$latestTag = $tags | ForEach-Object { $_.Trim() } | Where-Object { $_ } | Select-Object -First 1
if (-not $latestTag) {
  throw "No existing v* git tag found to compare versionCode against."
}

$global:LASTEXITCODE = 0
$tagGradleLines = @(git -C $repoRoot show "${latestTag}:frontend/android/app/build.gradle")
if ($LASTEXITCODE -ne 0) {
  throw "git show ${latestTag}:frontend/android/app/build.gradle failed with exit code $LASTEXITCODE"
}
$tagGradleText = $tagGradleLines -join "`n"
$tagVerCodeMatch = [regex]::Match($tagGradleText, 'versionCode\s+(\d+)')
if (-not $tagVerCodeMatch.Success) {
  throw "Could not parse versionCode from build.gradle at tag $latestTag"
}
$tagVerCode = [int]$tagVerCodeMatch.Groups[1].Value

if ($gradleVerCode -le $tagVerCode) {
  throw "versionCode ($gradleVerCode) must be strictly greater than $latestTag ($tagVerCode)."
}

Write-Host "    version: $pkgVer (versionCode $gradleVerCode > $latestTag's $tagVerCode)"

# Stage 2 - Manual mobile build sequence
Push-Location $frontendDir
try {
  $env:VITE_MOBILE = "1"
  Invoke-Checked "vite build" { npx.cmd vite build }
  Invoke-Checked "check-season-clock" { node scripts/check-season-clock.mjs dist }
  Invoke-Checked "stage-media" { node ../scripts/catalogue/stage-media.mjs dist }
  Invoke-Checked "cap sync" { npx.cmd cap sync }
  Invoke-Checked "check-mobile-bundle" { node scripts/check-mobile-bundle.mjs }
} finally {
  Remove-Item Env:VITE_MOBILE -ErrorAction SilentlyContinue
  Pop-Location
}

# Stage 3 - Gradle release build, signature verify, rename & checksums
Push-Location $androidDir
try {
  Invoke-Checked "gradlew assembleSideloadRelease" { .\gradlew.bat --no-daemon assembleSideloadRelease }
} finally {
  Pop-Location
}

$builtApk = Join-Path $releaseApkDir "app-sideload-release.apk"
if (-not (Test-Path -LiteralPath $builtApk)) {
  $unsignedApk = Join-Path $releaseApkDir "app-sideload-release-unsigned.apk"
  if (Test-Path -LiteralPath $unsignedApk) {
    throw "Expected signed APK at $builtApk, but only unsigned APK was produced ($unsignedApk). Check frontend/android/keystore.properties."
  }
  throw "Signed release APK not found at $builtApk"
}

Invoke-Checked "apksigner verify -v" { & $apksigner verify -v $builtApk }

New-Item -ItemType Directory -Force -Path $resolvedOutDir | Out-Null
$apkName = "openGym-$pkgVer.apk"
$finalApk = Join-Path $resolvedOutDir $apkName
Move-Item -LiteralPath $builtApk -Destination $finalApk -Force

$hash = (Get-FileHash -LiteralPath $finalApk -Algorithm SHA256).Hash.ToLowerInvariant()
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$line = "$hash  $apkName`n"
$shaFile = Join-Path $resolvedOutDir "$apkName.sha256"
$sumsFile = Join-Path $resolvedOutDir "SHA256SUMS"
[System.IO.File]::WriteAllText($shaFile, $line, $utf8NoBom)
[System.IO.File]::WriteAllText($sumsFile, $line, $utf8NoBom)

Write-Host "Release build complete:" -ForegroundColor Green
Write-Host "  APK:        $finalApk"
Write-Host "  SHA-256:    $hash"
Write-Host "  Checksum:   $shaFile"
Write-Host "  SHA256SUMS: $sumsFile"
