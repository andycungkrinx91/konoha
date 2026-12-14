# Konoha Cross-Platform Auto-Detect Installer (Windows PowerShell)
# Configures resilient fetch timeouts, single-stream concurrency, and CPU/CUDA
# ONNX Runtime environment variables so `konoha-mcp` installs cleanly on Windows.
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

# Windows x64/arm64 onnxruntime-node ships prebuilt CPU binaries and requires no NuGet CUDA download.
$ComputeOverride = if ($env:KONOHA_ONNX_COMPUTE) { $env:KONOHA_ONNX_COMPUTE.ToLowerInvariant() } else { 'auto' }
if ($ComputeOverride -eq 'cpu' -or -not (Get-Command nvidia-smi -ErrorAction SilentlyContinue)) {
  $env:ONNXRUNTIME_NODE_INSTALL = 'skip'
  $env:npm_config_onnxruntime_node_install = 'skip'
  $env:ONNXRUNTIME_NODE_INSTALL_CUDA = 'skip'
  $env:npm_config_onnxruntime_node_install_cuda = 'skip'
  $Mode = 'cpu'
} else {
  $Mode = 'cuda'
}

$Pm = if ($env:KONOHA_PM) { $env:KONOHA_PM } elseif (Get-Command npm -ErrorAction SilentlyContinue) { 'npm' } elseif (Get-Command pnpm -ErrorAction SilentlyContinue) { 'pnpm' } else { '' }
if (-not $Pm) {
  throw 'Neither npm nor pnpm was found on PATH. Install Node.js >= 24 first.'
}

Write-Host "[konoha-install] Detected ONNX compute mode: $Mode (package manager: $Pm, target: $PkgSpec)"
if ($Pm -eq 'pnpm') {
  if (-not $env:CI) { $env:CI = 'true' }
  $PnpmExtra = @()
  $PnpmMajor = 0
  try {
    $PnpmVer = (& pnpm --version 2>$null | Select-Object -First 1)
    if ($PnpmVer -match '^(\d+)\.') { $PnpmMajor = [int]$Matches[1] }
  } catch {
    Write-Warning "[konoha-install] Could not read pnpm version ($($_.Exception.Message)); skipping --allow-build flag."
  }
  if ($PnpmMajor -ge 10) {
    $PnpmExtra = @('--allow-build=onnxruntime-node,protobufjs')
  }
  & pnpm add -g --force "--fetch-timeout=$FetchTimeoutMs" --network-concurrency=1 --fetch-retries=5 @PnpmExtra $PkgSpec
} else {
  & npm install -g --force "--fetch-timeout=$FetchTimeoutMs" --fetch-retries=5 --maxsockets=1 --ignore-scripts $PkgSpec
}

if ($LASTEXITCODE -ne 0) {
  throw "Konoha package install failed with exit code $LASTEXITCODE"
}

if ($SkipInit -ne '1' -and (Get-Command konoha -ErrorAction SilentlyContinue)) {
  & konoha init --yes
}
