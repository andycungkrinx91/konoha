# 🔌 Adding Skills from skills.sh

This guide walks you through the step-by-step process of finding, installing, and indexing custom agent skills from [skills.sh](https://www.skills.sh/) to optimize token usage with `konoha`.

---

## 🗺️ Workflow Diagram

The following diagram shows how skills from the registry are installed, indexed by `konoha`, and utilized by your agent team:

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
    Developer["Developer"] --> Registry["skills.sh<br/>(Git repository)"]
    Registry --> Files["Workspace or Home<br/>.agents/skills/&lt;name&gt;"]
    Templates["src/templates/skills"] --> Files
    Files --> Migrate["konoha migrate<br/>(optional · adds ranking)"]
    Migrate --> DB["SQLite konoha.db<br/>(skills + skills_fts)"]
    Files -.->|"read first · works unmigrated"| Find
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

    class Developer,Client,Registry,Files,Templates blueShape;
    class Migrate,Authz orangeShape;
    class DB,Find,Get,Red greenShape;
    class Denied redShape;
```

---

## 🔴 Red Skills (Offensive)

A skill is classified red by `packages/domain/src/skill_authorization.ts` when its name matches `RED_SKILL_PATTERN` (`pentest-*`, `patch-diff-exploit-*`), is listed in `RED_SKILLS`, or carries a `red-team` / `pentest` / `offensive` tag.

- Only `@akatsuki` may retrieve or invoke a red skill; every other caller gets `SKILL_AUTHORIZATION_DENIED` at discovery, retrieval, dispatch, delegation, and runtime.
- Discovery returns metadata with `content: '[REDACTED]'`, never the file body.
- Red skills run only inside the Akatsuki Lab (`requires_lab: true`). There is no host fallback.
- Do not add call-site checks — the shared gate already covers all surfaces. See [docs/security/RED-SKILL-INVENTORY.md](security/RED-SKILL-INVENTORY.md).

---

## 📋 Step-by-Step Guide

### Step 1: Find a Skill on skills.sh
Browse the [skills.sh registry](https://www.skills.sh/) or search directly from Konoha:
- **Web UI**: Open the Skills page (`http://127.0.0.1:1404/skills`), toggle the search bar to `🌐 skills.sh Registry`, and type your query (e.g. `react`, `docker`, `prd`).
- **CLI**: Run `konoha skill search <query>` to view interactive rankings, install counts, and GitHub sources.

### Step 2: Install the Skill

#### Option A: 1-Click Install from Web UI
Open the Skills page in `🌐 skills.sh Registry` mode and click **1-Click Install** on any skill card. Konoha runs a non-interactive install (`-y --agent '*'`), copies the skill to your project or global directory, normalizes the repository URL, and indexes both SQLite FTS5 and IBM Granite 384d embeddings.

#### Option B: Terminal CLI (`konoha skill add`)
Run the native `konoha skill add` command in your terminal, specifying the repository URL and the target skill name:

```bash
konoha skill add https://github.com/pageai-pro/ralph-loop prd-creator
```

> [!NOTE]
> * **Inside a Git repository or project workspace**: Installs locally into `./.agents/skills/prd-creator`.
> * **Outside a repository**: Installs globally into `~/.agents/skills/prd-creator`.
>
> Konoha supports both locations and triggers multi-directory database migration automatically after adding a skill.
>
> **Cross-platform paths:**
> - `~/.agents/skills/` = `C:\Users\<you>\.agents\skills\` on Windows
> - `.agents/skills/` = same relative path on all platforms

### Step 3: Run the Migration (Optional)

A skill dropped into `.agents/skills/` is already discoverable: `find_skill`, `list_skills`, and `get_skill` read the project tree directly (`getSkillReadRoots()` in `src/mcp/skills_common.ts`), merging those rows with the database on every lookup. Migration is what adds ranked FTS5 search and ONNX reranking:

```bash
konoha migrate

# Or rebuild embeddings explicitly:
konoha migrate --rebuild-embeddings
```

In Konoha v2.2.18, migrations are strictly non-destructive and integrate directly with the existing SQLite Project Knowledge RAG (`~/.konoha/konoha.db`): existing user skills, custom agent configurations, project memories, and prior indexed references are preserved and never moved or deleted. The migration automatically:
1. Scans global and project-level skill directories across all 8 harnesses (`~/.agents/skills/`, `./.agents/skills/`, `.cursor/skills/`, `.claude/skills/`, `.gemini/skills/`, `.commandcode/skills/`, `.codex/skills/`, `.opencode/skills/`, `.pi/agent/skills/`, `.omp/agent/skills/`) in-place without modifying external files.
2. Enforces strict project isolation (`project_hash` / `isPathVisible`) so project-level skills belong exclusively to their originating project and never leak into other workspaces, while preserving distinct skills with matching names (`@proj-<hash>` / `@global-<harness>`).
3. Indexes the main `SKILL.md` instructions with content-hash deduplication and automatically detects nested `references/*.md` files.

**Migration output example:**
```
📦 Migrating: prd-creator
  ✓ SKILL.md (6,520 bytes, 159 lines)
  ✓ JSON.md (28,955 bytes) [root reference]
  ✓ PRD.md (11,353 bytes) [root reference]
  
✅ Migration complete! 3 entries indexed.
```

### Step 4: Verify and Test the Search
Test that the MCP server can find the newly added skill rules. Run the sample query check:

```bash
konoha test
```

Or run a status check to verify the database stats have updated:

```bash
konoha status
```

You should see your total indexed count increase (e.g., from `93` to `96` entries).

**Cursor users:** `konoha skill add` and `konoha migrate` index the new skill in the canonical SQLite database. Cursor loads the content through `konoha.find_skill`/`konoha.get_skill`; Konoha does not create `~/.cursor/skills/` mirrors or symlinks.

### Step 5: Embed the Skill into a Subagent (Optional)
To associate the new skill with a specific specialist ninja subagent (e.g. `@anbu`, `@jonin`, or `@kage`):

```bash
# Direct syntax:
konoha skill <skillname> embed <agentname>

# Example:
konoha skill prd-creator embed kage
```

You can also view current subagent skill assignments interactively or via tabular summary:

```bash
konoha agent skill kage
```

### Step 6: Start Using the Skill
Your agent team is now ready to use the skill on-demand. When you prompt the agent with a task related to the new skill, the subagents will call `find_skill` or `get_skill` to retrieve the guidelines dynamically, avoiding start-up context bloat.

### Importing External Skill Repositories or Trees (`konoha skill import`)
Use `konoha skill import <path|url> [skill-name]` (`bin/commands/skill.ts`, `src/workflow/skill_import_installer.ts`, `src/workflow/skill_import_layouts.ts`) to install skills from GitHub repositories, Claude skill trees, Hermes directories (`~/.hermes/skills/<name>`), or bare single-skill folders. Every import normalizes into a temporary staging tree under extension, symlink, byte, and file-count limits and runs `skill_guardian` fail-closed before copying into the active skill root (`tests/test_external_skill_install.ts`).

### Reference Example: A Shipped Cross-Agent Skill (`i-have-adhd`)

The built-in `i-have-adhd` skill (adapted from [ayghri/i-have-adhd](https://github.com/ayghri/i-have-adhd), MIT) shows the full cross-agent pattern used by first-party skills:

1. Content lives in `src/templates/skills/i-have-adhd/SKILL.md` and is copied verbatim into every participating agent skill as `references/i-have-adhd.md`. Two trees are verified byte-identical: the shipped template tree (`src/templates/skills/`) and the deployed tree that `src/skill_manager.ts` writes to (`~/.agents/skills/`, or the project `./.agents/skills/` when one exists). Per-client skill directories are scanned, not mirrored.
2. Agent mapping is declared once in `src/templates/agents.yaml` (`skills:` lists) and mirrored into the `src/templates/AGENTS.md` / `GEMINI.md` routing tables — it is embedded into exactly six agents (genin, chunin, jonin, anbu, tokubetsu-jonin, akatsuki) while sannin (router), kage (reviewer), and yamanaka (3D) stay out of scope.
3. Each of the six agent skills carries a Domain-Routing row pointing to `i-have-adhd`, so those agents load it when shaping final responses. Independently of this per-agent mapping, dispatched subagent prompts also receive the inline anti-slop + ADHD discipline contract from `src/mcp/discipline_contract.ts`.
4. The contract is enforced by `tests/test_i_have_adhd_skill.ts` (byte parity between the template and deployed trees, exact 6-agent mapping, all 10 output rules present).
