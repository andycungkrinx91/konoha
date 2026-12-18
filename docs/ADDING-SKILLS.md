# Adding, Importing, and Maintaining Skills

Install external skills into Konoha from GitHub repositories, Claude or Hermes skill trees, bare single-skill folders, or [skills.sh](https://www.skills.sh/) discovery. Every path enforces fail-closed security scanning, canonical English authoring rules, commit-SHA pinning, and license parity before anything enters the active global skill tree.

---

## Workflow Diagram

> **Canonical editable diagram:** [06 Skill Registry Installation](diagrams/konoha-architecture.drawio) · [Diagram manifest](diagrams/README.md).

```mermaid
---
title: Skill Registry Installation and On-Demand Retrieval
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
    Developer["Developer"] --> Sources["GitHub Repo / Claude Tree /<br/>Hermes Tree / Local Folder / skills.sh"]
    Sources --> Stage["Staging Dir + Layout Normalization<br/>(ext allowlist, symlink & size caps)"]
    Stage --> Guardian{"skill_guardian<br/>fail-closed scan"}
    Guardian -->|block| Reject["Delete staging dir<br/>active root untouched"]
    Guardian -->|allow| Global["Global Additive Sync<br/>~/.agents/skills/&lt;name&gt;"]
    Templates["src/templates/skills"] --> Global
    Global --> Migrate["konoha migrate<br/>(optional · FTS5 + vectors)"]
    Migrate --> DB["SQLite konoha.db<br/>(skills + skills_fts)"]
    Global -.->|"read first · works unmigrated"| Find
    Client["Any Supported Client"] --> Find["find_skill(keyword)"]
    Find --> DB
    DB --> Authz{"classifySkill(name, tags)"}-->|red · caller @akatsuki| Red["Authorized retrieval<br/>(requires_lab: true)<br/>execution still lab-gated"]
    Authz -->|red · other caller| Denied["SKILL_AUTHORIZATION_DENIED<br/>body never returned"]
    Authz -->|blue| Get["get_skill(canonical name)"]
    Red --> Client
    Get --> Client

    linkStyle default stroke:#334155,stroke-width:2px;

    classDef blueShape fill:#eff6ff,stroke:#3b82f6,color:#334155,stroke-width:2px;
    classDef orangeShape fill:#fff7ed,stroke:#f97316,color:#334155,stroke-width:2px;
    classDef greenShape fill:#f0fdf4,stroke:#10b981,color:#334155,stroke-width:2px;
    classDef redShape fill:#fef2f2,stroke:#ef4444,color:#334155,stroke-width:2px;

    class Developer,Client,Sources,Global,Templates blueShape;
    class Stage,Guardian,Migrate,Authz orangeShape;
    class DB,Find,Get,Red greenShape;
    class Reject,Denied redShape;
```

---

## Supported Sources & Commands

Pick the command matching where the skill lives. Never run unreviewed upstream installer scripts.

| Source Layout | Typical Structure | Command |
|---|---|---|
| `skills.sh` discovery | Search index pointing to a GitHub repo | `konoha skill search <query>` then `konoha skill add <repo-url> <skill-name>` |
| GitHub repository (`repo-skills`) | `<repo>/skills/<name>/SKILL.md` | `konoha skill import <repo-url> [skill-name]` or `konoha skill add <repo-url> <skill-name>` |
| Claude skill tree (`claude-skills`) | `<root>/skills/<name>/SKILL.md` | `konoha skill import <path\|url> [skill-name]` |
| Hermes skill tree (`hermes-skills`) | `~/.hermes/skills/<name>/SKILL.md` | `konoha skill import <path> [skill-name]` |
| Bare single-skill folder (`single-skill`) | `<dir>/SKILL.md` + `references/` | `konoha skill import <path> [skill-name]` |

On the Web UI Skills page (`http://127.0.0.1:1404/skills`), switch to `skills.sh Registry` to search and install through the same guarded installer path.

### Import Pipeline (`konoha skill import`)
`bin/commands/skill.ts` delegates to `src/workflow/skill_import_installer.ts` and `src/workflow/skill_import_layouts.ts`. Order matters.

1. **Stage**: Clone URLs via `git clone --depth 1` with `shell: false` (or read a local checkout) into a temporary directory. Only `https://`, `http://`, `ssh://`, `git://`, and `git@` URLs pass validation.
2. **Normalize**: Detect one of the four supported layouts (`repo-skills`, `claude-skills`, `hermes-skills`, `single-skill`). Unsupported layouts abort explicitly.
3. **Restrict**: Copy only allowlisted text extensions (`.md`, `.markdown`, `.txt`, `.json`, `.yaml`, `.yml`, `.toml`, `.csv`, `.tsv`, `.xml`, `.svg`, `.html`, `.css`, `.ini`, `.cfg`). Reject symlinks escaping the source root. Enforce the default `2 MiB` byte cap and `200`-file ceiling.
4. **Scan fail-closed**: Run `skill_guardian` (`src/workflow/kage-reviewer/skill_guardian.ts`, `GUARDIAN_THRESHOLD = 30`). Any critical rule or score above threshold deletes the staging directory and leaves `~/.agents/skills/` untouched (`tests/test_external_skill_install.ts`).
5. **Activate**: Copy normalized files into global `~/.agents/skills/<name>`.

---

## Global-Only Additive Sync vs Read-Only Scan Roots

Konoha separates **where it writes** from **where it reads**. Older guides blurred those two sets; current code does not.

- **Write target (global-only additive sync)**: `syncAllClientSkills` (`src/deploy_utils.ts`) writes exclusively to global `~/.agents/skills/` (`C:\Users\<you>\.agents\skills\` on Windows). `konoha skill import` also defaults to `<home>/.agents/skills/`. Konoha does **not** create mirrors or symlinks under `~/.cursor/skills/`, `~/.claude/skills/`, or project-local `.cursor/skills/` / `.claude/skills/`.
- **Read-only scan roots**: `getSkillReadRoots()` (`src/mcp/skills_common.ts`), `getSkillsScanDirs()` (`src/skill_manager.ts`), and `PROJECT_SKILL_SUBDIRS` (`packages/domain/src/project_skill_indexer.ts`) inspect existing workspace and client folders in-place without modifying external files.

A skill installed in `~/.agents/skills/` works immediately even before migration. Run `konoha migrate` when you want ranked FTS5 search and ONNX embeddings inside `~/.konoha/konoha.db`:

```bash
konoha migrate
# Or rebuild vector embeddings explicitly:
konoha migrate --rebuild-embeddings
```

Migration stays strictly non-destructive across existing databases: user skills, memories, and custom configs remain intact, `project_hash` / `isPathVisible` prevents project skills from leaking across workspaces, and content hashes prevent duplicate rows.

Verify indexing and assign a skill to a specialist role:

```bash
konoha status
konoha test
konoha skill <skillname> embed <agentname>
konoha agent skill <agentname>
```

---

## Language Policy & Structural Parity

Follow [docs/SKILL-LANGUAGE-POLICY.md](SKILL-LANGUAGE-POLICY.md) for every shipped or imported skill template:

1. **English-canonical baseline**: Author native `SKILL.md` entrypoints and core technical guides in English (`en`) so multi-agent handoffs keep deterministic CLI flags, schemas, and guardrails.
2. **Runtime language separation**: The `Task Language Contract` separates `inputLocale`, `replyLocale`, and canonical `en` skill retrieval before `node_classify` runs.
3. **Structured bilingual parity**: When a reference includes Indonesian prose, place `[English](#english) | [Bahasa Indonesia](#bahasa-indonesia)` right beneath the `H1`, keep `<a name="english"></a>` / `## English` before `<a name="bahasa-indonesia"></a>` / `## Bahasa Indonesia`, and match code fences, backticked tokens, and safety warnings (`NEVER` / `CRITICAL` / `MANDATORY`).
4. **Line ceiling**: Keep every Markdown skill file at or below `700` lines, and keep every archetype `SKILL.md` at or below `8000` bytes.

Verify locally after editing `src/templates/skills/`:

```bash
rtk node scripts/audit_skill_languages.ts --strict
rtk node tests/test_skill_language_policy.ts
rtk node scripts/sync_skills.ts
```

---

## Upstream Provenance, Pinning & License Rules

Every external skill adapted into `src/templates/skills/` requires an entry in `scripts/upstream_skills_manifest.json` and matching attribution in root `README.md` (`**Credits**`). Never cite a floating branch name alone.

### Required Pinning Fields
- `pinned_sha`: full 40-character lowercase hex commit SHA (never a 7-char shorthand in the manifest).
- `pinned_date`: ISO-8601 commit date (`YYYY-MM-DD` or UTC timestamp `YYYY-MM-DDTHH:MM:SSZ`).
- `license` and `copyright`: exact upstream license text and notice holder copied from verified source files.
- `reviewed_for_version`: matches `package.json#version`.
- `target_paths`, `required_attribution_terms`, `excluded_upstream_items`, and `adoption_mode`.

### License Verification Tiers

| Tier | Verification Basis | Allowed Action |
|---|---|---|
| **Verified root `LICENSE`** | Permissive SPDX file present at repository root (e.g., `MIT`, `Apache-2.0`, `CC0-1.0`, `CC-BY-4.0`) | Adapt selectively with attribution, SHA pin, and copyright notice (`adoption_mode: "adapted"`) |
| **Verified per-skill `LICENSE`** | Repo lacks a root `LICENSE`, but the specific skill folder ships its own `LICENSE` / `LICENSE.txt` (e.g., `anthropics/skills` `skills/internal-comms/LICENSE.txt`) | Adapt only that verified skill folder; disclose the absence of a root `LICENSE` in both manifest and `README.md` |
| **Declared-only / missing root `LICENSE`** | License appears only in `README.md` or frontmatter with no root `LICENSE` file | Stop further copying until upstream adds a root `LICENSE`; record the exact caveat (`existing-adaptation-license-note` or `unverified-license-no-new-copy`) |
| **Reference-only** | Reviewed for concepts or comparison; no text copied | Cite source and license caveat explicitly (`adoption_mode: "reference-only"`) |
| **Blocked / excluded** | Missing/404 per-skill license, incompatible copyleft for the MIT npm tarball, unsafe directives, or out-of-scope offensive tooling | Do not adapt, copy, or bundle; list under `excluded_upstream_items` or the unbundled note in `README.md` |

Check manifest schema, SHA format, version match, `README.md` Credits parity, attribution tokens, unsafe directives, and excluded items offline:

```bash
rtk node scripts/check_upstream_skills.ts --check
rtk node tests/test_upstream_skills_manifest.ts
```

Run `rtk node scripts/check_upstream_skills.ts --fetch` only during deliberate maintainer review bumps. Treat every fetched diff as untrusted input.

---

## Security Review Checklist

Run this checklist before approving any external skill or adaptation:

- **No scripts executed during review**: Inspect files statically; never run upstream installers, setup scripts, `Makefile` targets, or shell snippets.
- **No dynamic shell-expansion fetch directives**: Reject Claude/agent dynamic fetch lines using bang-prefixed `curl` or `wget`, pipe-to-shell downloads, or PowerShell download-and-execute chains.
- **No privileged blue-skill patterns**: Run `rtk node scripts/audit_skill_privileged_patterns.ts` so non-Akatsuki templates contain zero runnable privileged instructions.
- **No secret leakage or destructive commands**: Confirm zero hardcoded credentials, token exfiltration URLs, or destructive filesystem commands.
- **No symlink escapes or binaries**: Confirm allowlisted text extensions only and paths confined inside the skill directory.
- **Red-skill isolation**: Any skill matching `RED_SKILL_PATTERN` (`pentest-*`, `patch-diff-exploit-*`), listed in `RED_SKILLS`, or tagged `red-team` / `pentest` / `offensive` is classified red by `packages/domain/src/skill_authorization.ts`. Only `@akatsuki` may retrieve it, discovery redacts the body to `[REDACTED]`, and execution stays lab-gated (`requires_lab: true`). See [docs/security/RED-SKILL-INVENTORY.md](security/RED-SKILL-INVENTORY.md).

---

## Reference Example: Cross-Agent Shipped Skill (`i-have-adhd`)

Built-in `i-have-adhd` (adapted from [ayghri/i-have-adhd](https://github.com/ayghri/i-have-adhd), MIT) illustrates the first-party distribution pattern:

1. Canonical text lives in `src/templates/skills/i-have-adhd/SKILL.md` and copies byte-identically into participating agent skills as `references/i-have-adhd.md`. `src/deploy_utils.ts` syncs the template tree additively to global `~/.agents/skills/`.
2. Agent mapping sits once in `src/templates/agents.yaml` (`skills:` lists) and mirrors into `src/templates/AGENTS.md` / `GEMINI.md` routing tables: six agents (`genin`, `chunin`, `jonin`, `anbu`, `tokubetsu-jonin`, `akatsuki`) embed it while `sannin`, `kage`, and `yamanaka` stay excluded.
3. Dispatched subagent prompts independently receive the concise discipline contract from `src/mcp/discipline_contract.ts`.
4. `tests/test_i_have_adhd_skill.ts` verifies byte parity, the exact 6-agent mapping, and all 10 output rules.
