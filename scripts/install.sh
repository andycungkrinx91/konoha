#!/usr/bin/env bash
# Konoha Cross-Platform Installer (Linux / macOS)
# Always sets ONNXRUNTIME_NODE_INSTALL=skip so onnxruntime-node uses its bundled
# CPU binaries without triggering NuGet CUDA downloads at install time.
set -euo pipefail

PKG_SPEC="${KONOHA_PKG_SPEC:-konoha-mcp@latest}"
FETCH_TIMEOUT_MS="${KONOHA_FETCH_TIMEOUT_MS:-3600000}"
SKIP_INIT="${KONOHA_SKIP_INIT:-0}"

run_pm_install() {
  local pm="$1"
  local env_args=(
    "npm_config_fetch_timeout=${FETCH_TIMEOUT_MS}"
    "npm_config_fetch_retries=5"
    "npm_config_fetch_retry_mintimeout=10000"
    "npm_config_fetch_retry_maxtimeout=120000"
    "npm_config_maxsockets=1"
    "npm_config_network_concurrency=1"
    "ONNXRUNTIME_NODE_INSTALL=skip"
    "npm_config_onnxruntime_node_install=skip"
    "ONNXRUNTIME_NODE_INSTALL_CUDA=skip"
    "npm_config_onnxruntime_node_install_cuda=skip"
  )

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
    env "${env_args[@]}" npm install -g --force \
      "--fetch-timeout=${FETCH_TIMEOUT_MS}" \
      --fetch-retries=5 \
      --maxsockets=1 \
      --ignore-scripts \
      "$PKG_SPEC"
  fi
}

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

echo "[konoha-install] Installing with ONNXRUNTIME_NODE_INSTALL=skip (package manager: ${PM}, target: ${PKG_SPEC})"
run_pm_install "$PM"

if [ "$SKIP_INIT" != "1" ] && command -v konoha >/dev/null 2>&1; then
  konoha init --yes
fi
