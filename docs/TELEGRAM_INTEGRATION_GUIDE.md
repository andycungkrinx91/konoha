# Telegram Bot Integration Guide: Remote Notifications & Inbound Prompting

**Konoha MCP Version:** v2.2.32  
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

> [!NOTE]
> **v2.2.31 Two-Way Lifecycle Restored:** `konoha ui start` automatically starts the Telegram `getUpdates` poller, registers `telegram/notifier` on `taskNotificationBus`, and starts `queueWorker` on boot whenever `enabled === 1`, `mode === 'two_way'`, and `bot_token` is configured (unless `KONOHA_DISABLE_TELEGRAM_POLLER=1`). Standalone `konoha telegram start-poller` and `konoha queue start-worker` also run persistently in the foreground until `SIGINT`/`SIGTERM`.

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
| `/yamanaka <prompt>` | Direct dispatch to 2D & 3D Art Specialist (Headless Forma 3D + pure-script 2D/3D art & video) | `/yamanaka render a low-poly lantern` |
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

## 7. Poller & Queue Worker Lifecycle (v2.2.31 Verified Behavior)

All inbound two-way commands — including `/run`, `/status`, `/approve`, `/reject`, custom HITL text refinements, and `/yamanaka <prompt>` (`packages/adapters/src/telegram/poller.ts`) — depend on an active `getUpdates` long-polling loop paired with the prompt queue worker (`packages/domain/src/queue/worker.ts`).

### How Polling & Queue Dispatch Run in v2.2.31
- **Automatic boot recovery inside `konoha ui start`**: `packages/adapters/src/http/web_server.ts` (`startTelegramBackgroundRuntime()`) loads `packages/adapters/src/telegram/config.ts` on server startup. When `enabled === 1` and `bot_token` is configured, it registers `packages/adapters/src/telegram/notifier.ts` on `taskNotificationBus` (restoring outbound Kage gate alerts) and, in `two_way` mode, starts both `poller.startPoller()` and `queueWorker.startWorker({ unref: true })`. On shutdown (`instance.stop()`), it stops the queue worker and awaits `poller.stopPoller()` cleanly. Set `KONOHA_DISABLE_TELEGRAM_POLLER=1` in tests to opt out.
- **Live Web UI toggle sync**: Submitting `POST /api/v1/telegram/config` or `POST /api/v1/telegram/enable` (`packages/adapters/src/http/web/controllers/services_integrations.ts`) synchronizes `telegram/notifier`, `poller`, and `queueWorker` atomically and reports both `poller_running` and `worker_running`.
- **Foreground CLI poller & queue worker**:
  - `konoha telegram start-poller` (`bin/commands/telegram.ts`) validates that Telegram is enabled, configured in `two_way` mode, and has a bot token (exiting non-zero loudly if misconfigured), then starts both the poller and queue worker and stays alive until `SIGINT`/`SIGTERM`.
  - `konoha queue start-worker` (`bin/commands/queue.ts`) starts the queue worker with `unref: false` and stays alive until `SIGINT`/`SIGTERM`.
- **Client-aware dispatch & custom HITL replies**:
  - `packages/domain/src/queue/worker.ts` (`resolveClientCliInvocation`) dispatches queued prompts to the CLI matching the user's active `/session` client (`antigravity`, `claudecode`, `codex`, `cursor`, `opencode`, `commandcode`, `pi`, `omp`) instead of hardcoding `agy`.
  - Clicking **Custom** on an inline HITL gate keyboard (`hitl:custom:<taskId>`) registers a pending reply in `packages/adapters/src/telegram/poller_gates.ts` so the user's follow-up plain text message applies directly to that gate instead of queueing a new `/run` prompt.
  - Persistent poison updates cap retries at `MAX_UPDATE_RETRIES = 3`, HTTP `409 Conflict` automatically attempts `deleteWebhook` recovery, and `setTelegramEnabled()` uses an atomic SQLite upsert (`INSERT ... ON CONFLICT(id) DO UPDATE`) while preserving existing encrypted tokens on masked resubmits.

---

## 8. Troubleshooting

| Observed Symptom | Cause | Action |
|---|---|---|
| `konoha telegram start-poller` exits with error | Telegram is disabled, set to `one_way`, or missing `bot_token` | Run `konoha telegram config --token "<TOKEN>" --chat-id "<ID>" --mode two_way --enable` first |
| `konoha telegram status` prints `Poller: Stopped` while `konoha ui` runs | `isPollerRunning()` reads process-local state inside the short-lived CLI process | Inspect `GET /api/v1/telegram/config` (`poller_running` and `worker_running`) on the live `konoha ui` server |
| Telegram bot ignores messages from a user | `chat_id` does not match the configured whitelist in `telegram_config` | Check stderr for `Dropped message from unauthorized chat ID` and verify numeric ID via `@userinfobot` |
| Outbound test ping returns HTTP `429` from Konoha Web API | `POST /api/v1/telegram/test` enforces a 3-second cooldown | Wait 3 seconds and retry |
| Webhook conflict (`409 Conflict`) in logs | Another polling instance or Telegram webhook is active for the same bot token | Stop duplicate pollers; Konoha automatically calls `deleteWebhook` on HTTP 409 |

---

## 9. Automated Verification Coverage

- `tests/test_telegram_integration.ts` — Config upsert on empty table, masked token preservation, `hitl:custom:<taskId>` custom refinement flow, Blender-free `/help`, whitelist enforcement, and polling loop behavior.
- `tests/test_telegram_surface.ts`, `tests/test_telegram_approval.ts`, `tests/test_telegram_session_manager.ts` — Approval inline keyboards, multi-session switching, and CLI/HTTP surface checks.
- `tests/test_queue_worker.ts`, `tests/test_prompt_queue.ts`, `tests/test_queue_guardrails.ts` — Client-aware dispatch, queue persistence, and destructive-command guardrails.
