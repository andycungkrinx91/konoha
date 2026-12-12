'use strict';

/**
 * Tokubetsu-Jonin visual chrome (top header + status pill badge + bottom Ninja Roster bar
 * + monospace footer) shared by all 14 drawio-projected workflow WebP diagrams so every
 * workflow asset in `assets/konoha-*.webp` matches the exact visual language of
 * `konoha-jonin-flow.webp`, `konoha-akatsuki-flow.webp`, and `konoha-anbu-flow.webp`.
 */

const FONT_SANS = "'Inter', 'Noto Sans', 'DejaVu Sans', sans-serif";
const FONT_MONO = "'JetBrains Mono', 'DejaVu Sans Mono', monospace";
const NINJA_ROSTER = ['genin', 'chunin', 'jonin', 'anbu', 'tokubetsu', 'kage', 'akatsuki', 'sannin', 'yamanaka'];

interface PageTheme {
  accent: string;
  badge: string;
  owner: string;
  subtitle: string;
  footer: string;
}

type PageThemeRow = readonly [key: string, accent: string, badge: string, owner: string, subtitle: string, footer: string];

const PAGE_THEME_ROWS: readonly PageThemeRow[] = [
  ['01', '#3B82F6', '60 CANONICAL TOOLS', 'sannin', '8 AI Clients · Native Tree-sitter + FTS5 · LangGraph.js Multi-Agent Runtime', '8 AI coding clients · 60 canonical MCP tools · 9 specialist ninjas · SQLite FTS5 + Granite/MiniLM · Headless Forma 3D'],
  ['02', '#14B8A6', '60-90% TOKEN SAVINGS', 'genin', 'On-Demand FTS5 + Semantic Retrieval · Bounded Tool Execution Lifecycle', 'Zero-bloat on-demand retrieval · SQLite FTS5 BM25 + semantic rerank · bounded read_file_range & code_search'],
  ['03', '#8B5CF6', 'MCP TOOL ROUTING', 'sannin', 'Canonical Tool Dispatch · Skill Discovery & Subagent Delegation Matrix', 'src/mcp/tool_dispatch.ts · find_skill / get_skill · lazy subagent spawn directives across 8 clients'],
  ['04', '#F97316', 'MODEL BRIDGE GATEWAY', 'anbu', 'Loopback HTTP Proxy (127.0.0.1:19999) · Multi-Provider Failover & Cost Guard', 'packages/adapters/src/bridge/ · loopback-only proxy · provider failover · per-turn token telemetry'],
  ['05', '#14B8A6', 'MULTI-ENGINE SEARCH', 'chunin', 'Resilient Web & Documentation Intel · SearXNG -> DuckDuckGo -> Wikipedia Fallback', 'Zero-API-key research chain · citation verification · gap-driven deep research loop'],
  ['06', '#10B981', 'SKILL GUARDIAN GATE', 'akatsuki', 'Git / External Skill Import · Format Normalization & Security Audit Pipeline', 'konoha skill add / import · repo-skills, claude-skills, hermes-skills · mandatory skill_guardian verification'],
  ['07', '#3B82F6', '60-90% CONTEXT SAVED', 'sannin', 'Full-Prompt Baseline vs Konoha On-Demand MCP + RTK Token Footprint', 'RTK shell output compression + SQLite FTS5 lazy skill loading + per-turn token budget governor'],
  ['10', '#8B5CF6', 'MEMORY AUTO-COMPACT', 'genin', 'Persistent Project Context · Session Ledger & Automatic Context Compaction', 'SQLite WAL session persistence · automatic compaction before context saturation · zero-drift resume safety'],
  ['12', '#10B981', 'RESILIENT UPGRADE', 'anbu', 'Cross-OS Package Manager Upgrade (1800s Timeout · Single-Stream Concurrency)', 'pnpm / npm / yarn 1800s fetch-timeout · network-concurrency=1 · post-upgrade forced runtime sync & boot probe'],
  ['15', '#3B82F6', 'ASYNC QUEUE WORKER', 'anbu', 'Inbound Prompt Queue · Isolated Worker Execution & Client-Aware Dispatch', 'packages/domain/src/queue/worker.ts · SQLite job lease · two-way Telegram & Web UI progress streaming'],
  ['17', '#8B5CF6', 'HEADLESS FORMA 3D', 'yamanaka', 'Zero-Blender Watertight Forma 3D · Pure-Script 2D/3D Image & Video Studio', 'Headless forma-3d / forma-mcp + Three.js/Manifold fallback · 2D/3D image & MP4 pure-script creative studio'],
  ['18', '#3B82F6', 'LANGGRAPH STATEGRAPH', 'sannin', 'Cyclic Multi-Agent StateGraph · @langchain/core Specialist Chains & HITL Pickers', 'Planner Phase (PLAN.md) · Gate 1 plan approval · specialist fan-out · Kage 100/100 review · Gate 2 sign-off'],
  ['19-guardrail', '#EF4444', 'FAIL-CLOSED GUARDRAILS', 'akatsuki', 'Cross-Harness Hook Enforcement · RTK & Ownership Gates · HITL Resolution', '8-client hook enforcement · rtk-required & write-ownership guards · fail-closed Gate 1 & Gate 2 HITL'],
  ['19-web', '#14B8A6', 'LOCAL WEB UI · 127.0.0.1', 'jonin', 'Authenticated Local Web UI (127.0.0.1:1404) · SSE Live Activity & /vault', 'Argon2id + timingSafeEqual auth · loopback-only bind · Yamanaka Studio · /vault · Doctor · Live Agent Activity'],
  ['20', '#EF4444', 'ZERO-LEAKAGE VAULT', 'akatsuki', 'AES-256-GCM AAD Vault · Pre-Decryption Policy · Ephemeral Broker & Scrubbing', 'vault_list / vault_run · konoha vault run · /vault Web UI HITL · SSRF/env allowlists · zero plaintext leaks']
];

const PAGE_THEMES: Record<string, PageTheme> = Object.fromEntries(
  PAGE_THEME_ROWS.map(([key, accent, badge, owner, subtitle, footer]) => [key, { accent, badge, owner, subtitle, footer }])
);

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function num(value: number): string {
  return String(Math.round(value * 100) / 100);
}

function resolvePageTheme(pageName: string): PageTheme {
  const numMatch = String(pageName || '').match(/^(\d+)/);
  const key = numMatch ? numMatch[1] : '';
  if (key === '19') {
    return /web ui|ingress/i.test(pageName) ? PAGE_THEMES['19-web'] : PAGE_THEMES['19-guardrail'];
  }
  if (PAGE_THEMES[key]) return PAGE_THEMES[key];
  return {
    accent: '#3B82F6',
    badge: 'KONOHA WORKFLOW',
    owner: 'sannin',
    subtitle: 'Konoha MCP Multi-Agent Architecture',
    footer: '60 canonical MCP tools · 9 specialist ninjas · LangGraph.js StateGraph · 8 AI coding clients'
  };
}

function renderTokubetsuHeader(pageWidth: number, pageName: string, version: string, theme: PageTheme): string {
  const cleanTitle = String(pageName || '').replace(/^\s*\d+\s*[.)-]?\s*/, '').toUpperCase();
  const titleFontSize = pageWidth >= 1450 ? 24 : 21;
  const subFontSize = pageWidth >= 1450 ? 13 : 11.5;
  const badgeW = Math.max(196, Math.min(248, theme.badge.length * 7.6 + 44));
  const badgeX = pageWidth - badgeW - 28;
  const subtitleText = `${theme.subtitle} · v${version}`;

  return `<g class="tokubetsu-chrome-header">`
    + `<text x="${num(pageWidth / 2)}" y="34" text-anchor="middle" font-family="${FONT_SANS}" font-size="${titleFontSize}" font-weight="800" fill="#0F172A" letter-spacing="0.4">${esc(cleanTitle)}</text>`
    + `<text x="${num(pageWidth / 2)}" y="55" text-anchor="middle" font-family="${FONT_SANS}" font-size="${subFontSize}" font-weight="500" fill="#475569">${esc(subtitleText)}</text>`
    + `<g transform="translate(${num(badgeX)}, 14)">`
    + `<rect width="${num(badgeW)}" height="26" rx="13" fill="#FFFFFF" stroke="${theme.accent}" stroke-width="1.5" filter="url(#cardShadow)"/>`
    + `<circle cx="15" cy="13" r="4" fill="${theme.accent}"/>`
    + `<text x="27" y="16.5" font-family="${FONT_MONO}" font-size="9.5" font-weight="700" fill="#0F172A">${esc(theme.badge)}</text>`
    + `</g></g>`;
}

function renderTokubetsuFooterAndRoster(pageWidth: number, pageHeight: number, theme: PageTheme): string {
  const chipW = pageWidth >= 1450 ? 84 : 74;
  const gap = 6;
  const rosterY = pageHeight - 44;
  const startX = 40;
  const ownerNorm = theme.owner === 'tokubetsu-jonin' ? 'tokubetsu' : theme.owner;

  const chips = NINJA_ROSTER.map((name, i) => {
    const x = startX + i * (chipW + gap);
    const on = name === ownerNorm;
    return `<rect class="roster-chip" x="${num(x)}" y="${num(rosterY)}" width="${chipW}" height="16" rx="8"`
      + ` fill="${on ? theme.accent : '#FFFFFF'}" stroke="${theme.accent}" stroke-width="${on ? '1.5' : '1'}" stroke-opacity="${on ? '1' : '0.35'}"/>`
      + `<text x="${num(x + chipW / 2)}" y="${num(rosterY + 11)}" text-anchor="middle" font-family="${FONT_MONO}"`
      + ` font-size="9" font-weight="700" fill="${on ? '#FFFFFF' : '#475569'}">${name}</text>`;
  }).join('');

  const ownerX = startX + NINJA_ROSTER.length * (chipW + gap) + 10;
  const footerY = pageHeight - 12;

  return `<g class="tokubetsu-chrome-footer">`
    + `<text x="${startX}" y="${num(rosterY - 6)}" font-family="${FONT_MONO}" font-size="8" font-weight="700" fill="#64748B">NINJA ROSTER · OWNER</text>`
    + chips
    + `<text x="${num(ownerX)}" y="${num(rosterY + 11)}" font-family="${FONT_MONO}" font-size="9" font-weight="700" fill="${theme.accent}">${esc(ownerNorm.toUpperCase())}</text>`
    + `<text x="${num(pageWidth / 2)}" y="${num(footerY)}" text-anchor="middle" font-family="${FONT_MONO}" font-size="10" font-weight="500" fill="#64748B">${esc(theme.footer)}</text>`
    + `</g>`;
}

/**
 * Computes a clean uniform transform that fits the drawio content bounds inside the
 * safe interior band between the Tokubetsu top header (y=72) and bottom roster/footer (h-64).
 */
function computeChromeContentTransform(
  pageWidth: number,
  pageHeight: number,
  bounds: { minX: number; minY: number; maxX: number; maxY: number } | null
): string {
  if (!bounds) return 'translate(0 0)';
  const topBand = 72;
  const bottomBand = 64;
  const sidePad = 24;
  const availW = Math.max(100, pageWidth - sidePad * 2);
  const availH = Math.max(100, pageHeight - topBand - bottomBand);
  const contentW = Math.max(1, bounds.maxX - bounds.minX);
  const contentH = Math.max(1, bounds.maxY - bounds.minY);
  const innerScale = Math.min(1, availW / contentW, availH / contentH);
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  const targetCx = pageWidth / 2;
  const targetCy = topBand + availH / 2;
  const tx = targetCx - cx * innerScale;
  const ty = targetCy - cy * innerScale;
  return innerScale < 0.999
    ? `translate(${num(tx)} ${num(ty)}) scale(${num(innerScale)})`
    : `translate(${num(tx)} ${num(ty)})`;
}

module.exports = {
  resolvePageTheme,
  renderTokubetsuHeader,
  renderTokubetsuFooterAndRoster,
  computeChromeContentTransform
};
