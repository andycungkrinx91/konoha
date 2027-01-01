# 🍃 Konoha LangGraph.js Production StateGraph Workflow (v2.2.45)

Technical specification and operational guide for the LangGraph.js cyclic StateGraph orchestration engine, parallel git worktree execution, Real-Time Idle `@advisor` worker guard, native walkthrough/TODO synchronization, per-turn token budget governor, and OMP-style multi-client HITL gates.

---

## 🏗️ StateGraph Architecture Overview

In Konoha `v2.2.45`, all multi-step engineering tasks and `/konoha <prompt>` invocations run on a compiled, cyclic TypeScript LangGraph.js StateGraph (`src/mcp/langgraph/index.ts`) with persistent SQLite checkpoints via `KonohaCheckpointSaver` (`packages/domain/src/langgraph_checkpointer.ts`, wrapped by `src/mcp/langgraph/checkpointer.ts`). Every specialist agent graph (`kage`, `akatsuki`, `anbu`, `jonin`, `genin`, `chunin`, `tokubetsu_jonin`, `yamanaka`) executes a real `@langchain/core` (`RunnableSequence` + `PromptTemplate`) pipeline (`src/mcp/langgraph/agent_chains.ts`) inside its domain node, and Gate 1 protects against stale workspace `PLAN.md` hijacking via `workspacePlanMatchesPrompt()` (`src/mcp/gate1_plan_compiler.ts`) while surfacing bounded unmarked-file heading and `.gitignore` diagnostics and keeping compact `#### Plan Summary` outlines in native-tool pickers (`src/mcp/workspace_plan.ts`, `src/mcp/hitl_picker.ts`).

### Structured Persistence & State-Typing Boundary (#108)
- **Canonical records**: `report_from_agent`, `writePlanContract()`, and `writeFinalReportContract()` persist structured JSONL records to `contract.jsonl` and mirror them into SQLite `sdlc_contracts` via `persistSdlcContract()`.
- **Active task-status projection (`status.json`)**: `src/mcp/workflow_common.ts` actively reads and writes `status.json` as the live task-status projection; do not classify `status.json` as retired. Retired file-based IPC names (`prompt.md`, `delegate.md`, `delegated.md`, `finding.md`, `findings.md`, lowercase `plan.md`, `result.md`, `final_report.md`) remain in guardrails solely as rejected inputs, distinct from the managed uppercase workspace `PLAN.md`.
- **Current state typing limitation**: In `src/mcp/langgraph/state.ts`, `KonohaWorkflowState` exposes typed channels for `plan`, `brief`, `todos`, and metadata, while `status: Annotation<unknown>` currently carries the dynamic status projection fields (such as `findings`, `tasks`, and `dispatch_results`) until a dedicated typed status schema is introduced.

### Dual-Track Execution Model
1. **Branch B (Fast-Track / Single-Slice Tasks)**: Direct single-domain requests or slash shortcuts (`/jonin`, `/anbu`, `/genin`, etc.) dispatch with a compact delegation envelope and client-native `spawn_directive`.
2. **Branch A (Full SDLC & Parallel Multi-Agent Pipeline)**: Multi-step engineering and `/konoha` workflows traverse the cyclic StateGraph with parallel git worktree isolation, Real-Time Idle `@advisor` monitoring, native TODO/walkthrough synchronization, and Kage 98% governance.

---

## 🔄 Graph Topology & Node Lifecycles

```
               ┌──────────────┐
               │ classifyNode │
               └──────┬───────┘
                      │
               ┌──────▼───────┐
               │   planNode   │
               └──────┬───────┘
                      │
        [Gate 1: pending_plan_approval] ◄─── HITL Gate 1 + Post-Approval Compaction
                      │
               ┌──────▼───────┐
               │  briefNode   │
               └──────┬───────┘
                      │
               ┌──────▼───────┐
               │   todoNode   │ ───► Syncs Native Walkthrough & Client TODOs
               └──────┬───────┘
                      │
        ┌─────────────┴─────────────┐
        │                           │
 ┌──────▼───────┐            ┌──────▼───────┐
 │ dispatchNode │ ◄───────── │ remediateNode│ (slop_cycles <= 7)
 └──────┬───────┘            └──────▲───────┘
        │ (Parallel Worktrees +     │
        │  Real-Time Idle @advisor) │
 ┌──────▼───────┐                   │ (remediate)
 │ executeNode  │                   │
 └──────┬───────┘                   │
        │ (3-Way Worktree Merge)    │
        ▼                           │
   [status.phase = 'document', assigned = 'tokubetsu-jonin']
        │                           │
 ┌──────▼───────┐                   │
 │ reviewNode   │ ──────────────────┘
 └──────┬───────┘ (100/100 aislop & >= 98% confidence)
        │
  [Gate 2: pending_human_signoff] (or auto_signoff: true)
        │
 ┌──────▼───────┐
 │ completeNode │ ──► __end__
 └──────────────┘
```

### Node Responsibilities
- **`classifyNode`** (`src/mcp/langgraph/nodes/classify.ts`): Strips `/konoha` and `@sannin` prefixes, evaluates prompt intent (`'fast_track'`, `'pentest'`, `'full_sdlc'`), detects parallel workstreams across all 8 specialist domains, and derives deterministic 12-char `flowHash`.
- **`planNode`** (`src/mcp/langgraph/nodes/plan.ts`): Generates implementation blueprint (`plan.md`), synchronizes `walkthrough_steps` and `todos`, forwards `state.client` to `buildGate1Prompt`, and prioritizes durable `plan.md` on disk over short `status.plan` stubs. Blocks execution for **HITL Gate 1** (`pending_plan_approval`).
- **`briefNode`** (`src/mcp/langgraph/nodes/brief.ts`): Synthesizes task objectives and architectural constraints after post-approval context compaction.
- **`todoNode`** (`src/mcp/langgraph/nodes/todo.ts`): Decomposes work into structured task slices with assigned specialist roles, disjoint `owned_files`, and native client TODO directives (`src/mcp/todo_walkthrough_sync.ts`).
- **`dispatchNode`** (`src/mcp/langgraph/nodes/dispatch.ts`): Assembles single or concurrent (`parallel_dispatches`) payloads with isolated git worktrees (`prepareParallelWorktrees` / `prepareTaskWorktree`), `spawn_directive`, and `parallel_spawn_directive`.
- **`executeNode`** (`src/mcp/langgraph/nodes/execute.ts`): Tracks worker completion, runs `mergeBackParallelGroup` across parallel worktree branches (enforcing `syntaxGateForFiles`), and transitions to `document` (`@tokubetsu-jonin`) or `review` (`@kage`).
- **`reviewNode`** (`src/mcp/langgraph/nodes/review.ts`): Executes the Kage Review Gate via `runAislopGate`, forwarding `state.client` to `buildGate2Prompt`. Verifies `ai_slop_clean: true`, `ai_slop_findings: 0` (100/100 score), and `confidence >= 98%`.
- **`remediateNode`** (`src/mcp/langgraph/nodes/remediate.ts`): Autonomous repair loop (`slop_cycles <= 7`), re-delegating failing slices to the responsible worker subagent.

---

## 🛡️ Real-Time Idle `@advisor` Worker Manager (`<= 8,192 Tokens` / Turn)

Implemented in `src/workflow/kage-reviewer/advisor_monitor.ts` and `src/workflow/kage-reviewer/advisor_steering.ts`, integrated into `konoha.report_from_agent`, `runMcpAgent`, `sannin`, and SDLC settings:
- **Zero-Token Idle State**: When workers are idle or compliant, `@advisor` sits idle from turn 0 and returns `status: 'IDLE_OK'` with **`0` output tokens**.
- **8,192-Token Per-Turn Cap**: Input digests and interrupt directives are clamped via `clampAdvisorBytes` to **`<= 32,768 bytes` (`<= 8,192 tokens`)** with Head+Middle+Tail preservation (`advisor_max_tokens = 8192`).
- **Dynamic 100k Per-Agent Input Token Quota**: Compaction activates dynamically when an agent reaches its input token quota (default `100,000`), saves a per-agent snapshot in LangGraph SQLite checkpoint state (`lg_checkpoints` namespace `agent:<name>`), resets the baseline, and auto-continues from `## LATEST CONDITION CHECKPOINT (Auto-Continue)`.
- **Realtime Client TODO Sync**: `syncTodoAndWalkthrough` emits full `client_todo_directive` (`native_payload` + `markdown_checklist` + `walkthrough_steps`) and updates `TODO.md` + `sdlc_tasks` across all 8 harnesses on every transition.
- **5-Point Real-Time Guard**: `todo_drift`, `owned_files_breach` / `worktree_escape`, `fabricated_file` / `conflict_marker`, `unverified_claim`, and `placeholder_slop` trigger immediate `status: 'interrupted_by_advisor'` with `INTERRUPT_CORRECTION`.

---

## 🤝 Authoritative Two-Stage HITL Gates & OMP-Style Picker Rendering

1. **Gate 1 (`pending_plan_approval`) & Gate 2 (`pending_human_signoff`)**:
   - Gate 1 choices: `1. Compact and approve`, `2. Reject and Regenerate PLAN`, `3. Input your own choice`.
   - Gate 2 choices: `1. Compact and approve`, `2. Remediation`, `3. Input your own choice`.
2. **Unified OMP-Style Preview (`src/mcp/gate_payload.ts`, `src/mcp/hitl_picker.ts`, `src/mcp/workflow_gates.ts`)**:
   - `resolveGate1Plan` prioritizes `plan.md` on disk (`32000`-char scrollable section preservation without overwriting existing `plan.md` bytes on re-render).
   - **Antigravity (`antigravity` / `agy`)**: `PICKER_BINDINGS.antigravity` uses `{ transport: 'native_tool', tool: 'ask_question', includeWebUrl: true }`, rendering full multi-line OMP-style Gate 1/2 previews directly inside `picker.call.questions[0].question` alongside options `1..3` (Antigravity appends `4. Write-in...`) and the signed Web Picker URL (`http://127.0.0.1:1405/api/v1/hitl/picker?...`).
   - **Web Console & Capability Picker**: `packages/adapters/src/http/web/controllers/hitl_controller.ts` serves signed Gate 1/2 state to both the standalone picker (`src/mcp/hitl_picker_server.ts`) and Svelte 5 `GateReviewModal.svelte` (`apps/web/src/lib/features/tasks/`).
3. **Genuine Post-Approval Compaction (`compactPostApprovalContext` in `src/mcp/workflow_gates.ts`)**:
   - Compacts `findings`, `exploration_evidence`, `history`, `dispatch_results`, and `plan` only when serialized bytes strictly shrink (`bytes_after < bytes_before`), reporting exact `bytes_saved` and `tokens_saved`.
