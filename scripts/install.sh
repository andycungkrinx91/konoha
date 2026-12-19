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
    "pnpm_config_fetch_timeout=${FETCH_TIMEOUT_MS}"
    "pnpm_config_fetch_retries=5"
    "pnpm_config_fetch_retry_mintimeout=10000"
    "pnpm_config_fetch_retry_maxtimeout=120000"
    "pnpm_config_network_concurrency=1"
    "ONNXRUNTIME_NODE_INSTALL=skip"
    "npm_config_onnxruntime_node_install=skip"
    "ONNXRUNTIME_NODE_INSTALL_CUDA=skip"
    "npm_config_onnxruntime_node_install_cuda=skip"
  )

  if [ "$pm" = "pnpm" ]; then
    local pnpm_path="$PATH"
    if [ -n "${PNPM_HOME:-}" ]; then
      pnpm_path="${PNPM_HOME}/bin:${PNPM_HOME}:${PATH}"
    fi
    local pnpm_extra=()
    local pnpm_major
    pnpm_major="$(PATH="${pnpm_path}" pnpm --version 2>/dev/null | cut -d. -f1 || echo 0)"
    if [ "${pnpm_major:-0}" -ge 10 ] 2>/dev/null; then
      pnpm_extra+=(--allow-build=onnxruntime-node,protobufjs)
    fi
    if [ "${pnpm_major:-0}" -gt 0 ] 2>/dev/null && [ "${pnpm_major:-0}" -lt 12 ] 2>/dev/null; then
      pnpm_extra+=("--fetch-timeout=${FETCH_TIMEOUT_MS}" --network-concurrency=1 --fetch-retries=5)
    fi
    env "CI=true" "PATH=${pnpm_path}" "${env_args[@]}" pnpm add -g --force \
      "${pnpm_extra[@]}" \
      -- "$PKG_SPEC"
  else
    env "${env_args[@]}" npm install -g --force \
      "--fetch-timeout=${FETCH_TIMEOUT_MS}" \
      --fetch-retries=5 \
      --maxsockets=1 \
      --ignore-scripts \
      -- "$PKG_SPEC"
  fi
}

read_last_nonempty_line() {
  local raw="$1"
  local line=""
  local last=""
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    if [ -n "$line" ]; then
      last="$line"
    fi
  done <<< "$raw"
  printf '%s\n' "$last"
}

resolve_installed_pkg_root() {
  local pm="$1"
  local raw_root=""
  local pm_root=""

  if [ "$pm" = "pnpm" ]; then
    local pnpm_path="$PATH"
    if [ -n "${PNPM_HOME:-}" ]; then
      pnpm_path="${PNPM_HOME}/bin:${PNPM_HOME}:${PATH}"
    fi
    raw_root="$(env "PATH=${pnpm_path}" pnpm root -g 2>/dev/null || true)"
  else
    raw_root="$(npm root -g 2>/dev/null || true)"
  fi

  pm_root="$(read_last_nonempty_line "$raw_root")"
  if [ -z "$pm_root" ] || [ ! -d "$pm_root" ]; then
    return 1
  fi

  if [ -f "${pm_root}/konoha-mcp/package.json" ]; then
    printf '%s\n' "${pm_root}/konoha-mcp"
    return 0
  fi

  if [ "$pm" = "pnpm" ]; then
    local best_candidate=""
    local best_hash_dir=""
    local candidate=""
    for candidate in "${pm_root}"/*/node_modules/konoha-mcp; do
      [ -f "${candidate}/package.json" ] || continue
      local hash_dir
      hash_dir="$(dirname "$(dirname "$candidate")")"
      if [ -z "$best_candidate" ] || [ "$hash_dir" -nt "$best_hash_dir" ]; then
        best_candidate="$candidate"
        best_hash_dir="$hash_dir"
      fi
    done
    if [ -n "$best_candidate" ]; then
      printf '%s\n' "$best_candidate"
      return 0
    fi
  fi

  return 1
}

sanitize_installed_package() {
  local pm="$1"
  local pkg_root=""
  if ! pkg_root="$(resolve_installed_pkg_root "$pm")" || [ -z "$pkg_root" ]; then
    echo "[konoha-install] Error: Could not locate installed konoha-mcp global package root for dependency sanitization (package manager: ${pm})." >&2
    exit 1
  fi

  local sanitizer="${pkg_root}/dist/src/postinstall_sanitize.js"
  if [ ! -f "$sanitizer" ]; then
    echo "[konoha-install] Error: Missing dependency sanitizer at ${sanitizer}." >&2
    exit 1
  fi

  if ! command -v node >/dev/null 2>&1; then
    echo "[konoha-install] Error: node executable not found on PATH to run ${sanitizer}." >&2
    exit 1
  fi

  echo "[konoha-install] Sanitizing installed dependencies in ${pkg_root}"
  if ! node "$sanitizer" "$pkg_root"; then
    echo "[konoha-install] Error: Dependency sanitization failed for ${pkg_root}." >&2
    exit 1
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
sanitize_installed_package "$PM"

if [ "$SKIP_INIT" != "1" ] && command -v konoha >/dev/null 2>&1; then
  konoha init --yes
fi

echo ""
echo "[konoha-install] Dependency sanitization finished (playwright-core Windows .ps1 scripts removed)."
echo "Next:"
if [ "$SKIP_INIT" = "1" ] || ! command -v konoha >/dev/null 2>&1; then
  echo "  konoha init --yes            # initialize Konoha runtime and SQLite database"
  echo "  konoha init --client=all     # optional: register MCP configs across supported clients"
fi
echo "  konoha doctor                # verify runtime health"
echo "  konoha status                # inspect active runtime status"
echo "  Note: standalone 'npm i -g konoha-mcp' or 'pnpm add -g konoha-mcp' runs the same cleanup automatically on the first 'konoha' command."
