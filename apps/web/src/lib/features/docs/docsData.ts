export const DOC_SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'fts-docs', label: 'SQLite FTS5 Docs' },
  { id: 'architecture', label: 'Architecture & Agents' },
  { id: 'mcp', label: 'MCP Servers & Tools' },
  { id: 'sdlc', label: 'SDLC Lifecycle' },
  { id: 'slop-gate', label: 'Anti-Slop Delivery Gate' },
  { id: '3d', label: 'Generative 3D' },
  { id: 'remote', label: 'Remote Access & Telegram' },
  { id: 'crypto', label: 'Crypto Vault & Security' },
  { id: 'redteam', label: 'Cybersecurity & Red Teaming' },
  { id: 'api', label: 'Web API Reference' },
  { id: 'clients', label: 'Client Setup' },
  { id: 'cli', label: 'CLI Commands' }
];

export const CANONICAL_AGENTS = [
  { name: 'Sannin', role: 'Task triage & router', detail: 'Entry point for non-trivial work. Resolves task directory and orchestrates village pipeline.' },
  { name: 'Genin', role: 'Read-only exploration', detail: 'Codebase exploration, symbol search, dependency mapping, and evidence-backed findings. Never mutates files.' },
  { name: 'Kage', role: 'Architecture & review gate', detail: 'Deep architecture analysis, risk assessment, and blocking Kage Confidence Gate (≥98%) with two-step slop scan.' },
  { name: 'Jonin', role: 'Premium UI development', detail: 'Frontend builds with Taste-Skill Design Engine, typography dials, motion intensity, and layout invariants.' },
  { name: 'Anbu', role: 'Backend & remediation', detail: 'Backend services, bug fixes, DevOps, and slop-fix remediation when Delivery Gate reports findings.' },
  { name: 'Chunin', role: 'Research & evidence', detail: 'Web research, ecosystem documentation lookup, and factual evidence synthesis with citations.' },
  { name: 'Tokubetsu-Jonin', role: 'Technical writing & scribe', detail: 'Publication-grade documentation, API specifications, runbooks, and final handover reports.' },
  { name: 'Akatsuki', role: 'Red-team & blue-team', detail: 'Offensive penetration testing in sandboxes, defensive security auditing, and vulnerability review gates.' },
  { name: 'Yamanaka', role: '2D anime & generative 3D', detail: '2D Storyboard & Anime Studio (/yamanaka, /api/v1/yamanaka/*) and separated Generative 3D Studio (/3d/maker, /3d/setup, /api/v1/3d/*) with headless Forma 3D synthesis and refinement (Three.js/Manifold fallback).' }
];

export const MCP_SERVERS = [
  {
    name: 'konoha',
    live: true,
    tools: 'read_file_head, read_file_range, file_info, token_efficient_grep, get_file_structure, find_files_clean, website_ai_detector, docs_ai_detector, get_resolved_task_dir, find_skill, list_skills, get_skill, use_skills, optimize_report, build_from_source, build_from_text, sannin, kage, jonin, anbu, akatsuki, akatsuki_init, chunin, tokubetsu_jonin, genin, report_from_agent, get_project_context, save_project_context, query_project_memory, web_search, migrate_skills, save_persona_memory, query_persona_memory, list_persona_memories, delete_persona_memory, check_readiness, get_task_evidence, get_slop_findings, anti_slop, qa_codify, qa_e2e_run, get_soul, document_create, spreadsheet_create, presentation_create, diagram_create, animation_export',
    detail: 'Canonical skill discovery, bounded file I/O, 8-ninja subagent dispatch, AI-fingerprint detectors, and native document engines across all 8 clients.'
  },
  {
    name: 'native code intelligence',
    tools: 'code_index, code_search, code_symbol, code_context, code_impact, code_related, code_status, code_remove',
    detail: 'In-process hybrid Tree-sitter WASM AST + SQLite FTS5 + IBM Granite 97M embeddings + MiniLM L-6 reranker. No external server, no Python runtime.'
  },
  {
    name: 'aislop',
    tools: 'aislop_scan, aislop_fix, aislop_why, aislop_baseline',
    detail: 'Zero-AI-Slop code hygiene scanning and remediation. Read-only roles (genin, kage) receive scan + why; write roles (jonin, anbu) receive fix.'
  }
];

export const API_ENDPOINTS = [
  { method: 'POST', path: '/api/v1/auth/login', desc: 'Authenticate administrative session and receive secure HTTP-only cookie' },
  { method: 'GET', path: '/api/v1/auth/status', desc: 'Authentication status and bootstrap credentials state' },
  { method: 'POST', path: '/api/v1/auth/change-password', desc: 'Update administrative password (Argon2id hashing)' },
  { method: 'POST', path: '/api/v1/auth/logout', desc: 'Revoke active administrative session' },
  { method: 'GET', path: '/api/v1/csrf', desc: 'Session CSRF token (mutating requests require X-Konoha-Web-Token)' },
  { method: 'GET', path: '/api/v1/health', desc: 'Server health, version, database metrics, skills and agents counts' },
  { method: 'GET', path: '/api/v1/system/metrics', desc: 'System CPU/memory telemetry, GPU vendor/name/VRAM/utilization (or no_data when no probe answers), and Konoha feature metrics' },
  { method: 'GET', path: '/api/v1/detect-ai?target=', desc: 'Website AI-fingerprint detector (directory path or URL): 0–100 score, 0–20 = Human-Built' },
  { method: 'GET', path: '/api/v1/detect-docs?file_path=', desc: 'Document structure and writing-pattern heuristic scanner (.docx, .pdf, .pptx, .xlsx, .md, .txt; < 3.0% flagged ratio target)' },
  { method: 'POST', path: '/api/v1/detect-docs/text', desc: 'Analyze pasted text with local writing-pattern heuristics (body: { text: string })' },
  { method: 'GET', path: '/api/v1/bridges', desc: 'List configured LLM provider bridges' },
  { method: 'GET', path: '/api/v1/bridges/status', desc: 'Runtime status of bridges & OpenAI proxy gateway (port 19999)' },
  { method: 'GET', path: '/api/v1/agents', desc: 'Agent roster & model assignments (queried live from SQLite database)' },
  { method: 'GET', path: '/api/v1/skills', desc: 'Skill search (FTS5 / semantic vector mode, queried live from SQLite database)' },
  { method: 'POST', path: '/api/v1/skills/install', desc: 'Install a skill from the registry or local path' },
  { method: 'POST', path: '/api/v1/skills/reindex', desc: 'Re-index skills into SQLite FTS5 database' },
  { method: 'POST', path: '/api/v1/skills/reembed', desc: 'Rebuild neural embeddings (IBM Granite)' },
  { method: 'GET', path: '/api/v1/vectors/stats', desc: 'Vector index statistics and dimension telemetry' },
  { method: 'GET', path: '/api/v1/sdlc/tasks', desc: 'List SDLC tasks (filter by status/project)' },
  { method: 'POST', path: '/api/v1/sdlc/check-readiness', desc: 'Definition-of-Readiness check for task text' },
  { method: 'POST', path: '/api/v1/sdlc/tasks/reconcile', desc: 'Reconcile tasks against active filesystem and Git state' },
  { method: 'GET', path: '/api/v1/sdlc/config', desc: 'Project SDLC config (dor_mode, review_mode)' },
  { method: 'GET', path: '/api/v1/savings', desc: 'Token savings report (Konoha FTS5 tool calls)' },
  { method: 'GET', path: '/api/v1/telegram/config', desc: 'Telegram bot settings (AES-256 encrypted at rest, masked) plus live poller_running state' },
  { method: 'POST', path: '/api/v1/telegram/config', desc: 'Update Telegram bot token, chat ID, mode & secret; restarts in-process two-way polling when enabled' },
  { method: 'POST', path: '/api/v1/telegram/test', desc: 'Send test notification message to configured Telegram chat' },
  { method: 'POST', path: '/api/v1/telegram/enable', desc: 'Enable Telegram in SQLite and start in-process two-way polling (re-trigger after server restart)' },
  { method: 'POST', path: '/api/v1/telegram/disable', desc: 'Disable Telegram in SQLite and stop in-process two-way polling' },
  { method: 'GET', path: '/api/v1/queue/prompts', desc: 'List prompt queue jobs with agent assignments & state' },
  { method: 'POST', path: '/api/v1/queue/prompts', desc: 'Enqueue a remote prompt from Telegram or Web UI' },
  { method: 'GET', path: '/api/v1/webhooks', desc: 'List registered outbound notification webhooks' },
  { method: 'POST', path: '/api/v1/webhooks', desc: 'Create a new outbound webhook notification target' },
  { method: 'GET', path: '/api/v1/code/status', desc: 'Code intelligence index status per indexed root and semantic runtime readiness (alias: /api/v1/code-intel/status)' },
  { method: 'POST', path: '/api/v1/code/index', desc: 'Trigger incremental or forced repository code indexing (alias: /api/v1/code-intel/index)' },
  { method: 'POST', path: '/api/v1/code/search', desc: 'Hybrid AST + FTS5 + Granite 97M + MiniLM L-6 code search over the local index' },
  { method: 'POST', path: '/api/v1/code/related', desc: 'Structural graph + semantic discovery of files related to an anchor file or symbol' },
  { method: 'GET', path: '/api/v1/search/status', desc: 'SearXNG search engine status' },
  { method: 'POST', path: '/api/v1/search', desc: 'Zero-API-key web search' },
  { method: 'GET', path: '/api/v1/doctor', desc: 'Environment health diagnostics' },
  { method: 'POST', path: '/api/v1/doctor/repair', desc: 'Auto-repair detected issues' },
  { method: 'GET', path: '/api/v1/soul', desc: 'Agent soul archetype and behavioral memory' },
  { method: 'GET', path: '/api/v1/persona', desc: 'Persona memories (project-scoped)' },
  { method: 'GET', path: '/api/v1/projects', desc: 'Known projects & current workspace' },
  { method: 'GET', path: '/api/v1/clients', desc: 'Cross-client MCP configuration status' },
  { method: 'POST', path: '/api/v1/clients/:id/setup', desc: 'Inject Konoha MCP configuration into target coding client' },
  { method: 'POST', path: '/api/v1/clients/:id/remove', desc: 'Remove Konoha MCP configuration from target coding client' },
  { method: 'GET', path: '/api/v1/tools', desc: 'Canonical MCP tool catalog read from the tool router, with deprecated aliases still routed' },
  { method: 'GET', path: '/api/v1/docs/drift', desc: 'Documentation drift report: per-file modification times compared to the release cut' },
  { method: 'GET', path: '/api/v1/yamanaka/capabilities', desc: '2D Yamanaka Studio hardware, compute modes (auto/gpu/igpu/cpu), FFmpeg/Chromium probes, and biome presets' },
  { method: 'POST', path: '/api/v1/yamanaka/storyboard/generate', desc: 'Compile a prompt into a validated AnimeStorySpec storyboard and preview panels (/yamanaka)' },
  { method: 'POST', path: '/api/v1/yamanaka/anime/generate', desc: 'Start an asynchronous Threlte 2D anime MP4 render job (/yamanaka)' },
  { method: 'GET', path: '/api/v1/yamanaka/anime/jobs', desc: 'List active and persisted 2D anime render jobs' },
  { method: 'GET', path: '/api/v1/yamanaka/anime/:jobId/stream', desc: 'Stream live SSE progress events (job_started, render_progress, job_completed, job_failed) for a 2D anime job' },
  { method: 'GET', path: '/api/v1/yamanaka/anime/:jobId/video', desc: 'Stream rendered 2D anime episode.mp4 with HTTP byte-range (206) support' },
  { method: 'POST', path: '/api/v1/3d/generate', desc: 'Start a 3D generation job (prompt, or image_path from a prior upload, with headless Forma 3D refinement (Three.js/Manifold fallback))' },
  { method: 'POST', path: '/api/v1/3d/upload-image', desc: 'Upload a reference image for image-to-3D (PNG/JPEG/WebP, 12 MB cap, magic-byte validated)' },
  { method: 'GET', path: '/api/v1/3d/jobs', desc: '3D generation jobs with status, compute mode, and mesh statistics' },
  { method: 'GET', path: '/api/v1/3d/assets', desc: 'Generated 3D assets with GLB and export downloads' },
  { method: 'GET', path: '/api/v1/3d/assets/:assetId', desc: 'Inspect a single promoted 3D asset (skips /refine paths)' },
  { method: 'GET', path: '/api/v1/3d/telemetry', desc: '3D token and cost telemetry per job' },
  { method: 'GET', path: '/api/v1/events', desc: 'Server-sent events stream (live updates)' }
];

export const CLIENT_CONFIGS = [
  { name: 'Antigravity IDE / CLI', config: '~/.gemini/config/mcp_config.json' },
  { name: 'Cursor IDE / CLI', config: '~/.cursor/mcp.json' },
  { name: 'Claude Code CLI', config: '~/.claude.json' },
  { name: 'OpenCode IDE', config: '~/.config/opencode/opencode.json' },
  { name: 'Command Code CLI', config: '~/.commandcode/mcp.json' },
  { name: 'Codex IDE / CLI', config: '~/.codex/config.toml' },
  { name: 'Pi (pi.dev)', config: '~/.pi/agent/mcp.json' },
  { name: 'OMP Agent', config: '~/.omp/agent/mcp.json' }
];

export const WORKFLOW_PHASES = [
  'Route', 'Research', 'Explore', 'Plan', 'Execute', 'Review', 'Document', 'Handover'
];

export const CLI_COMMANDS = [
  { cmd: 'konoha init', desc: 'full setup: MCP servers, migrate local skills, configure supported clients' },
  { cmd: 'konoha embed', desc: 'rebuild neural vector embeddings for all skills (IBM Granite + MS MARCO Reranker)' },
  { cmd: 'konoha migrate [--clean|--rebuild-embeddings|--skills-dir]', desc: 're-index custom skills into SQLite FTS5 database' },
  { cmd: 'konoha test', desc: 'perform verification tests on the MCP server & tools' },
  { cmd: 'konoha status', desc: 'check installation health, database size, and loaded skills' },
  { cmd: 'konoha ui <start|build>', desc: 'serve the local Web Configuration UI in the foreground (port 1404), or build its bundle' },
  { cmd: 'konoha task <list|show|slop>', desc: 'inspect SDLC tasks and persisted slop results' },
  { cmd: 'konoha skill <list|search|add|remove>', desc: 'manage skills from the public registry (skills.sh)' },
  { cmd: 'konoha doctor [--repair]', desc: 'environment diagnostics and auto-repair' },
  { cmd: 'konoha telegram <status|config|enable|disable|test|notify-kage|start-poller|stop-poller>', desc: 'manage Telegram config and alerts (two-way polling currently runs in-process via Web UI /remote)' },
  { cmd: 'konoha queue <status|list|clear|retry>', desc: 'manage remote inbound prompt queue and offline worker jobs' },
  { cmd: 'konoha agent <list|check>', desc: 'list active ninja subagents and verify model provider bindings' },
  { cmd: 'konoha data <backup|rebuild-fts|prune>', desc: 'manage SQLite online backups, rebuild search indexes, and prune telemetry' }
];
