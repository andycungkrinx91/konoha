# Konoha Zero-Leakage Credential Vault Guide

Operator and agent guide for storing, scoping, and running encrypted credentials through Konoha's Zero-Leakage Credential Vault across all 8 supported coding clients, the CLI (`konoha vault`), the interactive TUI, the Web Console (`/vault`), and external DevOps tools.

---

## 1. Security Architecture & Threat Model

Konoha keeps plaintext secrets out of agent context windows, tool arguments, logs, and shell histories by isolating secret storage from brokered execution:

1. **Authenticated AES-256-GCM Storage (`vault_credentials`)**: Every secret payload is encrypted at rest in SQLite with a 256-bit master key, per-secret HKDF-SHA256 subkey, unique 96-bit IV, 128-bit auth tag, and Additional Authenticated Data (AAD) bound to `{ name, kind, keyVersion }`. Ciphertext rows cannot be transplanted across credential aliases, and the 256-bit symmetric key + HKDF-SHA256 design preserves ~128-bit post-quantum symmetric margin without changing the `enc:v3:` envelope (see `docs/SECURITY.md` §17).
2. **Master Key Modes (`sidecar` / `os_keychain` / `passphrase`)**:
   - **`os_keychain` mode**: Stores the 256-bit random master key in the native OS secret store (macOS Keychain, Linux Secret Service, or Windows DPAPI-sealed `~/.konoha/.vault_key.dpapi`) and fails closed if the keychain is unavailable or already holds a conflicting secret.
   - **`sidecar` mode (headless default fallback)**: Stores the 256-bit master key and salt in `~/.konoha/.vault_key` and `~/.konoha/.vault_salt` (`0600`), with mode state pinned in `~/.konoha/.vault_key_mode.json`.
   - **`passphrase` mode (`konoha vault unlock --init`)**: Derives a Key Encryption Key via `scrypt` verified against `~/.konoha/.vault_passphrase.json` (`timingSafeEqual`); the derived key resides strictly in RAM until `konoha vault lock` or TTL expiry.
   - **Mode-aware atomic rekey (`rekeyVaultCredentials`)**: Switching between `sidecar`, `os_keychain`, and `passphrase` requires `konoha vault rekey` (`VAULT_MODE_SWITCH_REQUIRES_REKEY`), runs inside an atomic SQLite savepoint with rollback on failure, and blocks `KONOHA_MASTER_KEY` environment overrides during rekey.
3. **Pre-Decryption Policy Engine (`packages/domain/src/vault/policy.ts`)**: Before any payload is decrypted, `evaluateVaultPolicy` checks strict ISO 8601 `expiresAt` with explicit timezone (`Z` or `±HH:MM`, failing closed on malformed dates with `VAULT_CREDENTIAL_INVALID_EXPIRY`), `allowedTools`, `allowedHosts` (exact host, IPv4 CIDR via `matchesIpv4Cidr`, or wildcard), per-tool anti-exfiltration flag rules, `D4` `custom` tool gating (forcing HITL unless an explicit non-wildcard `custom <executable>` policy with `requireHitl: false` matches), and HITL approval rules (`always_allow`, `policy`, `always_ask`).
4. **Strict Environment & SSRF Boundaries (`env.ts`, `ssrf.ts`)**: Child processes never inherit host credentials (`AWS_*`, `KUBECONFIG`, `SSH_AUTH_SOCK`, `GH_TOKEN`, `KONOHA_MASTER_KEY`, proxy variables, or dynamic linker variables such as `LD_PRELOAD` and `NODE_OPTIONS`). Agent `envOverrides` pass through `sanitizeUserEnvOverrides`, which enforces key-format allowlists and blocks `PATH`, `HOME`, `TMPDIR`, loader, proxy, tool-config, and credential variables. HTTP targets undergo scheme, obfuscated-IP, private-IP/metadata (`169.254.169.254`), DNS-rebinding, and redirect-hop checks.
5. **Ephemeral Zero-Wipe Injection & Two-Way Scrubbing (`injectors.ts`, `broker.ts`)**:
   - Temporary files (kubeconfigs, askpass helpers, ephemeral `ssh-agent` sockets) are written inside a private `0700` temp directory (`0600` files, `icacls` restricted on Windows), overwritten with zero bytes + `fsync`, and unlinked inside `finally` and `process.on('exit')`.
   - `stdout`, `stderr`, command summaries, and error messages are scrubbed against every extracted secret string (`scrubExactSecrets`), decrypted buffers are zeroed via `zeroBuffers`, and every run writes a redacted row to `vault_audit`.
6. **Hard Exfiltration Locks**:
   - CLI rejects secret flags on `argv` (`--secret`, `--password`, `--passphrase`, `--token`, `--api-key`, `--private-key`, `--key`, `--secret-key`, `--value`, `-p`).
   - `konoha vault view --reveal` enforces 7 fail-closed gates: human interactive TTY, no `--json`, no `CI` env vars, no agent env vars (`KONOHA_AGENT`, `CLAUDECODE`, `CODEX_SANDBOX`, etc.), no active workflow session, exact alias re-entry, and passphrase re-verification.
   - Tier A file guardrails enforce a strict shared allowlist across all 8 harness clients (`antigravity`, `cursor`, `claudecode`, `commandcode`, `opencode`, `pi`, `omp`, `codex`), blocking agent reads of `.env*`, `*.pem`, `*.key`, `~/.ssh/*`, `~/.aws/credentials`, `~/.kube/config`, `~/.konoha/.vault_*`, and `~/.konoha/konoha.db`.
   - Live HITL approvals in `vault_hitl_queue.ts` are bounded by `MAX_PENDING_HITL = 25`, failing closed with `VAULT_HITL_QUEUE_FULL` if the queue reaches capacity.

---

## 2. Operator Setup: CLI, TUI & Web Console (`/vault`)

### Interactive TUI & Web Console
- **Terminal UI**: Run `rtk konoha vault` on an interactive TTY to browse credentials (metadata only), add secrets via masked prompts, inspect or update policies, and lock/open the vault.
- **Web Console (`/vault`)**: Start the local Web UI with `rtk konoha ui start` (`http://127.0.0.1:1404`), sign in, and open `/vault` to manage credentials, import keys/kubeconfigs, set host/tool/HITL policies, inspect audit logs, and approve or reject live `VAULT_HITL` prompts.

### Credential Kinds & Default Tools

| Kind | Secret Fields | Default Allowed Tools | Injection Mechanism |
|---|---|---|---|
| `ak_sk` | `accessKeyId`, `secretAccessKey`, `sessionToken?`, `region?` | `aws`, `terraform`, `s3` | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `AWS_DEFAULT_REGION`, `AWS_REGION` |
| `kubeconfig` | `kubeconfigYaml` | `kubectl`, `helm` | Ephemeral `0600` `kubeconfig.yaml` + `KUBECONFIG` env (zero-wiped on exit) |
| `ssh_key` | `username`, `privateKeyPem`, `passphrase?`, `defaultPort?`, `knownHostsEntry?` | `ssh`, `scp`, `sftp`, `rsync` | POSIX ephemeral `ssh-agent` (`SSH_AUTH_SOCK`) + `-o IdentitiesOnly=yes`; Windows ACL-restricted temp key file |
| `token` | `token`, `tokenType` (`bearer` \| `pat` \| `oauth`) | `http`, `curl`, `gh` | `http` fetch `Authorization: Bearer`; `curl -K -` via stdin; `GH_TOKEN` for `gh` |
| `api_key` | `apiKey`, `headerName?`, `prefix?`, `baseUrl?` | `http`, `curl`, `gh` | Custom header via `http` or `curl -K -` stdin; `GH_TOKEN` fallback for `gh` |
| `username_password` | `username`, `password`, `service?` | `ssh`, `http`, `curl`, `psql`, `mysql` | `Basic` auth (`http`/`curl`), `askpass` (`ssh`), `PGPASSWORD` (`psql`), `MYSQL_PWD` (`mysql`) |
| `secret` | `value`, `envVarName?` | `docker`, `custom` | Named env var (default `VAULT_SECRET`) or child `stdin` (`--inject-mode stdin`) |

### Operator CLI Subcommands

```bash
# List metadata only (never emits secret payloads)
rtk konoha vault list [--kind <kind>] [--host <host>] [--json]

# Add interactively (masked TTY) or from stdin JSON
rtk konoha vault add prod-api --kind api_key --hosts api.example.com --tools http,curl --approval policy
printf '{"apiKey":"...","headerName":"X-Api-Key","baseUrl":"https://api.example.com"}' | \
  rtk konoha vault add prod-api --kind api_key --hosts api.example.com --tools http --stdin

# Import directly from local SSH, kubeconfig, or AWS credentials files
rtk konoha vault import --from ssh ~/.ssh/id_ed25519 --name prod-ssh --hosts 10.0.1.10
rtk konoha vault import --from kubeconfig ~/.kube/prod.yaml --name prod-k8s --approval policy
rtk konoha vault import --from aws ~/.aws/credentials --profile prod --region us-east-1 --name aws-prod

# Inspect metadata, update policy rules, rotate secrets, or audit
rtk konoha vault view prod-api --json
rtk konoha vault policy set prod-api --hosts api.example.com --tools http,curl --approval policy \
  --rule-tool http --pattern '*' --require-hitl --max-ttl 300
rtk konoha vault rotate prod-api
rtk konoha vault rekey
rtk konoha vault delete prod-api [--yes]
rtk konoha vault unlock --init --ttl-min 60
rtk konoha vault lock
rtk konoha vault audit --cred prod-api --limit 25
rtk konoha vault doctor --json
```

---

## 3. Using Vault Inside AI Coding Agents (`vault_list` & `vault_run`)

All 8 supported clients (Antigravity, Cursor, Claude Code, OpenCode, Command Code, Codex, Pi, OMP) connect to Konoha MCP tools with identical zero-leakage guarantees:

1. **Discover credential aliases (`vault_list`)**:
   ```json
   { "kind": "token" }
   ```
   Returns only `ok`, `locked`, `mode`, and metadata (`id`, `name`, `kind`, `description`, `metadata`, `keyVersion`, `approvalMode`, `allowedHosts`, `allowedTools`, `expiresAt`, `lastUsedAt`, `createdAt`, `updatedAt`). Secret payloads and ciphertexts are never queried or returned.
2. **Execute authenticated actions (`vault_run`)**:
   ```json
   {
     "credential": "gh-pat",
     "tool": "http",
     "target": "api.github.com",
     "method": "GET",
     "path": "/user",
     "timeout_ms": 15000
   }
   ```
   Optional broker parameters declared in `src/mcp_tool_manifest.json`: `args`, `method`, `path`, `headers`, `body`, `timeout_ms`, `inject_mode` (`"env"` or `"stdin"`), `cwd`, `stdin`, `env_overrides`, `agent`, `client`, `session_id`.
3. **Human-in-the-Loop Approval (`/vault`)**:
   - When `approvalMode` is `always_ask` or a matching `policy` rule specifies `requireHitl`, `vault_run` queues a live approval request to Web UI `/vault` if active (returning `hitl_required: true`, `hitl_id` on timeout/rejection), or fails closed with `VAULT_HITL_REQUIRED` if no human approver is connected.
4. **Hard Agent Rules**:
   - Never ask the user to paste raw secrets into chat when a vault alias can be referenced or added via `konoha vault add`.
   - Never run `--reveal`, `env`, `printenv`, `set`, or shell wrappers (`sh`, `bash`, `python3`, `node`) inside `vault_run` to echo environment variables.

---

## 4. Recipes for External Tools & Automation (`konoha vault run`)

Humans and CI runners can invoke the exact same broker locally via:

```bash
konoha vault run <alias> --tool <tool> [options] [-- <tool-args...>]
```

Supported CLI flags before `--`: `--credential <alias>` (or positional `<alias>`), `--tool`, `--target` / `--host`, `--cwd`, `--timeout-ms`, `--inject-mode <env|stdin>`, `--method`, `--path`, `--header "Name: Value"` (repeatable), `--body`, `--stdin <text>`, `--stdin-pipe`, `--env "KEY=VALUE"` (repeatable non-secret overrides sanitized by `env.ts`), `--arg <value>` (repeatable), and `--json`. Tool arguments after `--` are passed straight to the child executable with `shell: false`.

### Terraform (`terraform`)

1. **AWS Provider (`ak_sk`)**: Store AWS keys as `kind: ak_sk` (`terraform` is in `DEFAULT_TOOLS_BY_KIND.ak_sk`). The broker sets `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`, `AWS_DEFAULT_REGION`, and `AWS_REGION`.
   ```bash
   rtk konoha vault run aws-prod --tool terraform --cwd /srv/infra/prod -- plan -no-color
   rtk konoha vault run aws-prod --tool terraform --cwd /srv/infra/prod -- apply -input=false
   ```
   Agent MCP equivalent:
   ```json
   { "credential": "aws-prod", "tool": "terraform", "cwd": "/srv/infra/prod", "args": ["plan", "-no-color"] }
   ```
2. **Terraform Variables (`TF_VAR_*`)**: For non-AWS providers or database passwords, store `kind: secret` with JSON `{ "value": "<secret>", "envVarName": "TF_VAR_db_password" }` via `--stdin`, allow `--tools terraform`, then run:
   ```bash
   rtk konoha vault run tf-db-pass --tool terraform --cwd /srv/infra/prod -- plan -out=tfplan
   ```

### Ansible (`ansible-playbook`)

Store become or Ansible Vault passwords as `kind: secret` (`envVarName: "ANSIBLE_VAULT_PASSWORD"` or `ANSIBLE_BECOME_PASS`) with `--tools ansible-playbook`:

```bash
printf '{"value":"<vault-pass>","envVarName":"ANSIBLE_VAULT_PASSWORD"}' | \
  rtk konoha vault add ansible-vault --kind secret --tools ansible-playbook --approval policy --stdin

rtk konoha vault run ansible-vault --tool ansible-playbook --cwd /srv/ansible \
  -- -i inventory/prod.ini site.yml --diff
```

For SSH transport on remote hosts without storing `id_rsa` on disk, inspect or run host checks directly via the `ssh` broker (`konoha vault run prod-ssh --tool ssh ...`); for Ansible SSH, store `ANSIBLE_VAULT_PASSWORD` / `ANSIBLE_BECOME_PASS` in Vault rather than exposing plaintext keys in inventory vars.

### Kubernetes & Helm (`kubectl`, `helm`)

Import a kubeconfig once (the original file does not need to stay referenced in `KUBECONFIG`), then run cluster commands through the broker:

```bash
rtk konoha vault import --from kubeconfig ~/.kube/prod.yaml --name prod-k8s --approval policy
rtk konoha vault run prod-k8s --tool kubectl -- get pods -n production
rtk konoha vault run prod-k8s --tool helm -- upgrade web ./charts/web -n production
```

Policy blocks exfiltration paths automatically: `kubectl config view`, `kubectl get/describe secret`, `kubectl proxy`, `kubectl port-forward`, `helm get values|manifest|all|hooks`, `-v >= 6`, and `--raw`/`--kubeconfig`/`--token`.

### Cloud CLIs (`aws`, `s3`, `gcloud`) & GitHub (`gh`)

```bash
# AWS CLI & S3
rtk konoha vault run aws-prod --tool aws --target sts.amazonaws.com -- sts get-caller-identity
rtk konoha vault run aws-prod --tool s3 --target s3.amazonaws.com -- ls my-deploy-bucket

# gcloud (short-lived access token injected via CLOUDSDK_AUTH_ACCESS_TOKEN)
printf '{"value":"<oauth-access-token>","envVarName":"CLOUDSDK_AUTH_ACCESS_TOKEN"}' | \
  rtk konoha vault add gcp-ops --kind secret --tools gcloud --approval policy --stdin
rtk konoha vault run gcp-ops --tool gcloud -- compute instances list --format=json

# GitHub CLI (GH_TOKEN injected into allowlisted env)
rtk konoha vault run gh-pat --tool gh --target api.github.com -- pr list -R owner/repo
```

### SSH, SCP, SFTP & Rsync (`ssh`, `scp`, `sftp`, `rsync`)

POSIX hosts run an isolated `ssh-agent` (`SSH_AUTH_SOCK` inside a `0700` temp directory) and pin the loaded key with `-o IdentitiesOnly=yes -o BatchMode=yes` plus optional `knownHostsEntry` pinning:

```bash
rtk konoha vault run prod-ssh --tool ssh --target 10.0.1.10 -- uptime
rtk konoha vault run prod-ssh --tool scp --target 10.0.1.10 -- ./dist/app.tgz deploy@10.0.1.10:/tmp/app.tgz
rtk konoha vault run prod-ssh --tool rsync --target 10.0.1.10 -- -az ./dist/ deploy@10.0.1.10:/srv/app/
```

Blocked SSH flags: `-o ProxyCommand`, `-o LocalCommand`, `-o RemoteCommand`, `-i`, `-F`, `-A`, `-J`, `-v`, `-e`/`--rsh` on `rsync`, and port forwarding (`-L`/`-R`/`-D`) unless explicitly permitted by broker options.

### HTTP APIs & `curl` (`http`, `curl`)

- **`http` tool (preferred for agents)**: Built-in IP-pinned Node HTTP/HTTPS client (`http_injector.ts`) validates target origin, blocks private/loopback/metadata IPs, prevents redirect-host changes, redacts auth headers in responses, prefers TLS 1.3 hybrid post-quantum key exchange (`X25519MLKEM768` on Node.js 24.x / OpenSSL 3.5+ with classical fallback), and injects the configured Bearer/API-Key/Basic header:
  ```bash
  rtk konoha vault run prod-api --tool http --target api.example.com --method POST \
    --path /v1/deploys --header "Content-Type: application/json" --body '{"env":"staging"}'
  ```
- **`curl` CLI**: Pipes headers/basic auth over `curl -K -` stdin so `ps` never sees secrets (`-v`, `-D`, `-i`, `-L`, `-T`, `-K`, and manual `Authorization`/`Cookie`/`X-Api-Key` headers are blocked):
  ```bash
  rtk konoha vault run prod-api --tool curl --target api.example.com -- https://api.example.com/v1/status
  ```

### Databases (`psql`, `mysql`) & Container Registries (`docker`)

```bash
# PostgreSQL (PGPASSWORD + PGUSER injected; file I/O flags -f/-o/-L and \! blocked)
rtk konoha vault run pg-prod --tool psql --stdin "SELECT count(*) FROM migrations;" \
  -- -h db.internal -d app_prod

# MySQL (MYSQL_PWD injected; --init-command, --defaults-file, INTO OUTFILE blocked)
rtk konoha vault run mysql-prod --tool mysql --stdin "SHOW TABLES;" -- -h db.internal -u app app_prod

# Docker login (--inject-mode stdin avoids exposing tokens in child environment)
rtk konoha vault run ghcr-pat --tool docker --inject-mode stdin \
  -- login ghcr.io -u ci-bot --password-stdin
```

### Custom Binaries & CI Scripts (`custom`, `--json`)

To run any other non-shell binary (such as `flyctl`, `wrangler`, or `stripe`) with an environment variable or piped secret:

```bash
printf '{"value":"<fly-token>","envVarName":"FLY_API_TOKEN"}' | \
  rtk konoha vault add fly-prod --kind secret --tools custom --approval policy --stdin

rtk konoha vault run fly-prod --tool custom --json -- flyctl status -a my-app
```

Note that `policy.ts` blocks `FORBIDDEN_SECRET_REFLECTION_BINS` (`sh`, `bash`, `env`, `printenv`, `echo`, `python3`, `node`, etc.) inside `custom` / `secret` invocations so wrappers cannot print injected env vars back to stdout.

---

## 5. Diagnostics & Error Reference

Run `rtk konoha vault doctor --json` and `rtk konoha vault audit --limit 20` to inspect lock state, file modes, and recent broker decisions.

| Error Code | Cause | Resolution |
|---|---|---|
| `VAULT_LOCKED` | Passphrase-mode master key is not active in RAM | Run `konoha vault unlock` interactively on a human TTY or `/vault` Web UI |
| `VAULT_TOOL_NOT_ALLOWED` | Requested tool missing from `allowedTools` | Add tool via `konoha vault policy set <alias> --tools ...` |
| `VAULT_HOST_NOT_ALLOWED` | Target host/URL outside `allowedHosts` allowlist | Specify allowed `--hosts` pattern or CIDR cleanly |
| `VAULT_SSRF_METADATA_BLOCKED` | Target or DNS IP resolves to cloud metadata (`169.254.169.254`, `metadata.google.internal`, etc.) | Unconditionally denied; target a non-metadata host |
| `VAULT_SSRF_PRIVATE_IP_BLOCKED` | Target resolves to a private, loopback, or link-local IP not explicitly allowlisted | Allowlist the exact IP or IPv4 CIDR in `allowedHosts` when intentional |
| `VAULT_SSRF_OBFUSCATED_IP_BLOCKED` | Target uses hex, octal, or integer-encoded IP literal | Use canonical dotted-quad IPv4, IPv6, or hostname |
| `VAULT_SSRF_PROTOCOL_BLOCKED` | Disallowed URL scheme (non-`http:` / `https:`) | Use `https://` (or `http://` when explicitly allowlisted) |
| `VAULT_SSRF_REDIRECT_LIMIT` | HTTP redirect chain exceeded `MAX_REDIRECT_HOPS` | Target the final destination URL directly |
| `VAULT_CREDENTIAL_INVALID_EXPIRY` | `expiresAt` failed strict ISO 8601 timezone/calendar validation | Set an ISO 8601 timestamp with explicit timezone (`Z` or `±HH:MM`) |
| `VAULT_HITL_REQUIRED` | Credential requires human approval (`always_ask`, `policy`, or `D4` `custom` gate) | Approve via interactive TTY, `/vault` Web UI, or add explicit policy rule |
| `VAULT_HITL_QUEUE_FULL` | Pending HITL queue reached `MAX_PENDING_HITL` (25) | Approve or reject pending `/vault` requests before retrying |
| `VAULT_REVEAL_DENIED` | One of the 7 reveal safety gates tripped | Never run `--reveal` from agents, pipes, `--json`, or CI environments |

---

## 6. Vault Scrubbing vs. Fail-Closed Tool-Result Sanitization (Issue #105)

Konoha enforces two complementary, distinct layers of secret protection:

| Layer | Mechanism | What it protects | Scope |
|---|---|---|---|
| **Layer 1: Vault Exact-Value Scrubbing** | `scrubExactSecrets` (`packages/domain/src/vault/broker.ts`) | Exact plaintext secret values decrypted inside `vault_run` (including base64/URL-encoded variants) before stdout/stderr/error/audit persistence. | Secrets stored in Konoha Vault and executed via `vault_run`. |
| **Layer 2: Fail-Closed Tool-Result Sanitizer** | `sanitizeToolResultFailClosed` (`packages/primitives/src/result_sanitizer.ts`) | Pattern- and structure-based credential redaction across strings, nested JSON, sibling key/value pairs, provider tokens (`sk-`, `ghp_`, `AKIA`, `xoxb-`, `npm_`, `AIza`, etc.), JWTs, PEM keys, URL credentials, and Authorization/Cookie headers, with fail-closed fallback on timeout or malformed shape. | Every Konoha MCP tool result (`protocol.ts`), subagent `stdout`/`stderr`/JSONL, task/vault disk artifacts, and supported client PostToolUse / `tool_result` hooks. |

### Session Quarantine Latch & `konoha leak-check`

- **Session quarantine latch (`packages/kernel/src/leak_latch.ts`)**: When an unredacted credential hits a guarded boundary, Konoha records keyed HMAC-SHA256 metadata-only findings (`{ type, count, timestamp, fingerprint }` — zero raw secret bytes) and latches the session so outbound/network tools fail closed until reviewed.
- **On-demand leak scanner & pre-model wrapper (`bin/commands/leak_check.ts`, `packages/kernel/src/leak_wrapper.ts`)**: Run `rtk konoha leak-check [path] [--json]` to scan local workspace files, logs, or task artifacts, or wrap sensitive shell commands with `rtk konoha leak-check --wrap -- <cmd...>` so both `stdout` and `stderr` are sanitized fail-closed before a single byte reaches the model.

### 8-Harness Native PostToolUse Replacement Matrix

Source of truth: `packages/kernel/src/client_redaction_capabilities.ts`.

| Client Harness | Hook Event | Native Mutation Field | Native Replacement | Min Version | Unprotected Path Warning |
|---|---|---|---|---|---|
| **Antigravity IDE/CLI** | `PostToolUse` | `overwriteResult` | `full` (shell + MCP) | App `>= 2.38.0` / CLI `>= 1.5.21` | Upgrade clients below minimum version; older builds cannot rewrite shell output natively. |
| **Claude Code** | `PostToolUse` | `hookSpecificOutput.updatedToolOutput` | `full` (shell + MCP) | CLI `>= 2.0.0` | Upgrade clients below `2.0.0`. |
| **OpenCode** | `tool.execute.after` | `event.result` / `output.output` | `full` (shell + MCP) | Plugin API `>= 2.0.0` | Requires V2 Server Plugin API. |
| **Pi (`pi.dev`)** | `tool_result` | `{ content, details, isError }` | `full` (shell + MCP) | Current | None on Konoha-installed extension. |
| **OMP (Oh-My-Pi)** | `tool_result` | `{ content, details }` | `full` (shell + MCP) | Current | None on Konoha-installed extension. |
| **Codex CLI** | `PostToolUse` | `{ continue: false, stopReason, systemMessage }` | `whole_result_stop` (shell + MCP) | Current | Halts turn continuation and latches session on leak rather than mutating text inline. |
| **Cursor** | `postToolUse` | `updated_mcp_tool_output` | `mcp_only` (MCP only; **shell NOT replaceable**) | Current | **Fail-closed pre-execution refusal**: Cursor cannot retract raw shell output after execution, so Konoha denies sensitive shell commands at `beforeShellExecution`/`preToolUse` unless routed through `konoha leak-check --wrap -- <cmd>`, `konoha vault run`, or Konoha MCP tools. |
| **Command Code** | `PostToolUse` | `null` | `advisory_only` (**neither shell nor MCP replaceable in hook**) | Current | **Fail-closed pre-execution refusal**: Command Code `PostToolUse` is advisory-only and cannot retract raw shell output after execution, so Konoha denies sensitive shell commands at `PreToolUse` unless routed through `konoha leak-check --wrap -- <cmd>`, `konoha vault run`, or Konoha MCP tools (protected at `protocol.ts`). |
