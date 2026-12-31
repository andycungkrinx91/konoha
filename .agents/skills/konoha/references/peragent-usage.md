# 🍃 Konoha 9-Ninja Specialist Roster, Parallel Worktree Isolation & Operational Boundaries (v2.2.45)

Technical reference on the 9-agent roster (`@sannin` router + 8 spawnable specialists), parallel git worktree contracts, strict tool permission matrices, compact skill loading (`use_skills`), and ADHD/anti-slop discipline.

---

## 👥 Official 9-Ninja Roster (`@sannin` Router + 8 Spawnable Specialists)

`@sannin` acts strictly as the MCP Router & Orchestrator (never spawned as a worker). All 8 specialist subagents (`SPAWNABLE_SUBAGENTS` in `src/mcp/lazy_subagent.ts`) can be spawned individually or concurrently in parallel waves across all 8 supported clients:

| Specialist | Role | Core Responsibility | Tool Mutation Permission |
|---|---|---|---|
| **@sannin** | MCP Router & Orchestrator | Request triage, LangGraph StateGraph routing, parallel wave dispatch, Gate 1 & Gate 2 HITL. | **Router Only** (Never spawned as worker) |
| **@genin** | Codebase Exploration | Read-only codebase discovery, symbol search, call graph tracing, dependency mapping. | **Strictly Read-Only** |
| **@kage** | Chief Architect & Gatekeeper | Architecture trade-off matrices, plan creation (Gate 1), final delivery review gate (100/100 aislop, $\ge 98\%$ confidence). | **Read/Audit Only** (`aislop_scan`, `aislop_why`) |
| **@chunin** | Deep Research & Intel | Web search, official documentation lookup, evidence synthesis with verified citations (`rtk curl`). | **Read/Research Only** (`web_search`) |
| **@jonin** | UI & Frontend Specialist | Dynamic Astra/Fable-inspired UI, Dark & Light Mode, live browser monitor, `Build by konoha` watermark. | **Active Mutating** (Write, edit, `aislop_fix`) |
| **@anbu** | Backend, DevOps & Bug Fixing | Server architecture, database/API hardening, DevOps, bug repairs, minimal safe changes. | **Active Mutating** (Write, edit, `aislop_fix`) |
| **@tokubetsu-jonin** | Technical Writing & Scribe | Publication-grade documentation, DOCX, PDF, XLSX, PPTX, Draw.io/SVG diagrams, animated WebP (`< 3.0` heuristic penalty / `< 3.0%` flagged paragraph ratio; not authorship proof). | **Document & Docs Engines** |
| **@akatsuki** | Security Specialist | Blue-team defensive security auditing, local CVE intelligence (`cve_lookup`), fail-closed secret hygiene (`mode: blue`), and authorized Docker/LXC red-team verification (`mode: red`). | **Sandboxed Offensive & Defensive** |
| **@yamanaka** | 2D & 3D Generative Art Specialist | Headless Forma 3D watertight synthesis (zero Blender) and unlocked pure-script 2D/3D cinematic image & video generation across `/yamanaka` Web UI, CLI, and all 8 clients. | **2D/3D Creative & Forma Pipeline** |

---

## 🥷 How a Spawn Actually Happens (`src/mcp/subagent_spawner.ts`)

A spawn is a child process, not an in-process call. Five things must line up, and each of them was a shipped defect before it did:

1. **Client identity is decided by state-directory path, not by an env var name.** OMP exports no `OMP_*` marker and reuses `PI_*` verbatim, so `src/mcp/client_detection.ts` checks `OMP_STATE_ENV_VARS` and `_envPointsAtOmpStateDir()` **before** the Pi branch. `src/mcp/protocol.ts#resolveClientFromInfo` repeats the ordering — a second detector with the old order reintroduces the same bug on the other path.
2. **The gate is the harness *binary*, not native-tool support.** `validateSpawnCapability` walks `HARNESS_PATH_ORDER` with `findExecutableOnPath`, which honours `PATHEXT` on Windows and the POSIX exec bit — a file that merely exists is not runnable. `cli` and `universal` resolve through `resolveInstalledHarnessClient` to whichever harness is actually installed.
3. **OMP needs its identity passed, and its `task` schema is exact.** `omp -p --agent` exits 2; identity goes through `-p --append-system-prompt`. A `tasks[]` item carries `solutionSpace` and must **not** carry `cwd` or `isolated`, and `spawnTaskArg` strips backticks at that one source.
4. **Windows shims read multi-line prompts from stdin.** A `.cmd`/`.bat` harness runs under `ComSpec /d /s /c` with `windowsVerbatimArguments`. When a prompt contains `\r`/`\n` or exceeds `2000` bytes, `buildHarnessCommand` sets `useStdinPrompt: true` so the child reads it from `stdin` instead of flattening lines inside `cmd.exe`, and `_prepareSpawnSpec` forwards both `useStdinPrompt` and `resolvedModel` into `_executeSpawnSpec`. Stopping it uses `taskkill /T` (`windowsKillInvocation`), not `child.kill()`.
5. **The CLI fallback quotes for the platform it is on.** `lazy_subagent.ts` emits `--task '<posix-quoted>' --execute`; `_shellQuotePosix` output is wrong on `cmd.exe`, which is why the CLI route is a fallback and not the default.

Guards: `tests/test_spawn_harness_contracts.ts` (16 checks, including a faked `win32` with a lowercase `PATHEXT`) and `tests/test_subagent_spawning_p0.ts` (9 checks, POSIX-gated where the platform matters). A change to any of the five without a matching assertion is a regression the suite cannot see.

---

## 🌿 Per-Agent Contract & Git Worktree (`git worktree`) Parallel Isolation

Implemented in `src/mcp/worktree_isolation.ts` and enforced by `src/agent_contract.ts`:
1. **Isolated Worktree Per Parallel Slice**: Each parallel mutating worker receives a dedicated git worktree (`~/.konoha/tmp/<client>/<session>/worktrees/<task_id>_<agent>_<slice>/`) on branch `konoha/wt/<task_id>-<agent>-<slice>` branched from a shared `base_sha`.
2. **Disjoint `owned_files` Contract**: Each parallel worker is assigned an explicit `owned_files` list. Modifying files outside `owned_files` or outside `worktree_path` triggers an immediate `@advisor` `INTERRUPT_CORRECTION` and is refused at merge-back.
3. **Pre-Commit Syntax & Conflict Gate (`syntaxGateForFiles`)**: Validates `.js`/`.cjs`/`.mjs` (`node --check`), `.py` (`py_compile`), `.json` (`JSON.parse`), and rejects any file containing git conflict markers (`<<<<<<<`, `=======`, `>>>>>>>`) before merging.
4. **Deterministic 3-Way Merge Barrier (`mergeBackParallelGroup`)**: Merges completed worker branches in deterministic slice order and aborts cleanly (`git merge --abort`) on any collision.

---

## ⚡ Compact Skill Loading (`use_skills` <= 6,400 Bytes) & Active Discipline Skills

- Every specialist subagent retains **`i-have-adhd`** and **`antislop*`** (`antislop`, `antislop-code`, `antislop-human`, `antislop-ui`, `antislop-layoutmobile`, `antislop-copywriting`) in `src/templates/agents.yaml`.
- When a subagent calls `konoha.use_skills` with multiple skills (e.g. `["genin-skill","i-have-adhd","antislop","antislop-human","antislop-code"]`), `src/mcp/skills_retrieval.ts` compiles a structured digest capped at **`<= 6,400 bytes` (`<= 1,600 tokens`)** total (`~5.0 KB` on Turn 1, `~2.8 KB` on repeat calls via session deduplication), eliminating the legacy `~12.1k token` MCP response warning while preserving 100% of core rules and section pointers.
