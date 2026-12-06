# Telegram Bot Integration Guide: Remote Notifications & Inbound Prompting

**Konoha MCP Version:** v2.2.28  
**Module:** `packages/adapters/src/telegram/` (re-exported via `src/telegram/`)  
**CLI Interface:** `konoha telegram <command>` (`bin/commands/telegram.ts`)  
**Web UI Route:** `/remote` (`http://127.0.0.1:1404/remote`)

---

## 1. Overview

Konoha's Telegram integration provides remote visibility and control over your local coding agent directly from your smartphone or desktop Telegram app.

### Key Capabilities
- **One-Way Notification Mode**: Automatically delivers real-time task completion reports, execution duration, token savings telemetry (60%-90%), and Kage Reviewer confidence scores. When you work locally on your laptop, terminal, or IDE, any task that passes Kage Final Gate Review (`APPROVED` with 100/100 zero-slop score and ≥98% confidence) automatically dispatches an outbound Telegram notification to your phone.
- **Two-Way Remote Prompting Mode**: Fully prompt and control your workstation from Telegram chat. Accepts commands (`/run <task>`, `/session`, `/kage`, `/status`, `/savings`, `/cancel`) via Native Long Polling and forwards prompts to your active terminal agent.
- **Zero-Port Security**: Uses outbound HTTPS Long Polling (`getUpdates`) directly to `api.telegram.org`. No public ports or incoming webhooks are opened on your workstation.
- **Chat ID Whitelist Invariant**: Drops all unauthorized messages immediately. Only your verified numeric Telegram ID can trigger tasks.
- **Zero Emojis in Task Reports**: Structured outbound task reports from `packages/adapters/src/telegram/notifier.ts` use plain bracketed tags (`[KONOHA TASK REPORT]`, `[SUCCESS]`, `[KAGE REVIEW GATE PASSED]`) with zero emojis. Interactive command replies in `packages/adapters/src/telegram/poller.ts` use HTML formatting with status icons.

<p align="center">
  <img src="../assets/konoha-telegram-flow.webp" alt="Telegram Remote Workflow & Kage Gate Notifier" width="100%" />
</p>

---

## 2. Initial Setup: Bot Token & Chat ID

### Step 1: Create Your Bot with @BotFather
1. Open Telegram and search for `@BotFather`.
2. Send `/newbot`.
3. Choose a friendly display name (e.g., `My Konoha Worker`).
4. Choose a unique username ending in `bot` (e.g., `my_konoha_worker_bot`).
5. BotFather will provide your **HTTP API Token** (e.g. `123456789:AAExampleBotTokenPlaceholder...`).

### Step 2: Retrieve Your Personal Numeric Chat ID
1. Search for `@userinfobot` in Telegram and send `/start`.
2. It will reply with your personal numeric user ID (e.g. `123456789`).
3. **Important**: Open your newly created bot in Telegram and tap **Start** (or send `hello`). This grants the bot permission to message you.

---

## 3. Configuration

### Via CLI
```bash
# Configure credentials and mode
konoha telegram config --token "<BOT_TOKEN>" --chat-id "<YOUR_NUMERIC_ID>" --mode two_way

# Enable integration
konoha telegram enable

# Send a verification test ping to your phone
konoha telegram test

# Test outbound Kage review gate notification
konoha telegram notify-kage "Kage Review Gate verified: APPROVED (100% confidence, 0 AI slop findings)."

# Inspect current config and local poller state
konoha telegram status

# Show all implemented CLI subcommands
konoha telegram help
```

Implemented subcommands in `bin/commands/telegram.ts`: `status`, `config`, `enable`, `disable`, `test`, `notify-kage` (alias `test-gate`), `start-poller`, `stop-poller`, and `help`.

> [!WARNING]
> **Two-Way Polling Currently Requires Web UI Activation**: Running `konoha telegram start-poller` exits immediately, and `konoha ui` does not auto-start polling after a restart. Use the Web UI workaround in [Section 7](#7-poller-lifecycle--known-limitations-verified-behavior) until the proposed lifecycle fix lands.

### Via Web UI
1. Navigate to `http://localhost:1404/remote`.
2. Under **Telegram Bot**:
   - Choose **One-Way** (Alerts Only) or **Two-Way** (Alerts + Inbound Prompting).
   - Enter your Bot Token and Authorized Chat ID.
   - Click **Save Settings** and **Enable Integration**.
   - Click **Send Test Ping** to verify delivery.

---

## 4. Prompting from Telegram (Two-Way Mode)

When configured in **Two-Way Mode**, you can send tasks to your workstation using standard messages or commands:

### Natural Language Prompt
Send any plain message directly to the bot:
```text
fix type error in packages/kernel/src/auth.ts and run tests
```
*Konoha responds immediately:*
```text
[QUEUED #task_m1n4b] Task accepted.
Prompt: "fix type error in packages/kernel/src/auth.ts and run tests"
Status: Forwarded to local terminal agent.
```

### Dedicated Slash Commands
| Command | Description | Example |
|---|---|---|
| `/session` | View numbered list of active client workspaces & sessions | `/session` |
| `/session <number>` | Switch target client session & workspace | `/session 2` |
| `/session create <client> <path>` | Register and target a client session & directory | `/session create agy /home/user/projectA` |
| `/session delete <number>` | Remove an inactive session from the list | `/session delete 3` |
| `/kage <prompt>` | Direct dispatch to Village Leader (Architecture & security audit) | `/kage audit auth flow` |
| `/anbu <prompt>` | Direct dispatch to Anbu (Backend, DevOps, bug fixing) | `/anbu fix connection leak` |
| `/jonin <prompt>` | Direct dispatch to Elite Builder (UI/UX, frontend components) | `/jonin build hero carousel` |
| `/genin <prompt>` | Direct dispatch to Scout (Codebase exploration & dependency mapping) | `/genin trace session flow` |
| `/chunin <prompt>` | Direct dispatch to Intel Ninja (Web research & docs lookup) | `/chunin research cloudflare api` |
| `/tokubetsu_jonin <prompt>` | Direct dispatch to Scribe (Tech docs, API specs & reports) | `/tokubetsu_jonin update api docs` |
| `/sannin <prompt>` | Direct dispatch to Master Orchestrator (Triage & planning) | `/sannin plan refactoring` |
| `/akatsuki <prompt>` | Direct dispatch to Security Specialist (Red/Blue-team operations) | `/akatsuki audit auth surface` |
| `/yamanaka <prompt>` | Direct dispatch to 3D Specialist (Generative 3D, Blender refinement) | `/yamanaka render a low-poly lantern` |
| `/run <task>` | Explicitly dispatch an autonomous coding prompt | `/run optimize sqlite query index` |
| `/status` | View recent workspace tasks and active status | `/status` |
| `/savings` | Check today's token reduction metrics | `/savings` |
| `/approval [list|<id>]` | List pending human-in-the-loop approvals or inspect one | `/approval list` |
| `/approve <task_id>` | Approve the plan gate or the delivery gate | `/approve task-4821` |
| `/reject <task_id>` | Reject the plan gate or the delivery gate | `/reject task-4821` |
| `/doctor` | Run environment and 3D-toolchain diagnostics | `/doctor` |
| `/cancel` | Cancel currently pending queued task | `/cancel` |
| `/help` | View command cheatsheet | `/help` |

> [!NOTE]
> **Plain Text Prompts**: Plain messages without a slash prefix enqueue directly as autonomous task prompts.
>
> **Shell Access**: The `/sh` passthrough was removed in 2.2.1. Sending `/sh` returns a removal notice because agents run commands through their own bounded tool surface rather than a Telegram-issued interactive shell.
>
> **Security Guardrails**: Every agent-issued command still passes `isDangerousCommand`, which blocks `rm -rf /`, `mkfs`, `dd`, `drop database`, and `truncate table`.

---

## 5. Sample Task Completion Report

Once your local agent finishes execution and passes Kage verification, Telegram delivers the completion report:

```text
[KONOHA TASK REPORT]
Task: Rate limiting added to /api/auth
Status: [SUCCESS]
Duration: 4.8s
Files Modified:
- src/web_server.ts
- tests/test_auth.ts
Token Reduction: 96.2% Saved
Kage Confidence: 100% Passed
AI Slop Findings: 0 (100/100 Gate)

Remote Dashboard: https://konoha.yourdomain.com
```

---

## 6. Architecture & Security Invariants

1. **Outbound HTTPS Only**:
   Konoha connects to Telegram via outbound TLS calls (`getUpdates`). No inbound firewall holes or port forwarding needed.
2. **Whitelist Protection**:
   `chat_id` validation occurs before message parsing. Unrecognized senders are silently ignored.
3. **Queue Resilience**:
   Incoming prompts are stored in SQLite `prompt_queue` and mirrored to `~/.konoha/inbox/<session>.json`. If your workstation sleeps, prompts are preserved and processed upon wake-up.

---

## 7. Poller Lifecycle & Known Limitations (Verified Behavior)

All inbound two-way commands — including `/run`, `/status`, `/approve`, `/reject`, and `/yamanaka <prompt>` (`packages/adapters/src/telegram/poller.ts`) — depend on an active `getUpdates` long-polling loop. Across `v2.2.26`–`v2.2.28`, that loop keeps four verified lifecycle limitations across the CLI and Web UI server:

### How Polling Runs Today
- **Web UI server owns the active loop**: `packages/adapters/src/http/web/controllers/services_integrations.ts` calls `await poller.stopPoller(); poller.startPoller();` inside the live `konoha ui` process whenever you submit `POST /api/v1/telegram/config` (with `enabled`, `mode === 'two_way'`, and `bot_token`) or `POST /api/v1/telegram/enable`.
- **No auto-start on Web UI boot or restart**: `packages/adapters/src/http/web_server.ts` (`instance.start()`, `instance.stop()`, and `startWebServer()`) starts `activityWatcher` and recovers orphaned 3D jobs, but it never starts the Telegram poller on boot and never calls `stopPoller()` on shutdown. After every `konoha ui` restart or reboot, SQLite `telegram_config` still stores `enabled = 1` and `mode = 'two_way'`, yet `GET /api/v1/telegram/config` reports `poller_running: false` and inbound Telegram messages go unread.
- **CLI `start-poller` exits right away**: `bin/commands/telegram.ts` calls `tgPoller.startPoller()` (which returns `void` and launches `_runPollLoop()` asynchronously in-process), prints `Telegram polling listener started.`, and returns. `apps/cli/src/cli.ts` then calls `flushStdStreamsAndExit(0)` (`process.exit(0)`), killing the polling loop before it can stay alive.
- **CLI `status` and `stop-poller` only inspect process-local RAM**: `packages/adapters/src/telegram/poller.ts` holds `let isRunning = false` solely in module memory. Every `konoha telegram status` invocation runs in a fresh CLI process where `isRunning` starts as `false`, so it prints `Poller: Stopped` even while `konoha ui` is polling. Likewise, `konoha telegram stop-poller` only flips the short-lived CLI process's flag and leaves any poller inside `konoha ui` untouched. `konoha telegram enable` writes `enabled = 1` to SQLite without starting polling; `konoha telegram disable` writes `enabled = 0`, which stops a running server loop on its next poll tick (up to 15 seconds).

### Reproduction Steps (Current Bug)

**Case A — CLI `start-poller` exits and `status` reports Stopped:**
1. Configure two-way mode and enable it:
   ```bash
   konoha telegram config --token "<BOT_TOKEN>" --chat-id "<CHAT_ID>" --mode two_way --enable
   ```
2. Start polling from the CLI:
   ```bash
   konoha telegram start-poller
   ```
   Observed: prints `Telegram polling listener started.` and exits with status `0`. No background polling process remains.
3. Check status right afterward:
   ```bash
   konoha telegram status
   ```
   Observed: prints `Enabled: Yes [ACTIVE]` and `Mode: Two-Way`, but `Poller: Stopped`. Sending `/status` or `/yamanaka` in Telegram yields no reply and adds nothing to `prompt_queue`.

**Case B — Web UI restart stops inbound polling:**
1. Run `konoha ui`, open `http://127.0.0.1:1404/remote`, save Two-Way credentials, and click **Enable Integration**. `POST /api/v1/telegram/enable` returns `poller_running: true` and inbound commands work.
2. Restart `konoha ui`.
3. Refresh `/remote` or call `GET /api/v1/telegram/config`.
   Observed: `enabled: 1`, `mode: "two_way"`, and `poller_running: false`. Inbound Telegram messages are no longer picked up until re-triggered.

### Current Workaround (Verified)
1. Keep `konoha ui` running as the host process for two-way polling.
2. After every `konoha ui` start or workstation reboot, open `http://127.0.0.1:1404/remote` and either click **Save Settings** (`POST /api/v1/telegram/config`) or toggle **Disable** then **Enable** (`POST /api/v1/telegram/enable`).
3. Confirm live polling by checking `poller_running: true` on `GET /api/v1/telegram/config` (or the `/remote` UI badge) and sending `/help` or `/status` to the bot. Do not rely on `konoha telegram status` to judge whether the Web UI poller is running.

---

## 8. Troubleshooting

| Observed Symptom | Verified Cause | Action |
|---|---|---|
| `konoha telegram start-poller` prints started, then exits | `bin/commands/telegram.ts` returns immediately and `apps/cli/src/cli.ts` calls `process.exit(0)` | Use the Web UI `/remote` workaround above until the lifecycle fix ships |
| `konoha telegram status` always prints `Poller: Stopped` | `isPollerRunning()` reads an in-memory boolean inside a new CLI process | Check `GET /api/v1/telegram/config` (`poller_running`) instead |
| Inbound commands (`/run`, `/status`, `/yamanaka`) stop after restarting `konoha ui` | `packages/adapters/src/http/web_server.ts` does not auto-start polling on boot | Re-save or toggle Enable in `http://127.0.0.1:1404/remote` |
| Telegram bot ignores messages from a user | `chat_id` does not match the configured whitelist in `telegram_config` | Check stderr for `Dropped message from unauthorized chat ID` and verify numeric ID via `@userinfobot` |
| Outbound test ping returns HTTP `429` from Konoha Web API | `POST /api/v1/telegram/test` enforces a 3-second cooldown | Wait 3 seconds and retry |

---

## 9. Proposed Fix Design (Not Yet Implemented)

> [!NOTE]
> **Status: Proposed — Not Yet Implemented.** None of the lifecycle hooks, lockfiles, or persistent CLI modes below exist in the current codebase yet. Do not run unimplemented CLI flags against v2.2.28.

### Proposed Server Lifecycle Hooks (`packages/adapters/src/http/web_server.ts`)
- **Startup auto-resume**: Inside `instance.start()`, after `_startServer(...)` binds, load `tgConfig.getTelegramConfig()`. When `enabled === 1`, `mode === 'two_way'`, and `bot_token` is present, start the poller automatically unless an explicit test opt-out (such as `KONOHA_DISABLE_TELEGRAM_AUTOSTART=1`) is set. Catch and log startup failures without blocking the HTTP server.
- **Graceful shutdown**: Inside `instance.stop()`, await `tgPoller.stopPoller()` before closing the HTTP server so active `getUpdates` requests abort via `AbortController`. Wire `SIGINT` and `SIGTERM` in the standalone `web_server.ts` entrypoint to call `instance.stop()`.

### Proposed Persistent CLI Poller & Cross-Process State (`bin/commands/telegram.ts`, `packages/adapters/src/telegram/poller.ts`)
- **Persistent CLI execution**: Replace the fire-and-exit `start-poller` handler with either a foreground polling loop that stays alive until `SIGINT`/`SIGTERM`, a detached background daemon process, or an authenticated handoff to a running `konoha ui` instance. Refuse to start with a non-zero exit code when disabled, in `one_way` mode, or missing `bot_token`.
- **Single-owner PID/heartbeat state**: Persist active poller ownership (`pid`, owner process type, start timestamp, last poll heartbeat) on disk or in SQLite so only one process calls `getUpdates` at a time (preventing Telegram HTTP `409 Conflict` errors), stale locks from crashed processes self-heal via PID liveness checks, `konoha telegram status` reports actual cross-process state, and `konoha telegram stop-poller` stops the active poller cleanly.

### Planned Verification Steps (Once Implemented)
1. **Automated lifecycle tests** (pointed at a local mock `KONOHA_TELEGRAM_API_URL`):
   - `web_server.ts` auto-starts polling on boot when `enabled = 1` and `mode = 'two_way'`, skips auto-start when disabled or `one_way`, and leaves `isPollerRunning() === false` after `instance.stop()`.
   - Persistent CLI poller refuses invalid config with exit code `1`, stays alive, enqueues a mocked `/status` and `/yamanaka` update into `prompt_queue`, reports `Running` from a separate `konoha telegram status` process, rejects a duplicate second poller, and stops cleanly on `stop-poller` or `SIGTERM`.
2. **Existing regression suites & static gates**:
   - `pnpm build:ts && pnpm typecheck` (`0` errors)
   - `tests/test_telegram_integration.ts`, `tests/test_telegram_agent_parity.ts`, `tests/test_telegram_approval.ts`, `tests/test_telegram_no_sh.ts`, `tests/test_telegram_session_manager.ts`, and `tests/test_docs_currency.ts`
   - `npx aislop scan` on modified files (`0` errors, `0` warnings)
3. **End-to-end restart check**:
   - Restart `konoha ui`, confirm `GET /api/v1/telegram/config` returns `poller_running: true` without touching `/remote`, and send `/status` from Telegram to verify immediate round-trip response.
