#!/usr/bin/env bash
# Konoha Cross-Platform Auto-Detect Installer (Linux / macOS)
# Detects NVIDIA CUDA 12+ hardware before installing `konoha-mcp`:
# - CPU-only / non-CUDA iGPU hosts: sets ONNXRUNTIME_NODE_INSTALL=skip so
#   onnxruntime-node uses its bundled CPU binaries without downloading CUDA from NuGet.
# - NVIDIA CUDA 12+ hosts: keeps CUDA EP install enabled, with automatic CPU fallback
#   if NuGet drops the connection (ECONNRESET / timeout).
set -euo pipefail

PKG_SPEC="${KONOHA_PKG_SPEC:-konoha-mcp@latest}"
COMPUTE_OVERRIDE="${KONOHA_ONNX_COMPUTE:-auto}"
FETCH_TIMEOUT_MS="${KONOHA_FETCH_TIMEOUT_MS:-3600000}"
SKIP_INIT="${KONOHA_SKIP_INIT:-0}"

detect_onnx_mode() {
  if [ "${ONNXRUNTIME_NODE_INSTALL:-}" = "skip" ] || [ "$COMPUTE_OVERRIDE" = "cpu" ]; then
    echo "cpu"
    return
  fi
  if [ "$COMPUTE_OVERRIDE" = "cuda" ] || [ "$COMPUTE_OVERRIDE" = "gpu" ]; then
    echo "cuda"
    return
  fi

  local os_name arch_name
  os_name="$(uname -s 2>/dev/null || echo unknown)"
  arch_name="$(uname -m 2>/dev/null || echo unknown)"
  if [ "$os_name" != "Linux" ] || [ "$arch_name" != "x86_64" ]; then
    echo "cpu"
    return
  fi

  if ! command -v nvidia-smi >/dev/null 2>&1; then
    echo "cpu"
    return
  fi
  local gpu_name
  gpu_name="$(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -n 1 | tr -d '\r' || true)"
  if [ -z "$gpu_name" ]; then
    echo "cpu"
    return
  fi

  local cuda_major=""
  if command -v nvcc >/dev/null 2>&1; then
    cuda_major="$(nvcc --version 2>/dev/null | sed -n 's/.*release \([0-9][0-9]*\).*/\1/p' | head -n 1 || true)"
  fi
  if [ -z "$cuda_major" ]; then
    cuda_major="$(nvidia-smi 2>/dev/null | sed -n 's/.*CUDA Version: *\([0-9][0-9]*\).*/\1/p' | head -n 1 || true)"
  fi
  if [ -n "$cuda_major" ] && [ "$cuda_major" -ge 12 ] 2>/dev/null; then
    echo "cuda"
    return
  fi
  if [ -e /dev/nvidia0 ] && { [ -e /usr/lib/x86_64-linux-gnu/libcuda.so.1 ] || [ -e /usr/lib64/libcuda.so.1 ] || [ -e /usr/local/cuda/lib64/libcudart.so ]; }; then
    echo "cuda"
    return
  fi
  echo "cpu"
}

run_pm_install() {
  local mode="$1"
  local pm="$2"
  local env_args=(
    "npm_config_fetch_timeout=${FETCH_TIMEOUT_MS}"
    "npm_config_fetch_retries=5"
    "npm_config_fetch_retry_mintimeout=10000"
    "npm_config_fetch_retry_maxtimeout=120000"
    "npm_config_maxsockets=1"
    "npm_config_network_concurrency=1"
  )
  if [ "$mode" = "cpu" ]; then
    env_args+=(
      "ONNXRUNTIME_NODE_INSTALL=skip"
      "npm_config_onnxruntime_node_install=skip"
      "ONNXRUNTIME_NODE_INSTALL_CUDA=skip"
      "npm_config_onnxruntime_node_install_cuda=skip"
    )
  fi

  if [ "$pm" = "pnpm" ]; then
    local pnpm_extra=()
    local pnpm_major
    pnpm_major="$(pnpm --version 2>/dev/null | cut -d. -f1 || echo 0)"
    if [ "${pnpm_major:-0}" -ge 10 ] 2>/dev/null; then
      pnpm_extra+=(--allow-build=onnxruntime-node,protobufjs)
    fi
    env "CI=true" "${env_args[@]}" pnpm add -g --force \
      "--fetch-timeout=${FETCH_TIMEOUT_MS}" \
      --network-concurrency=1 \
      --fetch-retries=5 \
      "${pnpm_extra[@]}" \
      "$PKG_SPEC"
  else
    local npm_extra=()
    if [ "$mode" = "cpu" ]; then
      npm_extra+=(--ignore-scripts)
    else
      local npm_major
      npm_major="$(npm --version 2>/dev/null | cut -d. -f1 || echo 0)"
      if [ "${npm_major:-0}" -ge 11 ] 2>/dev/null; then
        npm_extra+=("--allow-scripts=onnxruntime-node,protobufjs")
      fi
    fi
    env "${env_args[@]}" npm install -g --force \
      "--fetch-timeout=${FETCH_TIMEOUT_MS}" \
      --fetch-retries=5 \
      --maxsockets=1 \
      "${npm_extra[@]}" \
      "$PKG_SPEC"
  fi
}

MODE="$(detect_onnx_mode)"
PM="${KONOHA_PM:-}"
if [ -z "$PM" ]; then
  if command -v npm >/dev/null 2>&1; then
    PM="npm"
  elif command -v pnpm >/dev/null 2>&1; then
    PM="pnpm"
  else
    echo "Error: Neither npm nor pnpm was found on PATH. Install Node.js >= 24 first." >&2
    exit 1
  fi
fi

echo "[konoha-install] Detected ONNX compute mode: ${MODE} (package manager: ${PM}, target: ${PKG_SPEC})"
if ! run_pm_install "$MODE" "$PM"; then
  if [ "$MODE" = "cuda" ]; then
    echo "[konoha-install] CUDA provider install failed; falling back automatically to bundled CPU ONNX Runtime..." >&2
    run_pm_install "cpu" "$PM"
  else
    exit 1
  fi
fi

if [ "$SKIP_INIT" != "1" ] && command -v konoha >/dev/null 2>&1; then
  konoha init --yes
fi
