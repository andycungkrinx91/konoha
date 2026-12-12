# Konoha Zero-Leakage Credential Vault Guide

Operator and agent guide for storing, scoping, and running encrypted credentials through Konoha's Zero-Leakage Credential Vault across all 8 supported coding clients, the CLI (`konoha vault`), the interactive TUI, the Web Console (`/vault`), and external DevOps tools.

---

## 1. Security Architecture & Threat Model

Konoha keeps plaintext secrets out of agent context windows, tool arguments, logs, and shell histories by isolating secret storage from brokered execution:

1. **Authenticated AES-256-GCM Storage (`vault_credentials`)**: Every secret payload is encrypted at rest in SQLite with a unique 96-bit IV, 128-bit auth tag, and Additional Authenticated Data (AAD) bound to `{ name, kind, keyVersion }`. Ciphertext rows cannot be transplanted across credential aliases.
2. **Master Key Modes (`keyfile` vs. `passphrase`)**:
   - **Keyfile / Keychain mode (default)**: 256-bit random master key in OS keychain or `~/.konoha/.vault_key` (`0600`).
   - **Passphrase mode (`konoha vault unlock --init`)**: `scrypt` key derivation with a timing-safe verifier (`~/.konoha/.vault_verifier`); the derived key resides in RAM only until `konoha vault lock` or TTL expiry.
3. **Pre-Decryption Policy Engine (`packages/domain/src/vault/policy.ts`)**: Before any payload is decrypted, `evaluateVaultPolicy` checks credential expiry, `allowedTools`, `allowedHosts` (exact host, IPv4 CIDR, or wildcard), per-tool anti-exfiltration flag rules, and HITL approval rules (`always_allow`, `policy`, `always_ask`).
4. **Strict Environment & SSRF Boundaries (`env.ts`, `ssrf.ts`)**: Child processes never inherit host credentials (`AWS_*`, `KUBECONFIG`, `SSH_AUTH_SOCK`, `GH_TOKEN`, `KONOHA_MASTER_KEY`, proxy variables, or dynamic linker variables such as `LD_PRELOAD` and `NODE_OPTIONS`). HTTP targets undergo scheme, private-IP/metadata (`169.254.169.254`), DNS-rebinding, and redirect-origin checks.
5. **Ephemeral Zero-Wipe Injection & Two-Way Scrubbing (`injectors.ts`, `broker.ts`)**:
   - Temporary files (kubeconfigs, askpass helpers, ephemeral `ssh-agent` sockets) are written inside a private `0700` temp directory (`0600` files, `icacls` restricted on Windows), overwritten with zero bytes + `fsync`, and unlinked inside `finally` and `process.on('exit')`.
   - `stdout`, `stderr`, command summaries, and error messages are scrubbed against every extracted secret string (`scrubExactSecrets`), decrypted buffers are zeroed via `zeroBuffers`, and every run writes a redacted row to `vault_audit`.
6. **Hard Exfiltration Locks**:
   - CLI rejects secret flags on `argv` (`--secret`, `--password`, `--passphrase`, `--token`, `--api-key`, `--private-key`, `--key`, `--secret-key`, `--value`, `-p`).
   - `konoha vault view --reveal` enforces 7 fail-closed gates: human interactive TTY, no `--json`, no `CI` env vars, no agent env vars (`KONOHA_AGENT`, `CLAUDECODE`, `CODEX_SANDBOX`, etc.), no active workflow session, exact alias re-entry, and passphrase re-verification.
   - Tier A file guardrails block agents on all 8 clients from directly reading `.env*`, `*.pem`, `*.key`, `~/.ssh/*`, `~/.aws/credentials`, `~/.kube/config`, `~/.konoha/.vault_*`, and `~/.konoha/konoha.db`.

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
| `ssh_key` | `username`, `privateKeyPem`, `passphrase?`, `defaultPort?`, `knownHostsEntry?` | `ssh`, `scp`, `sftp`, `rsync` | POSIX ephemeral `ssh-agent` (`SSH_AUTH_SOCK`) + `-o IdentitiesOnly=yes`; Windows `0600` ACL keyfile |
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
   Returns only `ok`, `locked`, `mode`, and metadata (`name`, `kind`, `description`, `approvalMode`, `allowedHosts`, `allowedTools`, `expiresAt`, `lastUsedAt`, `keyVersion`). Secret payloads and ciphertexts are never queried or returned.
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

Supported CLI flags before `--`: `--tool`, `--target` / `--host`, `--cwd`, `--timeout-ms`, `--inject-mode <env|stdin>`, `--method`, `--path`, `--header "Name: Value"` (repeatable), `--body`, `--stdin <text>`, `--stdin-pipe`, `--env "KEY=VALUE"` (repeatable non-secret overrides sanitized by `env.ts`), `--arg <value>` (repeatable), and `--json`. Tool arguments after `--` are passed straight to the child executable with `shell: false`.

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

- **`http` tool (preferred for agents)**: Built-in Node `fetch` validates target origin, blocks private/loopback/metadata IPs, prevents redirect-host changes, redacts auth headers in responses, and injects the configured Bearer/API-Key/Basic header:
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
| `VAULT_SSRF_BLOCKED` | Target resolves to cloud metadata or private/loopback IP | Use public/approved endpoint (metadata IPs are always denied) |
| `VAULT_HITL_REQUIRED` | Credential requires human approval (`always_ask` / `policy`) | Approve via interactive TTY, `/vault` Web UI, or set policy when appropriate |
| `VAULT_REVEAL_DENIED` | One of the 7 reveal safety gates tripped | Never run `--reveal` from agents, pipes, `--json`, or CI environments |
