# Konoha Bridge Gateway

> **v2.2.18 Architecture** — The Konoha Bridge Gateway is now part of the broader **Konoha Bridge Router** stack, which multiplexes requests across user-configured LLM bridges. The outer Proxy Gateway listens on **port 19999** and forwards to inner bridges on user-defined ports.

The **Konoha Bridge Gateway** provides a unified local API server on `127.0.0.1:19999` to route, multiplex, and stream LLM requests across multiple explicitly configured bridges from a single entry point. The embedded Konoha bridge remains available on machines without Antigravity IDE.

## Architecture

> **Canonical editable diagram:** [04 LLM Bridge Gateway](diagrams/konoha-architecture.drawio) · [Diagram manifest](diagrams/README.md). The page distinguishes request-time bridge selection from retries inside sidecar protocol paths; there is no gateway-level 429 round-robin failover.

```mermaid
---
title: Konoha LLM Bridge Gateway
config:
  theme: base
  themeVariables:
    darkMode: false
    background: '#ffffff'
    mainBkg: '#eff6ff'
    primaryColor: '#eff6ff'
    primaryTextColor: '#334155'
    primaryBorderColor: '#3b82f6'
    lineColor: '#334155'
    arrowheadColor: '#334155'
    secondaryColor: '#f8fafc'
    tertiaryColor: '#f0fdf4'
    fontFamily: 'Inter, system-ui, -apple-system, sans-serif'
    fontSize: '13px'
  flowchart:
    nodeSpacing: 45
    rankSpacing: 55
    padding: 24
    wrappingWidth: 380
---
flowchart TB
    Client["MCP / API Client"] --> Gateway["Konoha Bridge Router<br/>HTTP API :19999"]
    Gateway -->|Read model mapping| Bridges["SQLite bridges table<br/>(model cache)"]
    Bridges -->|Prefix / exact / first active| Gateway

    subgraph BridgesLayer ["Available Bridges"]
        OpenAI["OpenAI API-Key<br/>Bridge"]
        Compatible["OpenAI-Compatible<br/>Bridge"]
        Antigravity["Antigravity<br/>Sidecar"]
        Discovery["Process Discovery<br/>wmic / netstat -ano"]
    end

    Gateway -->|Forward request| BridgesLayer
    OpenAI --> OpenAIAPI["OpenAI API"]
    Compatible --> Local["Local LLM Endpoint"]
    Antigravity --> Cascade["Sidecar protocol cascade<br/>(proto -> raw -> gRPC)"]

    linkStyle default stroke:#334155,stroke-width:2px;
    style BridgesLayer fill:#f8fafc,stroke:#cbd5e1,stroke-width:1.5px,color:#334155;

    classDef blueShape fill:#eff6ff,stroke:#3b82f6,color:#334155,stroke-width:2px;
    classDef orangeShape fill:#fff7ed,stroke:#f97316,color:#334155,stroke-width:2px;
    classDef greenShape fill:#f0fdf4,stroke:#10b981,color:#334155,stroke-width:2px;
    classDef redShape fill:#fef2f2,stroke:#ef4444,color:#334155,stroke-width:2px;

    class Client blueShape;
    class Gateway,OpenAI,Compatible,Antigravity,Discovery orangeShape;
    class Bridges,OpenAIAPI,Local greenShape;
    class Cascade redShape;
```

## Supported Providers

| Provider Type | CLI Alias | Model Format | Source |
|---|---|---|---|
| **OpenAI API Key** | `openai` | `<bridge_name>-<model>` | Direct OpenAI API |
| **OpenAI Compatible** | `compatible` | `<bridge_name>-<model>` | Ollama, vLLM, LM Studio, etc. |
| **Antigravity Sidecar** | `antigravity` | `<bridge_name>-<model>` | Local `agy` CLI / Antigravity IDE (requires live session) |

> **Note:** Supported providers are [OI] API Key, [OI] Compatible, and Antigravity Sidecar. The `openai-oauth` (device code flow) provider was removed in v2.0.0.

### Stream usage reporting

Anthropic `message_start`/`message_delta` carry integer token counts, so the
gateway asks the upstream for them: `stream_options: {include_usage: true}` is
added to a streamed `/v1/chat/completions` request. That field belongs to the
[OI] Chat Completions contract, and a server that validates unknown parameters
rejects the whole request over it, so it is sent **only** to a provider on the
allowlist — `openai`, `openai-compatible`, `9router` by default. Any other
provider (including `antigravity-extension`) never receives it, and a caller's
`stream_options` is dropped before forwarding rather than passed through.

| Control | Where | Effect |
|---|---|---|
| `bridge_stream_usage_providers` | `~/.konoha/config.json` (env `KONOHA_BRIDGE_STREAM_USAGE_PROVIDERS`) | Comma-separated allowlist; replaces the default set |
| `supportsStreamUsage` | bridge row | Per-bridge boolean override, wins in both directions |

When the upstream reports no usage, the Anthropic response fails with an
Anthropic `error` event (stream) or error body (non-stream) instead of emitting
`usage: {}` or a fabricated zero. A provider-measured `0` is passed through —
"unknown" and "measured zero" stay distinguishable.

## API Endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/healthz` | None | Health check |
| `GET` | `/v1/models` | None | List all models from all active bridges |
| `POST` | `/v1/chat/completions` | None | Chat completions (auto-routed by model prefix) |
| `POST` | `/v1/messages` | None | Anthropic Messages API format |
| `POST` | `/v1/messages.beta` | None | Anthropic Messages beta format |
| `POST` | `/v1/gemini/*` | None | Google Gemini API format |
| `GET` | `/v1/bridge-list` | None | List all configured bridges |
| `POST` | `/v1/messages/count_tokens` | None | Anthropic preflight mock (returns `{"input_tokens": 0}`) — used by Claude CLI / Cherry Studio as a budget-warning preflight |

## Model Naming Rules

### Standard Bridges (`provider: openai` or `openai-compatible`)

Format: `<bridge_name>-<model>`

Examples:
```
my-ollama-llama3.1          # Ollama bridge
lm-studio-mistral-7b        # LM Studio bridge
gpt-api-gpt-4o              # OpenAI API key bridge
```

### Enhanced Model Resolution Flow

1. Extract model name from request (e.g. `gpt-api-gpt-4o`)
2. Split by first hyphen: bridge = `gpt-api`, model = `gpt-4o`
3. Query SQLite `bridges` table for `name = 'gpt-api'`
4. If bridge provider is `antigravity`, verify Antigravity sidecar session is alive via `isAntigravitySessionLive()`
5. Check bridge `enabled` flag — exclude disabled bridges
6. Resolve to an inner bridge, cache the lookup for 30 seconds
7. Forward request with mapped model name

## Bridge Management

### Creating Bridges

```bash
konoha bridge create   # Interactive wizard
```

Wizard prompts:
```
Choose provider type:
  1  OpenAI API Key
  2  OpenAI Compatible (Ollama, LM Studio, vLLM)

Enter choice [1/2]:
```

For **OpenAI API Key** (option 1):
- Prompts: bridge name, port, target URL, API key
- Stores in `~/.konoha/konoha.db` bridges table

For **OpenAI Compatible** (option 2):
- Prompts: bridge name, port, target URL (required), API key (optional)
- Example: `http://localhost:11437/v1/chat/completions`

### Managing Bridges

```bash
konoha bridge list              # Table of all configured bridges
konoha bridge status            # Detailed status with runtime connectivity check
konoha bridge models            # All models served across active bridges
konoha bridge enable <name>     # Enable a disabled bridge
konoha bridge disable <name>    # Disable without deleting
konoha bridge delete <name>     # Remove bridge entirely
konoha bridge start             # Start gateway daemon (port 19999)
konoha bridge stop              # Stop gateway daemon
```

### Web UI Bridge Management

In addition to CLI commands, the Konoha Web Dashboard provides visual bridge management at `/bridges`:
- **Real-Time Gateway Status**: Live telemetry for Bridge Gateway (:19999) and Sidecar (:1313).
- **Daemon Lifecycle Controls**: One-click Start, Stop, and Restart controls for the Bridge Gateway daemon.
- **Interactive Served Models Inspector**: Browse all models served by active bridges via `/api/v1/bridges/models`.
- **Bridge Configuration**: Create, toggle enable/disable, and delete bridges visually with modal confirmations.


## Sidecar Discovery

The gateway supports automatic sidecar discovery for detecting local LLM instances:

1. **Process discovery** of running sidecars via their command line (`wmic` on Windows, `netstat -ano` fallback)
2. **Cascade fallback**: proto codec → raw JSON → gRPC
3. Auto-registering discovered instances as bridges

## Gateway Protections

### Streaming Timeout Protection

- Gateway never times out during streaming — upstream timeout is extended automatically
- SSE error frames are HTML-entity escaped to prevent framing corruption
- Null bytes and non-printable characters are stripped from error messages
- Response body size is capped at 200MB per request

### Concurrent Request Limits

- Maximum concurrent chat requests: configurable (default varies)
- Rate limiting: minimum interval between requests enforced
- Excess requests receive 429 responses with retry guidance

### Request Validation

- Malformed JSON returns `400 Invalid JSON`
- `[object Object]` serialized messages detected and rejected with clear error
- Missing messages field returns `400 Invalid Request`
- Empty message content validated

### Bridge Failover

The gateway itself does **not** rotate across bridges mid-request. Per request:

1. `resolveBridgeAndModel()` picks **one** bridge using a 3-step priority: (a) `<bridge_name>-<model>` prefix match, (b) exact model-name match across the combined bridge model cache, (c) fallback to the first active bridge (see `src/bridge/gateway.ts:65-110`).
2. The gateway forwards the request to that single bridge and **pipes the response verbatim** (status code, headers, body) back to the client. No 429 rotation loop runs here. A 429 from the bridge passes straight through to the caller.

**Where retries actually happen:**

- **Sidecar raw inference path** (`src/bridge/sidecar/raw.ts:268-275`): `callRawInference` runs its own retry loop — up to 4 attempts with a 2-second backoff between each — for transient gRPC / connection / sidecar-discoverable / `RESOURCE_EXHAUSTED` errors. This happens inside the sidecar bridge process before the gateway ever sees the response.
- **Cascade path** (`src/bridge/sidecar/cascade.ts:75-82`): up to 3 retries with 10s backoff, restarting the cascade on each attempt.
- **RPC path** (`src/bridge/sidecar/rpc.ts:277-292`): `_withRetry` wraps transient H2 connect/timeout errors (2 retries).
- **Per-handler error translation**: format adapters such as `src/bridge/handlers/gemini.ts:259-304` detect rate-limit-style errors (`429`, `RESOURCE_EXHAUSTED`, `capacity`, `H2 timeout`, `Sidecar not discovered`, etc.) and translate them into a proper 429 response with a `Retry-After` header for the client. They do not retry.

**No global round-robin rotator**: the gateway has no mechanism that, on 429, picks the next bridge and re-sends the same request. Multi-bridge availability is a routing-time concern (model-to-bridge mapping), not a runtime failover concern. If you need cross-bridge failover, the caller (client SDK) must implement it.

### Header Sanitization

The gateway strips the following inbound headers before forwarding to inner bridges:

- `Authorization`, `x-api-key` — API keys are only injected by the bridge (not proxied).
- `x-forwarded-*`, `x-request-id`, `x-client-*`, `x-konoha-gateway-*` — metadata headers.

This ensures local clients never need to send API keys to the gateway, and upstream bridges receive only clean requests.

### Response Model Rewriting

Both streaming and non-streaming responses have their `"model"` field rewritten back to the gateway alias:

- OpenAI: extracts `"model"` from response JSON.
- Anthropic: rewrites `"model_id"` field.
- Gemini: rewrites `"model"` in JSON response.

For example, a request to `adacode-claude-sonnet-4-6` gets rewritten to return `"model": "adacode-claude-sonnet-4-6"` even though the upstream bridge responds with its internal model name.

### Compression Safety

The gateway sets `Accept-Encoding: identity` on forwarded requests to guarantee uncompressed responses. This ensures regex-based model name rewriting is reliable.

## Bridge Schema

### SQLite Database: `~/.konoha/konoha.db`

```sql
CREATE TABLE bridges (
    name        TEXT    PRIMARY KEY,
    port        INTEGER NOT NULL,
    provider    TEXT    NOT NULL,   -- openai | openai-compatible | antigravity | antigravity-extension
    enabled     INTEGER NOT NULL DEFAULT 1,
    target_url  TEXT,
    api_key     TEXT
);
```

`antigravity-extension` is an IDE-owned endpoint at `http://127.0.0.1:1313` and is disabled by default when explicitly created. Konoha never starts that extension process; enable it only after Antigravity IDE and the extension are running. No external bridge row is seeded automatically.

### Database CLI: `packages/kernel/src/db_bridges.ts`

```bash
node packages/kernel/src/db_bridges.ts --list
node packages/kernel/src/db_bridges.ts --upsert '{"name":"my-bridge","port":11437,...}'
node packages/kernel/src/db_bridges.ts --delete my-bridge
node packages/kernel/src/db_bridges.ts --enable my-bridge
node packages/kernel/src/db_bridges.ts --disable my-bridge
```

### Gateway Lifecycle Management

```bash
konoha bridge start    # Spawns background daemon on port 19999 (PID recorded in ~/.konoha/bridge.pid)
konoha bridge stop     # Gracefully terminates via SIGTERM, with automatic port-targeted SIGKILL escalation
konoha bridge restart  # Cleanly frees port 19999 before re-spawning gateway daemon
konoha bridge status   # Checks port 19999 socket binding and bridge health
```

The Web UI `/bridges` and CLI use cross-platform port termination (`killProcessOnPort` in `packages/kernel/src/platform_utils.ts`). Linux/macOS resolves listening PIDs via `lsof`/`fuser` and escalates from `SIGTERM` to `SIGKILL` if still bound; Windows queries PIDs via `netstat` and executes `taskkill /F`. Socket status is verified via `checkPortActive(19999)` before returning state.

## Token-Burn Guards

A custom endpoint that silently ignores cache hints can bill the same prefix on every turn; that is how a single unattended session reaches a billion tokens. The gateway now resolves capability instead of assuming it, and refuses oversized turns before they reach the upstream.

### Cache capability (`src/bridge/cache_capability.ts`)

- Capability is resolved from the concrete upstream host (`api.anthropic.com`, OpenAI/Azure OpenAI, `*.googleapis.com`). Anything else is treated as unknown rather than optimistically cached.
- Anthropic constraints are enforced when building cache hints: a prefix needs at least 1,024 cacheable tokens and at most 4 breakpoints.
- When caching is unavailable, billed telemetry records cached tokens as **unknown** instead of reporting a saving that never happened.

### Prefix stability (`src/bridge/prefix_stability.ts`)

- Prefix caches key on an exact byte match of the leading messages. Volatile values — ISO timestamps, UUIDs, epoch-millisecond stamps, crypto job ids — invalidate that prefix and re-bill it in full.
- The detector scans leading messages for those patterns and stable-stringifies tool schemas (sorted keys) so identical requests stay byte-identical across turns.
- Cache misses report the exact changed value. Debugging stays concrete.

### Request budget (`src/bridge/request_budget.ts`)

- Pre-flight limits: `MAX_BODY_BYTES` 32 MB, `MAX_INPUT_TOKENS` 200,000, `MAX_MESSAGES` 2,000, with tokens estimated at ~3.5 characters per token.
- `rejectOversizedByHeader()` (in `src/bridge/gateway_adapters.ts`) answers from the `Content-Length` header before the body is read, so a runaway request cannot allocate the payload at all.
- Rejections carry the reason and the active limit instead of stalling the connection.

### Tool-output hygiene (`src/bridge/tool_payload.ts`)

Tool definitions and tool results are re-billed on every turn of a conversation, so the adapter rewrites them before dispatch. Order is preserved because reordering tool definitions changes tool selection.

- Duplicate tool definitions are dropped by name, keeping the caller's first occurrence.
- HTML tool results are reduced to readable text (`src/bridge/web_content.ts`) with citation URLs kept: measured 75,159 B to 16,259 B on a realistic page.
- Pretty-printed JSON results are minified without changing a single value: measured 8,578 B to 4,824 B on twelve tool schemas (43.8 %) and 7,612 B to 5,811 B on sixty telemetry rows (23.7 %).
- Only then does the 24,000-character cap apply; `KONOHA_BRIDGE_MAX_TOOL_OUTPUT_CHARS` raises or lowers it. Capped content always carries a marker naming how many characters were dropped.
- Only `role: 'tool'` string content is rewritten. User and assistant messages pass through untouched, and a payload with nothing to reclaim is returned as the same array.

### Usage accounting

Streaming and non-streaming Anthropic responses both derive usage from `buildAnthropicUsage()` in `src/bridge/gateway_adapters.ts`, which reads the upstream usage block rather than estimating from the outgoing prompt. Recorded rows keep `NULL` where a provider does not report a field; a missing number is never coerced to zero.

## Gateway Source Files

| File | Role |
|---|---|
| `src/bridge/server.ts` | HTTP server entrypoint, request routing |
| `src/bridge/gateway.ts` | Proxy gateway logic, model resolution, concurrent request guard |
| `src/bridge/tool_payload.ts` | Tool-definition dedupe, HTML/JSON compaction, output cap |
| `src/bridge/web_content.ts` | HTML-to-text reduction that keeps citations |
| `src/bridge/handlers/openai.ts` | OpenAI `/v1/chat/completions` handler |
| `src/bridge/handlers/anthropic.ts` | Anthropic `/v1/messages` handler |
| `src/bridge/handlers/gemini.ts` | Google Gemini API handler |
| `src/bridge/handlers/proxy.ts` | Generic reverse-proxy handler |
| `src/bridge/sidecar/discovery.ts` | Sidecar discovery via process command line (`wmic` / `netstat -ano`) |
| `src/bridge/sidecar/cascade.ts` | Cascade failover chain (proto → raw → gRPC) |
| `src/bridge/sidecar/proto.ts` | Protobuf codec using `@bufbuild/protobuf` |
| `src/bridge/sidecar/raw.ts` | Raw inference codec |
| `src/bridge/sidecar/rpc.ts` | RPC client for sidecar communication |
| `src/bridge/context.ts` | Bridge context management (per-bridge state) |
| `src/bridge/models.ts` | Model mapping utilities |
| `src/bridge/utils.ts` | Shared utilities (logging, streaming helpers, readBody) |
| `src/bridge/cache_capability.ts` | Upstream prompt-cache capability detection and cache-hint construction |
| `src/bridge/prefix_stability.ts` | Prompt-prefix volatility detection and deterministic serialization |
| `src/bridge/request_budget.ts` | Pre-flight body/token/message limits for runaway-spend protection |
| `packages/kernel/src/db_bridges.ts` | SQLite bridge CRUD |

---

## Konoha Bridge Extension — Optional Antigravity Integration

The external `konoha-bridge` repository is an Antigravity/VS Code extension. It runs **inside Antigravity IDE**, discovers the active sidecar, and exposes an OpenAI-compatible API on `http://127.0.0.1:1313`. Konoha’s own aggregate gateway remains separate on `http://127.0.0.1:19999`.

### Source and installation contract

| Property | Value |
|---|---|
| **Repository** | `https://github.com/andycungkrinx91/konoha-bridge` |
| **Ref** | live `master` branch |
| **Package identity** | publisher `andycungkrinx91`, name `konoha-bridge`; package version is read from the checkout |
| **Extension setting namespace** | `agLocalBridge` |
| **Extension API** | `http://127.0.0.1:1313` |
| **Konoha aggregate gateway** | `http://127.0.0.1:19999` |
| **Retired legacy path** | `~/.antigravity-ide/extensions/andycungkrinx91.konoha-bridge-master-universal/` (removed in `v2.2.1`) |

Automated cloning of `https://github.com/andycungkrinx91/konoha-bridge`, VSIX installation, and directory syncing into `~/.antigravity-ide/extensions/andycungkrinx91.konoha-bridge-master-universal/` were retired in `v2.2.1`. During `konoha init` and `konoha upgrade`, Konoha only prunes stale legacy Antigravity extension registry entries (`syncAntigravityExtensionRegistry`) and never installs extensions into any IDE (VS Code, Cursor, etc.) or executes an external extension as a standalone Node process.

Installation does **not** create or enable an external bridge row. If you manually run a compatible external extension on `127.0.0.1:1313` and want to route through Konoha’s aggregate gateway (`127.0.0.1:19999`), explicitly create/select an `antigravity-extension` bridge and enable it:

```bash
konoha bridge create
konoha bridge enable <bridge-name>
```

The external provider defaults to disabled and targets `http://127.0.0.1:1313`. Konoha’s embedded bridge remains the fallback on machines without Antigravity IDE.

### Troubleshooting

| Symptom | Fix |
|---|---|
| Extension installation skipped | Antigravity IDE was not detected. This is expected on headless or CLI-only machines. Use the embedded Konoha bridge instead. |
| Extension is installed but no external traffic flows | Check the extension API on port `1313`, then inspect `konoha bridge list` and explicitly enable the external bridge. |
| Konoha gateway unavailable | Check `http://127.0.0.1:19999/healthz`; start the embedded gateway with `konoha bridge start` if needed. |
| Stale extension checkout | Run `konoha init --force` or `konoha upgrade` with Antigravity IDE installed; the master checkout is staged before replacement and the previous valid directory is restored if validation fails. | 

The gateway selects one enabled bridge per request. It does not perform global round-robin rotation after a `429`; retry behavior belongs to supported sidecar paths or the calling client.
