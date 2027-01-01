'use strict';

/**
 * Decides whether a dispatched subagent prompt should advertise the Konoha MCP
 * catalog.
 *
 * Advertising tools a client cannot call costs the full catalog on every turn
 * of that task and invites hallucinated `mcp__konoha__*` calls. Omitting them
 * where the server is genuinely attached costs capability. So attachment is
 * resolved from evidence, and absence must be positively proven before the
 * block is dropped:
 *
 *   - an explicit `mcpAttached` boolean from the launch path wins (handshake);
 *   - otherwise the client's own registration status is read;
 *   - if status is unavailable, unreadable, or does not report registration
 *     fields at all, the block is kept (unknown is not absence).
 */

const REGISTRATION_FIELDS = ['mcpKonoha', 'mcpSkillsDb', 'configured'];

type StatusResolver = (client: string) => unknown;

let _statusResolver: StatusResolver | null = null;

function defaultStatusResolver(client: string): unknown {
  if (!_statusResolver) {
    _statusResolver = require('../agent_manager').getClientStatus as StatusResolver;
  }
  return _statusResolver(client);
}

interface RegistrationStatus {
  registered: boolean;
  fields: string[];
}

function readRegistration(status: unknown): RegistrationStatus | null {
  if (!status || typeof status !== 'object') return null;
  const rec = status as Record<string, unknown>;
  // Missing/unreadable client config (isolated HOME or sandbox) is unknown, not proof of detachment.
  if (rec.mcpConfigExists === false || rec.mcpGlobal === false || rec.configExists === false) return null;
  const fields = REGISTRATION_FIELDS.filter((field) => typeof rec[field] === 'boolean');
  if (fields.length === 0) return null;
  return { registered: fields.some((field) => rec[field] === true), fields };
}

export interface SubagentToolPolicy {
  client: string | null;
  attached: boolean;
  source: string;
  detail: string;
}

export function resolveSubagentToolPolicy(input: {
  client?: string | null;
  mcpAttached?: boolean;
  statusResolver?: StatusResolver;
} = {}): SubagentToolPolicy {
  const { client = null, mcpAttached, statusResolver = defaultStatusResolver } = input;
  const normalizedClient = client ? String(client).toLowerCase() : null;
  if (typeof mcpAttached === 'boolean') {
    return {
      client: normalizedClient,
      attached: mcpAttached,
      source: 'dispatch_handshake',
      detail: mcpAttached ? 'launch path reports the server attached' : 'launch path reports no server attached'
    };
  }
  if (!normalizedClient) {
    return { client: null, attached: true, source: 'unverified', detail: 'no active client reported' };
  }
  let status: unknown;
  try {
    status = statusResolver(normalizedClient);
  } catch (err) {
    const message = err && (err as Error).message ? (err as Error).message : 'status lookup failed';
    return { client: normalizedClient, attached: true, source: 'status_error', detail: message };
  }
  const registration = readRegistration(status);
  if (!registration) {
    return { client: normalizedClient, attached: true, source: 'unverified', detail: 'status does not report MCP registration' };
  }
  return {
    client: normalizedClient,
    attached: registration.registered,
    source: 'client_config',
    detail: registration.registered
      ? `konoha server registered (${registration.fields.join(', ')})`
      : `konoha server not registered (${registration.fields.join(', ')})`
  };
}

export function buildNotAttachedNote(client: string | null): string {
  const who = client ? `the ${client} client` : 'this client';
  return (
    '\n## MCP Tools\n' +
    `No Konoha MCP server is registered for ${who}, so no \`mcp__konoha__*\`, or \`mcp__aislop__*\` tool exists in this session. ` +
    'Do not call them. Complete the task with the client\'s own file, search, and shell tools, and keep edits bounded.\n'
  );
}

function _loadManifestToolCatalog(): string[] {
  // Compiled JS lives in dist/src/mcp/, so ../../../src/mcp_tool_manifest.json
  // resolves the repo copy at runtime; keep earlier fallbacks for source/flat layouts.
  const candidates = [
    '../mcp_tool_manifest.json',
    '../../src/mcp_tool_manifest.json',
    '../../../src/mcp_tool_manifest.json',
  ];
  let manifest: { tools?: Array<{ name?: string }> } | null = null;
  for (const candidate of candidates) {
    try {
      manifest = require(candidate) as { tools?: Array<{ name?: string }> };
      break;
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      const msg = (err as { message?: string } | null)?.message || '';
      if (code !== 'MODULE_NOT_FOUND' || !msg.includes(candidate)) throw err;
    }
  }
  if (!manifest) {
    throw new Error('buildSubagentMcpBlock: mcp_tool_manifest.json not found');
  }
  const arr = Array.isArray(manifest.tools) ? manifest.tools : [];
  const names = arr.map((t) => t && t.name).filter(Boolean) as string[];
  if (names.length === 0) {
    throw new Error('buildSubagentMcpBlock: empty tool catalog from mcp_tool_manifest.json — refusing to emit a parity claim without the manifest.');
  }
  return names;
}

const BOUNDED_FILE_HEAD_TOOLS = [
  'read_file_head',
  'read_file_range',
  'file_info'
];

const CORE_SUBAGENT_TAIL_TOOLS = [
  'get_file_structure',
  'find_files_clean',
  'find_skill',
  'get_skill',
  'use_skills',
  'code_search',
  'code_symbol',
  'code_impact',
  'sannin',
  'report_from_agent',
  'qa_codify',
  'qa_e2e_run'
];

const ROLE_SUBAGENT_TOOLS: Record<string, readonly string[]> = {
  jonin: ['build_from_text', 'build_from_source', 'website_ai_detector'],
  anbu: ['get_task_evidence', 'get_slop_findings', 'anti_slop', 'vault_list', 'vault_run', 'cve_lookup'],
  'tokubetsu-jonin': ['document_create', 'spreadsheet_create', 'presentation_create', 'diagram_create', 'animation_export', 'diagram_export', 'docs_ai_detector'],
  chunin: ['web_search', 'image_search'],
  akatsuki: ['akatsuki_init', 'anti_slop', 'vault_list', 'vault_run', 'cve_lookup'],
  kage: ['get_task_evidence', 'get_slop_findings', 'check_readiness', 'cve_lookup'],
  genin: ['code_context', 'code_related', 'code_status'],
  yamanaka: ['image_search', 'diagram_create', 'animation_export']
};

export function buildSubagentMcpBlock(client: string | null = null, agentName: string | null = null, options: Record<string, unknown> = {}): string {
  const policy = resolveSubagentToolPolicy({ client, ...options });
  if (!policy.attached) return buildNotAttachedNote(client);
  const normAgent = (agentName || '').toLowerCase().replace(/_/g, '-');
  const catalog = _loadManifestToolCatalog();
  const catalogSet = new Set(catalog);
  const boundedGrepTool = catalog.find((name) => name.endsWith('_efficient_grep'));
  const coreSubagentTools = [
    ...BOUNDED_FILE_HEAD_TOOLS,
    ...(boundedGrepTool ? [boundedGrepTool] : []),
    ...CORE_SUBAGENT_TAIL_TOOLS
  ];
  const featuredSet = new Set<string>();
  for (const name of [...coreSubagentTools, ...(ROLE_SUBAGENT_TOOLS[normAgent] || [])]) {
    if (catalogSet.has(name)) featuredSet.add(name);
  }
  const tools = Array.from(featuredSet).map((name) => `- \`mcp__konoha__${name}\``);
  tools.push('- `mcp__aislop__aislop_scan`');
  tools.push('- `mcp__aislop__aislop_why`');
  if (['jonin', 'anbu'].includes(normAgent)) {
    tools.push('- `mcp__aislop__aislop_fix`');
  }

  let boundaries = (
    '### Strict Tool Boundaries\n' +
    'Prefer archetype specialty (genin read-only, chunin research, jonin UI/taste-skill, anbu backend/QA, tokubetsu docs, akatsuki security, kage review, sannin triage).\n'
  );
  if (['genin', 'kage', 'advisor'].includes(normAgent)) {
    boundaries += (
      'For aislop MCP: you may call `aislop_scan` and `aislop_why`. ' +
      'You are strictly forbidden from calling `aislop_fix` or `aislop_baseline` (read-only mandate).\n'
    );
  }
  if (normAgent === 'genin' || normAgent === 'advisor') {
    const label = normAgent === 'advisor' ? 'Advisor' : 'Genin';
    boundaries += (
      `${label} Read-Only Invariant: You are strictly in read-only mode. You are forbidden from calling file mutation tools or executing file-modifying scripts. Perform non-destructive exploration, verification, and supervision only.\n`
    );
  }

  return `\n## MCP Tools Available To You\n${tools.join('\n')}\n\n${boundaries}`;
}

module.exports = {
  REGISTRATION_FIELDS,
  resolveSubagentToolPolicy,
  buildNotAttachedNote,
  buildSubagentMcpBlock
};
