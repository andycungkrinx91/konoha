# Konoha Cross-Platform Installer (Windows PowerShell)
# Configures resilient fetch timeouts, single-stream concurrency, and
# ONNXRUNTIME_NODE_INSTALL=skip so `konoha-mcp` never triggers NuGet CUDA downloads.
$ErrorActionPreference = 'Stop'

$PkgSpec = if ($env:KONOHA_PKG_SPEC) { $env:KONOHA_PKG_SPEC } else { 'konoha-mcp@latest' }
$FetchTimeoutMs = if ($env:KONOHA_FETCH_TIMEOUT_MS) { $env:KONOHA_FETCH_TIMEOUT_MS } else { '3600000' }
$SkipInit = if ($env:KONOHA_SKIP_INIT) { $env:KONOHA_SKIP_INIT } else { '0' }

$env:npm_config_fetch_timeout = $FetchTimeoutMs
$env:npm_config_fetch_retries = '5'
$env:npm_config_fetch_retry_mintimeout = '10000'
$env:npm_config_fetch_retry_maxtimeout = '120000'
$env:npm_config_maxsockets = '1'
$env:npm_config_network_concurrency = '1'
$env:pnpm_config_fetch_timeout = $FetchTimeoutMs
$env:pnpm_config_fetch_retries = '5'
$env:pnpm_config_fetch_retry_mintimeout = '10000'
$env:pnpm_config_fetch_retry_maxtimeout = '120000'
$env:pnpm_config_network_concurrency = '1'
$env:ONNXRUNTIME_NODE_INSTALL = 'skip'
$env:npm_config_onnxruntime_node_install = 'skip'
$env:ONNXRUNTIME_NODE_INSTALL_CUDA = 'skip'
$env:npm_config_onnxruntime_node_install_cuda = 'skip'

$Pm = if ($env:KONOHA_PM) { $env:KONOHA_PM } elseif (Get-Command npm -ErrorAction SilentlyContinue) { 'npm' } elseif (Get-Command pnpm -ErrorAction SilentlyContinue) { 'pnpm' } else { '' }
if (-not $Pm) {
  throw 'Neither npm nor pnpm was found on PATH. Install Node.js >= 24 first.'
}

function Invoke-WithScopedPnpmPath {
  param([Parameter(Mandatory = $true)][scriptblock]$Action)

  $savedPath = $env:PATH
  if ($env:PNPM_HOME) {
    $pnpmBin = Join-Path $env:PNPM_HOME 'bin'
    $sep = [System.IO.Path]::PathSeparator
    $env:PATH = "$pnpmBin$sep$($env:PNPM_HOME)$sep$savedPath"
  }
  try {
    & $Action
  } finally {
    $env:PATH = $savedPath
  }
}

function Resolve-KonohaInstalledPkgRoot {
  param([Parameter(Mandatory = $true)][string]$PackageManager)

  $pmRootRaw = $null
  $pmExit = 1
  $prevErrPref = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    if ($PackageManager -eq 'pnpm') {
      $pmRootRaw = Invoke-WithScopedPnpmPath { & pnpm root -g 2>$null }
      $pmExit = $LASTEXITCODE
    } else {
      $pmRootRaw = & npm root -g 2>$null
      $pmExit = $LASTEXITCODE
    }
  } finally {
    $ErrorActionPreference = $prevErrPref
  }

  if ($pmExit -ne 0) {
    return $null
  }

  $pmRoot = ($pmRootRaw | ForEach-Object { "$_".Trim() } | Where-Object { $_ } | Select-Object -Last 1)
  if (-not $pmRoot -or -not (Test-Path -LiteralPath $pmRoot)) {
    return $null
  }

  $flatCandidate = Join-Path $pmRoot 'konoha-mcp'
  if (Test-Path -LiteralPath (Join-Path $flatCandidate 'package.json')) {
    return $flatCandidate
  }

  if ($PackageManager -eq 'pnpm') {
    $best = Get-ChildItem -LiteralPath $pmRoot -Directory -ErrorAction SilentlyContinue |
      Sort-Object LastWriteTimeUtc -Descending |
      ForEach-Object {
        $candidate = Join-Path (Join-Path $_.FullName 'node_modules') 'konoha-mcp'
        if (Test-Path -LiteralPath (Join-Path $candidate 'package.json')) {
          $candidate
        }
      } |
      Select-Object -First 1
    if ($best) {
      return $best
    }
  }

  return $null
}

Write-Host "[konoha-install] Installing with ONNXRUNTIME_NODE_INSTALL=skip (package manager: $Pm, target: $PkgSpec)"
if ($Pm -eq 'pnpm') {
  if (-not $env:CI) { $env:CI = 'true' }
  $PnpmExtra = @()
  $PnpmMajor = 0
  Invoke-WithScopedPnpmPath {
    try {
      $PnpmVer = (& pnpm --version 2>$null | Select-Object -First 1)
      if ($PnpmVer -match '^(\d+)\.') { $PnpmMajor = [int]$Matches[1] }
    } catch {
      Write-Warning "[konoha-install] Could not read pnpm version ($($_.Exception.Message)); skipping --allow-build flag."
    }
  }
  if ($PnpmMajor -ge 10) {
    $PnpmExtra += '--allow-build=onnxruntime-node,protobufjs'
  }
  if ($PnpmMajor -gt 0 -and $PnpmMajor -lt 12) {
    $PnpmExtra += @("--fetch-timeout=$FetchTimeoutMs", '--network-concurrency=1', '--fetch-retries=5')
  }
  Invoke-WithScopedPnpmPath {
    & pnpm add -g --force @PnpmExtra $PkgSpec
  }
} else {
  & npm install -g --force "--fetch-timeout=$FetchTimeoutMs" --fetch-retries=5 --maxsockets=1 --ignore-scripts $PkgSpec
}

if ($LASTEXITCODE -ne 0) {
  throw "Konoha package install failed with exit code $LASTEXITCODE"
}

$PkgRoot = Resolve-KonohaInstalledPkgRoot -PackageManager $Pm
if (-not $PkgRoot) {
  throw "Could not locate installed konoha-mcp global package root for dependency sanitization (package manager: $Pm)."
}
$SanitizerPath = Join-Path (Join-Path (Join-Path $PkgRoot 'dist') 'src') 'postinstall_sanitize.js'
if (-not (Test-Path -LiteralPath $SanitizerPath)) {
  throw "Missing dependency sanitizer at $SanitizerPath."
}
$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $NodeCmd) {
  throw "node executable not found on PATH to run $SanitizerPath."
}
Write-Host "[konoha-install] Sanitizing installed dependencies in $PkgRoot"
& $NodeCmd.Source $SanitizerPath $PkgRoot
if ($LASTEXITCODE -ne 0) {
  throw "Konoha dependency sanitization failed with exit code $LASTEXITCODE"
}

if ($SkipInit -ne '1' -and (Get-Command konoha -ErrorAction SilentlyContinue)) {
  & konoha init --yes
  if ($LASTEXITCODE -ne 0) {
    throw "konoha init --yes failed with exit code $LASTEXITCODE"
  }
}

Write-Host ""
Write-Host "[konoha-install] Dependency sanitization finished (playwright-core Windows .ps1 scripts removed)."
Write-Host "Next:"
if ($SkipInit -eq '1' -or -not (Get-Command konoha -ErrorAction SilentlyContinue)) {
  Write-Host "  konoha init --yes            # initialize Konoha runtime and SQLite database"
  Write-Host "  konoha init --client=all     # optional: register MCP configs across supported clients"
}
Write-Host "  konoha doctor                # verify runtime health"
Write-Host "  konoha status                # inspect active runtime status"
Write-Host "  Note: standalone 'npm i -g konoha-mcp' or 'pnpm add -g konoha-mcp' runs the same cleanup automatically on the first 'konoha' command."
