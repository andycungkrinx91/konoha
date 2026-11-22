<script lang="ts">
  import McpToolsList from './McpToolsList.svelte';
  import Docs3DSection from './Docs3DSection.svelte';
  import DocsApiTable from './DocsApiTable.svelte';
  import {
    CANONICAL_AGENTS,
    MCP_SERVERS,
    CLIENT_CONFIGS,
    WORKFLOW_PHASES,
    CLI_COMMANDS
  } from './docsData.ts';

  let { liveAgents = [] } = $props();
</script>

<section id="overview" class="glass-card-3d p-6 lg:p-8 rounded-3xl border scroll-mt-6" style="border-color: var(--color-border);">
  <h3 class="text-xl font-black tracking-tight mb-3" style="color: var(--color-text);">Overview</h3>
  <p class="text-sm leading-relaxed mb-4" style="color: var(--color-text-muted);">
    Konoha is a multi-client AI agent orchestrator ("Konoha MCP Orchestrator") that turns a single prompt into a governed
    engineering workflow: exploration, planning, execution, review, and documentation — each phase owned by a
    specialized agent, each delivery gated by mechanical quality checks.
  </p>
  <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
    <div class="rounded-2xl border p-4" style="border-color: var(--color-border);">
      <p class="text-2xl font-black" style="color: var(--color-primary);">8 Phases</p>
      <p class="text-xs mt-1" style="color: var(--color-text-muted);">Route → Research → Explore → Plan → Execute → Review → Document → Handover</p>
    </div>
    <div class="rounded-2xl border p-4" style="border-color: var(--color-border);">
      <p class="text-2xl font-black" style="color: var(--color-primary);">{liveAgents.length || 8} Agents</p>
      <p class="text-xs mt-1" style="color: var(--color-text-muted);">Specialized subagents with strict tool boundaries and skill SOPs</p>
    </div>
    <div class="rounded-2xl border p-4" style="border-color: var(--color-border);">
      <p class="text-2xl font-black" style="color: var(--color-primary);">8 Clients</p>
      <p class="text-xs mt-1" style="color: var(--color-text-muted);">Antigravity, Cursor, Claude Code, OpenCode, CommandCode, Codex, Pi, OMP</p>
    </div>
  </div>
  <div class="mt-5 flex flex-wrap gap-2">
    {#each WORKFLOW_PHASES as phase, i}
      <span class="text-xs font-mono font-bold px-3 py-1.5 rounded-full border" style="color: var(--color-primary); border-color: var(--color-primary); background: var(--color-primary-glow);">{i + 1}. {phase}</span>
    {/each}
  </div>
</section>

<section id="architecture" class="glass-card-3d p-6 lg:p-8 rounded-3xl border scroll-mt-6" style="border-color: var(--color-border);">
  <div class="flex items-center justify-between mb-3">
    <h3 class="text-xl font-black tracking-tight" style="color: var(--color-text);">Architecture &amp; Agents</h3>
    {#if liveAgents.length > 0}
      <span class="text-[10px] font-mono px-2 py-0.5 rounded-full border" style="color: var(--color-primary); border-color: var(--color-primary); background: var(--color-primary-glow);">Live from SQLite DB</span>
    {/if}
  </div>
  <p class="text-sm leading-relaxed mb-5" style="color: var(--color-text-muted);">
    The main agent is an orchestrator only — it never implements directly. Work is delegated through MCP subagent
    tools with structured task arguments, with workflow artifacts (<code class="text-xs font-mono px-1.5 py-0.5 rounded" style="background: var(--color-primary-glow); color: var(--color-primary);">status.json</code>,
    <code class="text-xs font-mono px-1.5 py-0.5 rounded" style="background: var(--color-primary-glow); color: var(--color-primary);">plan.md</code>,
    <code class="text-xs font-mono px-1.5 py-0.5 rounded" style="background: var(--color-primary-glow); color: var(--color-primary);">final_report.md</code>)
    kept in an isolated task directory under <code class="text-xs font-mono">~/.konoha/tmp/</code> — never inside the project workspace.
  </p>
  <div class="space-y-3">
    {#each (liveAgents.length > 0 ? liveAgents : CANONICAL_AGENTS) as a}
      <div class="rounded-2xl border p-4 transition-all" style="border-color: var(--color-border);">
        <div class="flex flex-wrap items-center gap-2 mb-1">
          <span class="text-sm font-black capitalize" style="color: var(--color-text);">{a.name}</span>
          <span class="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border" style="color: var(--color-primary); border-color: var(--color-primary); background: var(--color-primary-glow);">{a.role || 'Specialist'}</span>
          {#if a.model}
            <span class="text-[10px] font-mono px-2 py-0.5 rounded-full border opacity-75" style="border-color: var(--color-border);">{a.model}</span>
          {/if}
        </div>
        <p class="text-xs leading-relaxed" style="color: var(--color-text-muted);">{a.description || a.detail || 'Specialized ninja agent.'}</p>
      </div>
    {/each}
  </div>
</section>

<section id="mcp" class="glass-card-3d p-6 lg:p-8 rounded-3xl border scroll-mt-6" style="border-color: var(--color-border);">
  <h3 class="text-xl font-black tracking-tight mb-3" style="color: var(--color-text);">MCP Servers &amp; Tools</h3>
  <p class="text-sm leading-relaxed mb-5" style="color: var(--color-text-muted);">
    Every client is wired with two stdio MCP servers, plus code intelligence that runs inside the `konoha`
    server over its own SQLite index. All file reads, code search, and skill lookups go through them —
    native shell tools are bypassed for bounded, token-efficient operations.
  </p>
  <div class="space-y-3">
    {#each MCP_SERVERS as m}
      <div class="rounded-2xl border p-4" style="border-color: var(--color-border);">
        <div class="flex items-center gap-2 mb-1.5">
          <span class="w-2 h-2 rounded-full" style="background: var(--color-primary);"></span>
          <span class="text-sm font-black font-mono" style="color: var(--color-text);">{m.name}</span>
        </div>
        <p class="text-xs leading-relaxed mb-2" style="color: var(--color-text-muted);">{m.detail}</p>
        {#if m.live}
          <McpToolsList />
        {:else}
          <p class="text-[11px] font-mono leading-relaxed px-3 py-2 rounded-xl" style="color: var(--color-primary); background: var(--color-primary-glow);">{m.tools}</p>
        {/if}
      </div>
    {/each}
  </div>
</section>

<section id="sdlc" class="glass-card-3d p-6 lg:p-8 rounded-3xl border scroll-mt-6" style="border-color: var(--color-border);">
  <h3 class="text-xl font-black tracking-tight mb-3" style="color: var(--color-text);">SDLC Lifecycle</h3>
  <p class="text-sm leading-relaxed mb-4" style="color: var(--color-text-muted);">
    Tasks are persisted in SQLite (<code class="text-xs font-mono px-1.5 py-0.5 rounded" style="background: var(--color-primary-glow); color: var(--color-primary);">sdlc_tasks</code>)
    with evidence recording and a Definition-of-Readiness (DoR) check. In <strong>enforced</strong> mode, a task that
    lacks acceptance criteria or testability is blocked before dispatch.
  </p>
  <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
    <div class="rounded-2xl border p-4" style="border-color: var(--color-border);">
      <p class="text-xs font-bold uppercase tracking-wider mb-2" style="color: var(--color-text-muted);">DoR Modes</p>
      <p class="text-xs leading-relaxed" style="color: var(--color-text-muted);">
        <span class="font-mono font-bold" style="color: var(--color-primary);">advisory</span> — readiness is reported but does not block ·
        <span class="font-mono font-bold" style="color: var(--color-primary);">enforced</span> — unready tasks are blocked with a remediation hint
      </p>
    </div>
    <div class="rounded-2xl border p-4" style="border-color: var(--color-border);">
      <p class="text-xs font-bold uppercase tracking-wider mb-2" style="color: var(--color-text-muted);">Evidence</p>
      <p class="text-xs leading-relaxed" style="color: var(--color-text-muted);">
        Every subagent report records validation evidence (commands, exit codes, line counts). Claims without verifiable output are rejected by the review gate.
      </p>
    </div>
  </div>
</section>

<section id="slop-gate" class="glass-card-3d p-6 lg:p-8 rounded-3xl border scroll-mt-6" style="border-color: var(--color-border);">
  <h3 class="text-xl font-black tracking-tight mb-3" style="color: var(--color-text);">Anti-Slop Delivery Gate</h3>
  <p class="text-sm leading-relaxed mb-4" style="color: var(--color-text-muted);">
    Before any delivery, Kage runs a two-step hard gate. Both steps must report zero findings; the mechanical synthesis gate then requires a perfect 100/100 scan before results may be delivered.
  </p>
  <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
    <div class="rounded-2xl border p-4" style="border-color: var(--color-border);">
      <p class="text-xs font-black mb-1" style="color: var(--color-primary);">Step 1 — aislop_scan</p>
      <p class="text-xs leading-relaxed" style="color: var(--color-text-muted);">Scoped scan on changed files only (never unscoped full-repo). Any diagnostic above zero severity blocks the review.</p>
    </div>
    <div class="rounded-2xl border p-4" style="border-color: var(--color-border);">
      <p class="text-xs font-black mb-1" style="color: var(--color-primary);">Step 2 — anti-slop rules</p>
      <p class="text-xs leading-relaxed" style="color: var(--color-text-muted);">The vendored anti-slop skill review (code, UI, copywriting, human, layout filters) loaded via konoha.get_skill.</p>
    </div>
  </div>
  <div class="rounded-2xl border p-4" style="border-color: var(--color-border);">
    <p class="text-xs font-black mb-2" style="color: var(--color-text);">On FAIL — Kage → Anbu/Jonin remediation loop</p>
    <p class="text-xs leading-relaxed" style="color: var(--color-text-muted);">
      Findings are converted into concrete fix tasks delegated to <strong>anbu</strong> (or <strong>jonin</strong> for UI findings), re-scanned from scratch after every fix, bounded by a 7-cycle circuit breaker.
    </p>
  </div>
</section>

<Docs3DSection />

<section id="remote" class="glass-card-3d p-6 lg:p-8 rounded-3xl border scroll-mt-6" style="border-color: var(--color-border);">
  <h3 class="text-xl font-black tracking-tight mb-3" style="color: var(--color-text);">Remote Access &amp; Telegram</h3>
  <p class="text-sm leading-relaxed mb-4" style="color: var(--color-text-muted);">
    Konoha provides out-of-band remote operations via a bidirectional Telegram bot interface with persistent SQLite queuing.
  </p>
  <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
    <div class="rounded-2xl border p-4" style="border-color: var(--color-border);">
      <p class="text-xs font-black mb-1" style="color: var(--color-primary);">1-Way Alerts (Audit &amp; Gate Notifications)</p>
      <p class="text-xs leading-relaxed" style="color: var(--color-text-muted);">Every completed task passing the Kage Final Confidence Gate delivers structured verdict summaries and token telemetry directly to Telegram.</p>
    </div>
    <div class="rounded-2xl border p-4" style="border-color: var(--color-border);">
      <p class="text-xs font-black mb-1" style="color: var(--color-primary);">2-Way Interactive Bot &amp; Prompt Queue</p>
      <p class="text-xs leading-relaxed" style="color: var(--color-text-muted);">Send <code class="text-xs font-mono">/prompt &lt;task&gt;</code>, <code class="text-xs font-mono">/status</code>, or <code class="text-xs font-mono">/agents</code> to enqueue prompts in SQLite (<code class="text-xs font-mono">prompt_queue</code>).</p>
    </div>
  </div>
</section>

<section id="crypto" class="glass-card-3d p-6 lg:p-8 rounded-3xl border scroll-mt-6" style="border-color: var(--color-border);">
  <h3 class="text-xl font-black tracking-tight mb-3" style="color: var(--color-text);">Crypto Vault &amp; Secret Sanitization</h3>
  <p class="text-sm leading-relaxed mb-4" style="color: var(--color-text-muted);">
    Production-grade secret management ensures zero plaintext API tokens, bot keys, or credentials exist in databases, logs, or network wire.
  </p>
  <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
    <div class="rounded-2xl border p-4" style="border-color: var(--color-border);">
      <p class="text-xs font-black mb-1" style="color: var(--color-primary);">AES-256-GCM AEAD Encryption</p>
      <p class="text-xs leading-relaxed" style="color: var(--color-text-muted);">Sensitive values in <code class="text-xs font-mono">telegram_config</code> are encrypted at rest using AES-256-GCM with unique 96-bit IVs and 128-bit GMAC tags.</p>
    </div>
    <div class="rounded-2xl border p-4" style="border-color: var(--color-border);">
      <p class="text-xs font-black mb-1" style="color: var(--color-primary);">PBKDF2 Key Derivation</p>
      <p class="text-xs leading-relaxed" style="color: var(--color-text-muted);">Encryption keys derive via PBKDF2 (100,000 SHA-256 iterations) with persistent machine salt and environmental entropy.</p>
    </div>
  </div>
</section>

<section id="redteam" class="glass-card-3d p-6 lg:p-8 rounded-3xl border scroll-mt-6" style="border-color: var(--color-border);">
  <h3 class="text-xl font-black tracking-tight mb-3" style="color: var(--color-text);">Cybersecurity &amp; Red Teaming</h3>
  <p class="text-sm leading-relaxed mb-4" style="color: var(--color-text-muted);">
    Konoha equips the <strong>Akatsuki</strong> security specialist subagent with offensive security, penetration testing, and MITRE ATT&amp;CK red-teaming tradecraft.
  </p>
  <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
    <div class="rounded-2xl border p-4" style="border-color: var(--color-border);">
      <p class="text-xs font-black mb-1" style="color: var(--color-primary);">817 Anthropic Cybersecurity Skills</p>
      <p class="text-xs leading-relaxed" style="color: var(--color-text-muted);">Indexed into SQLite and vector search covering AD assessment, privilege escalation, reverse engineering, and defensive hardening.</p>
    </div>
    <div class="rounded-2xl border p-4" style="border-color: var(--color-border);">
      <p class="text-xs font-black mb-1" style="color: var(--color-primary);">Supply Chain Dependency Audit</p>
      <p class="text-xs leading-relaxed" style="color: var(--color-text-muted);">Local <code class="text-xs font-mono">pnpm audit --json</code> gate blocks delivery on any unapproved advisory across root and <code class="text-xs font-mono">apps/web</code>.</p>
    </div>
  </div>
</section>

<DocsApiTable />

<section id="clients" class="glass-card-3d p-6 lg:p-8 rounded-3xl border scroll-mt-6" style="border-color: var(--color-border);">
  <h3 class="text-xl font-black tracking-tight mb-3" style="color: var(--color-text);">Client Setup</h3>
  <p class="text-sm leading-relaxed mb-4" style="color: var(--color-text-muted);">
    Use the Clients screen to configure or remove MCP wiring per client. The runtime contract (Konoha + aislop, RTK shell filtering, guardrails) is injected into every client's agent instructions.
  </p>
  <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
    {#each CLIENT_CONFIGS as c}
      <div class="rounded-2xl border p-4" style="border-color: var(--color-border);">
        <p class="text-sm font-bold mb-1" style="color: var(--color-text);">{c.name}</p>
        <p class="text-[11px] font-mono break-all" style="color: var(--color-text-muted);">{c.config}</p>
      </div>
    {/each}
  </div>
</section>

<section id="cli" class="glass-card-3d p-6 lg:p-8 rounded-3xl border scroll-mt-6" style="border-color: var(--color-border);">
  <h3 class="text-xl font-black tracking-tight mb-3" style="color: var(--color-text);">CLI Commands</h3>
  <div class="space-y-2 font-mono text-xs">
    {#each CLI_COMMANDS as item}
      <div class="rounded-xl border px-4 py-3" style="border-color: var(--color-border);">
        <span class="font-bold" style="color: var(--color-primary);">{item.cmd}</span>
        <span style="color: var(--color-text-muted);"> — {item.desc}</span>
      </div>
    {/each}
  </div>
</section>
