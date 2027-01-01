/**
 * Konoha file-tools router — Node orchestration spawning Python workers.
 */
'use strict';

import * as fs from 'node:fs';
import * as path from 'node:path';
import { getToolEntry, loadManifest } from './mcp/manifest';
import { loadWorkspacePackage } from './workspace_pkg';
const MCP_MANIFEST = loadManifest();
const { swallow } = loadWorkspacePackage<{ swallow: <T>(err: T, site: string) => T }>(
  '@konoha/kernel/swallowed_error',
  'kernel'
);

import {
  isIdeInstallationDirectory,
  setWorkspaceRoot,
  getWorkspaceRoot,
  uriToPath,
  resolveInputPath,
  assertWithinAllowed
} from './file_tools_router_paths';

type ReadFileRangeWorkerMod = typeof import('./file_tools/read_file_range');
type ReadFileHeadWorkerMod = typeof import('./file_tools/read_file_head');
type FileInfoWorkerMod = typeof import('./file_tools/file_info');
type TokenEfficientGrepWorkerMod = typeof import('./file_tools/token_efficient_grep');
type GetFileStructureWorkerMod = typeof import('./file_tools/get_file_structure');
type FindFilesCleanWorkerMod = typeof import('./file_tools/find_files_clean');
type CodeIntelToolsMod = typeof import('./code_intel/tools');
type GeninGuardMod = typeof import('./mcp/genin_guard');

let _readFileRangeWorker: ReadFileRangeWorkerMod['readFileRange'] | null = null;
let _readFileHeadWorker: ReadFileHeadWorkerMod['readFileHead'] | null = null;
let _fileInfoWorker: FileInfoWorkerMod['fileInfo'] | null = null;
let _tokenEfficientGrepWorker: TokenEfficientGrepWorkerMod['tokenEfficientGrep'] | null = null;
let _getFileStructureWorker: GetFileStructureWorkerMod['getFileStructure'] | null = null;
let _findFilesCleanWorker: FindFilesCleanWorkerMod['findFilesClean'] | null = null;
let _codeIntelTools: CodeIntelToolsMod | null = null;
let _geninGuard: GeninGuardMod | null = null;

function getReadFileRangeWorker(): ReadFileRangeWorkerMod['readFileRange'] {
  if (!_readFileRangeWorker) _readFileRangeWorker = (require('./file_tools/read_file_range') as ReadFileRangeWorkerMod).readFileRange;
  return _readFileRangeWorker;
}

function getReadFileHeadWorker(): ReadFileHeadWorkerMod['readFileHead'] {
  if (!_readFileHeadWorker) _readFileHeadWorker = (require('./file_tools/read_file_head') as ReadFileHeadWorkerMod).readFileHead;
  return _readFileHeadWorker;
}

function getFileInfoWorker(): FileInfoWorkerMod['fileInfo'] {
  if (!_fileInfoWorker) _fileInfoWorker = (require('./file_tools/file_info') as FileInfoWorkerMod).fileInfo;
  return _fileInfoWorker;
}

function getTokenEfficientGrepWorker(): TokenEfficientGrepWorkerMod['tokenEfficientGrep'] {
  if (!_tokenEfficientGrepWorker) _tokenEfficientGrepWorker = (require('./file_tools/token_efficient_grep') as TokenEfficientGrepWorkerMod).tokenEfficientGrep;
  return _tokenEfficientGrepWorker;
}

function getGetFileStructureWorker(): GetFileStructureWorkerMod['getFileStructure'] {
  if (!_getFileStructureWorker) _getFileStructureWorker = (require('./file_tools/get_file_structure') as GetFileStructureWorkerMod).getFileStructure;
  return _getFileStructureWorker;
}

function getFindFilesCleanWorker(): FindFilesCleanWorkerMod['findFilesClean'] {
  if (!_findFilesCleanWorker) _findFilesCleanWorker = (require('./file_tools/find_files_clean') as FindFilesCleanWorkerMod).findFilesClean;
  return _findFilesCleanWorker;
}

function getCodeIntelTools(): CodeIntelToolsMod {
  if (!_codeIntelTools) _codeIntelTools = require('./code_intel/tools') as CodeIntelToolsMod;
  return _codeIntelTools;
}

function getGeninGuard(): GeninGuardMod {
  if (!_geninGuard) _geninGuard = require('./mcp/genin_guard') as GeninGuardMod;
  return _geninGuard;
}

import { normalizeToolArguments, validateToolArguments, type JsonSchemaNode } from './mcp/arg_validation';

type AnyRec = Record<string, unknown>;

interface ToolResult {
  text?: string;
  error?: string;
  isError?: boolean;
  exists?: boolean;
  not_found?: boolean;
  is_directory?: boolean;
  hint?: string;
  total_lines?: number;
  complete?: boolean;
  next_range?: number[] | null;
  start_line?: number;
  end_line?: number;
  returned_range?: number[];
  line_count?: number | null;
  pagination?: { is_clamped?: boolean };
  remaining_lines?: number;
  files?: unknown[];
  [key: string]: unknown;
}

function formatToolResult(data: ToolResult): { text: string; isError: boolean } {
  if (data.error) {
    return { text: JSON.stringify({ error: data.error }), isError: true };
  }
  if (data.exists === false || data.not_found === true || typeof data.hint === 'string') {
    return { text: JSON.stringify(data), isError: false };
  }
  if (typeof data.text === 'string') {
    if (data.total_lines !== undefined && !data.complete && data.next_range) {
      const start = data.start_line || (data.returned_range ? data.returned_range[0] : 1);
      const end = data.end_line || (data.returned_range ? data.returned_range[1] : data.line_count);
      const clampedHint = (data.pagination && data.pagination.is_clamped)
        ? ' (auto-clamped to chunk window; use next range to continue)'
        : '';
      const footer = `\n\n[Showing lines ${start}-${end} of ${data.total_lines}${clampedHint}. Next range: [${data.next_range.join(', ')}]. Remaining: ${data.remaining_lines} lines.]`;
      return { text: data.text + footer, isError: Boolean(data.isError) };
    }
    return { text: data.text, isError: Boolean(data.isError) };
  }
  if (Array.isArray(data.files)) {
    return { text: JSON.stringify(data), isError: Boolean(data.isError) };
  }
  return {
    text: JSON.stringify(data),
    isError: Boolean(data.isError || data.status === 'error' || data.ok === false)
  };
}

function readFileRange(args: AnyRec = {}): ToolResult {
  const filePath = args.path || args.file_path || args.filepath || args.FilePath || args.Path;
  let start_line = args.start_line !== undefined ? args.start_line : (
    args.StartLine !== undefined ? args.StartLine : (
      args.start !== undefined ? args.start : (
        args.line_start !== undefined ? args.line_start : (
          args.from !== undefined ? args.from : (
            args.offset !== undefined ? args.offset : (
              args.line !== undefined ? args.line : undefined
            )
          )
        )
      )
    )
  );
  let end_line = args.end_line !== undefined ? args.end_line : (
    args.EndLine !== undefined ? args.EndLine : (
      args.end !== undefined ? args.end : (
        args.line_end !== undefined ? args.line_end : (
          args.to !== undefined ? args.to : (
            args.limit !== undefined && start_line !== undefined ? (Number(start_line) + Number(args.limit) - 1) : (
              args.lines !== undefined && start_line !== undefined ? (Number(start_line) + Number(args.lines) - 1) : undefined
            )
          )
        )
      )
    )
  );

  if (Array.isArray(args.range) && args.range.length >= 2) {
    if (start_line === undefined) start_line = (args.range as unknown[])[0];
    if (end_line === undefined) end_line = (args.range as unknown[])[1];
  }

  if (start_line === undefined) {
    return { error: 'start_line is required' };
  }
  if (end_line === undefined) {
    end_line = start_line;
  }

  const resolved = resolveInputPath(filePath);
  return { ...getReadFileRangeWorker()({
    path: resolved,
    start_line: Number(start_line),
    end_line: Number(end_line),
    byte_budget: args.byte_budget !== undefined ? Number(args.byte_budget) : (args.max_bytes !== undefined ? Number(args.max_bytes) : undefined),
    auto_paginate: args.auto_paginate !== undefined ? Boolean(args.auto_paginate) : true,
    workspace: getWorkspaceRoot()
  }) };
}

function readFileHead(args: AnyRec = {}): ToolResult {
  const filePath = args.path || args.file_path || args.filepath || args.FilePath || args.Path;
  const max_lines = args.max_lines !== undefined ? args.max_lines : (args.lines !== undefined ? args.lines : (args.limit !== undefined ? args.limit : args.count));
  const resolved = resolveInputPath(filePath);
  const payload: AnyRec = { path: resolved, workspace: getWorkspaceRoot() };
  if (max_lines !== undefined) {
    payload.max_lines = Number(max_lines);
  } else if (process.env.KONOHA_TIGHT_BOUNDED === '1') {
    payload.max_lines = 50;
  }
  return { ...getReadFileHeadWorker()(payload as AnyRec) };
}

function fileInfo(args: AnyRec = {}): ToolResult {
  const filePath = args.path || args.file_path || args.filepath || args.FilePath || args.Path;
  const resolved = resolveInputPath(filePath);
  return { ...getFileInfoWorker()({ path: resolved, workspace: getWorkspaceRoot() } as AnyRec) };
}

function tokenEfficientGrep(args: AnyRec = {}): ToolResult {
  const pattern = args.pattern || args.Pattern;
  const { glob, file_glob, ignore_case, max_matches, CaseInsensitive } = args;
  if (!pattern) {
    return { error: 'pattern is required' };
  }
  const dirPath = args.dir || args.path || args.file_path || args.directory || args.dir_path || args.DirectoryPath || '.';
  const resolvedDir = resolveInputPath(dirPath);
  const finalGlob = glob || file_glob || args.Glob;

  const payload: AnyRec = { pattern, dir: resolvedDir, workspace: getWorkspaceRoot() };
  if (finalGlob) payload.glob = finalGlob;
  const effIgnoreCase = ignore_case !== undefined ? ignore_case : CaseInsensitive;
  if (effIgnoreCase !== undefined) payload.ignore_case = effIgnoreCase;
  if (max_matches !== undefined) payload.max_matches = max_matches;
  else if (process.env.KONOHA_TIGHT_BOUNDED === '1') payload.max_matches = 15;
  return { ...getTokenEfficientGrepWorker()(payload as AnyRec) };
}

function getFileStructure(args: AnyRec = {}): ToolResult {
  const filePath = args.path || args.file_path || args.filepath || args.FilePath || args.Path || args.dir_path || args.dir || args.DirectoryPath || '.';
  const resolved = resolveInputPath(filePath);
  const payload: AnyRec = { path: resolved, workspace: getWorkspaceRoot() };
  if (args.page !== undefined) payload.page = args.page;
  if (args.limit !== undefined) payload.limit = args.limit;
  if (args.page_size !== undefined) payload.page_size = args.page_size;
  if (args.max_entries !== undefined) payload.max_entries = args.max_entries;
  return { ...getGetFileStructureWorker()(payload as AnyRec) };
}

function findFilesClean(args: AnyRec = {}): ToolResult {
  const pattern = args.pattern || args.Pattern || '*';
  const dirPath = args.dir || args.path || args.file_path || args.directory || args.dir_path || args.DirectoryPath || args.root_dir || args.rootDir || '.';
  const resolvedDir = resolveInputPath(dirPath);
  const payload: AnyRec = {
    pattern,
    dir: resolvedDir,
    workspace: getWorkspaceRoot()
  };
  if (args.limit !== undefined) payload.limit = args.limit;
  return { ...getFindFilesCleanWorker()(payload as AnyRec) };
}

let _toolDispatchModule: ServerToolBoundary | null = null;
interface ServerToolBoundary {
  executeTool(toolName: string, args: Record<string, unknown>): Promise<string>;
  executeToolSync(toolName: string, args: Record<string, unknown>): string;
}
function getToolDispatchModule(): ServerToolBoundary {
  if (!_toolDispatchModule) {
    _toolDispatchModule = require('./mcp/tool_dispatch') as ServerToolBoundary;
  }
  return _toolDispatchModule;
}

function _formatSkillToolText(raw: unknown): { text: string; isError: boolean } {
  const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
  let isError = false;
  try {
    const parsed = JSON.parse(text) as { error?: unknown; status?: unknown; ok?: unknown } | null;
    isError = Boolean(
      typeof parsed === 'object' &&
      parsed !== null &&
      (Boolean(parsed.error) || parsed.status === 'error' || parsed.ok === false)
    );
  } catch (err) {
    swallow(err, 'file_tools_router:formatSkillToolText');
  }
  return { text, isError };
}

async function runNodeSkillToolAsync(toolName: string, args: AnyRec): Promise<{ text: string; isError?: boolean } | { error: string; text: string; isError: boolean }> {
  try {
    return _formatSkillToolText(await getToolDispatchModule().executeTool(toolName, args));
  } catch (err) {
    return { error: (err as Error).message || String(err), text: JSON.stringify({ error: (err as Error).message || String(err) }), isError: true };
  }
}

function runNodeSkillTool(toolName: string, args: AnyRec): { text: string; isError?: boolean } | { error: string; text: string; isError: boolean } {
  try {
    return _formatSkillToolText(getToolDispatchModule().executeToolSync(toolName, args));
  } catch (err) {
    return { error: (err as Error).message || String(err), text: JSON.stringify({ error: (err as Error).message || String(err) }), isError: true };
  }
}

type ToolHandler = (args: AnyRec) => ToolResult | Promise<ToolResult>;

const TOOL_HANDLERS: Record<string, ToolHandler> = {
  read_file_range: (a) => readFileRange(a),
  read_file_head: (a) => readFileHead(a),
  file_info: (a) => fileInfo(a),
  token_efficient_grep: (a) => tokenEfficientGrep(a),
  get_file_structure: (a) => getFileStructure(a),
  find_files_clean: (a) => findFilesClean(a),
  find_skill: (a) => runNodeSkillTool('find_skill', a),
  list_skills: (a) => runNodeSkillTool('list_skills', a),
  get_skill: (a) => runNodeSkillTool('get_skill', a),
  optimize_report: (a) => runNodeSkillTool('optimize_report', a),
  build_from_source: (a) => runNodeSkillTool('build_from_source', a),
  build_from_text: (a) => runNodeSkillTool('build_from_text', a),
  sannin: (a) => runNodeSkillTool('sannin', a),
  kage: (a) => runNodeSkillTool('kage', a),
  jonin: (a) => runNodeSkillTool('jonin', a),
  anbu: (a) => runNodeSkillTool('anbu', a),
  akatsuki: (a) => runNodeSkillTool('akatsuki', a),
  akatsuki_init: (a) => runNodeSkillTool('akatsuki_init', a),
  yamanaka: (a) => runNodeSkillTool('yamanaka', a),
  chunin: (a) => runNodeSkillTool('chunin', a),
  tokubetsu_jonin: (a) => runNodeSkillTool('tokubetsu_jonin', a),
  genin: (a) => runNodeSkillTool('genin', a),
  report_from_agent: (a) => runNodeSkillTool('report_from_agent', a),
  get_project_context: (a) => runNodeSkillTool('get_project_context', a),
  save_project_context: (a) => runNodeSkillTool('save_project_context', a),
  query_project_memory: (a) => runNodeSkillTool('query_project_memory', a),
  web_search: (a) => runNodeSkillTool('web_search', a),
  image_search: (a) => runNodeSkillTool('image_search', a),
  migrate_skills: (a) => runNodeSkillTool('migrate_skills', a),
  save_persona_memory: (a) => runNodeSkillTool('save_persona_memory', a),
  query_persona_memory: (a) => runNodeSkillTool('query_persona_memory', a),
  list_persona_memories: (a) => runNodeSkillTool('list_persona_memories', a),
  delete_persona_memory: (a) => runNodeSkillTool('delete_persona_memory', a),
  get_resolved_task_dir: (a) => runNodeSkillTool('get_resolved_task_dir', a),
  check_readiness: (a) => runNodeSkillTool('check_readiness', a),
  get_task_evidence: (a) => runNodeSkillTool('get_task_evidence', a),
  code_index: (a) => getCodeIntelTools().code_index(a),
  code_search: (a) => getCodeIntelTools().code_search(a),
  code_symbol: (a) => getCodeIntelTools().code_symbol(a),
  code_context: (a) => getCodeIntelTools().code_context(a),
  code_impact: (a) => getCodeIntelTools().code_impact(a),
  code_related: (a) => getCodeIntelTools().code_related(a),
  code_status: (a) => getCodeIntelTools().code_status(a),
  code_remove: (a) => getCodeIntelTools().code_remove(a),
  get_slop_findings: (a) => runNodeSkillTool('get_slop_findings', a),
  website_ai_detector: (a) => runNodeSkillTool('website_ai_detector', a),
  docs_ai_detector: (a) => runNodeSkillTool('docs_ai_detector', a),
  qa_codify: (a) => require('./workflow/qa-automation/qa_tools').qaCodify(a),
  qa_e2e_run: (a) => require('./workflow/qa-automation/qa_tools').qaE2eRun(a),
  use_skills: (a) => runNodeSkillTool('use_skills', a),
  anti_slop: (a) => runNodeSkillTool('anti_slop', a),
  get_soul: (a) => runNodeSkillTool('get_soul', a),
  document_create: (a) => runNodeSkillTool('document_create', a),
  spreadsheet_create: (a) => runNodeSkillTool('spreadsheet_create', a),
  presentation_create: (a) => runNodeSkillTool('presentation_create', a),
  diagram_create: (a) => runNodeSkillTool('diagram_create', a),
  diagram_export: (a) => runNodeSkillTool('diagram_export', a),
  animation_export: (a) => runNodeSkillTool('animation_export', a),
  vault_list: (a) => require('./mcp/vault_tools').handleVaultList(a),
  vault_run: (a) => runNodeSkillTool('vault_run', a),
  cve_lookup: (a) => require('./mcp/cve_tools').handleCveLookupSync(a)
};

// Normalize + validate without running the handler. The async MCP transport
// needs the same guards `dispatchTool` applies before it can hand a graph tool
// to the LangGraph executor instead of the sync handler table.
const ASYNC_TOOL_HANDLERS: Record<string, ToolHandler> = {
  find_skill: (a) => runNodeSkillToolAsync('find_skill', a),
  sannin: (a) => runNodeSkillToolAsync('sannin', a),
  kage: (a) => runNodeSkillToolAsync('kage', a),
  jonin: (a) => runNodeSkillToolAsync('jonin', a),
  anbu: (a) => runNodeSkillToolAsync('anbu', a),
  akatsuki: (a) => runNodeSkillToolAsync('akatsuki', a),
  yamanaka: (a) => runNodeSkillToolAsync('yamanaka', a),
  chunin: (a) => runNodeSkillToolAsync('chunin', a),
  tokubetsu_jonin: (a) => runNodeSkillToolAsync('tokubetsu_jonin', a),
  genin: (a) => runNodeSkillToolAsync('genin', a),
  report_from_agent: (a) => runNodeSkillToolAsync('report_from_agent', a),
  code_index: (a) => getCodeIntelTools().code_index_async(a),
  code_search: (a) => getCodeIntelTools().code_search_async(a),
  code_symbol: (a) => getCodeIntelTools().code_symbol_async(a),
  code_context: (a) => getCodeIntelTools().code_context_async(a),
  code_impact: (a) => getCodeIntelTools().code_impact_async(a),
  code_related: (a) => getCodeIntelTools().code_related_async(a),
  qa_e2e_run: (a) => require('./workflow/qa-automation/qa_tools').qaE2eRunAsync(a),
  anti_slop: (a) => runNodeSkillToolAsync('anti_slop', a),
  web_search: (a) => runNodeSkillToolAsync('web_search', a),
  image_search: (a) => runNodeSkillToolAsync('image_search', a),
  website_ai_detector: (a) => runNodeSkillToolAsync('website_ai_detector', a),
  docs_ai_detector: (a) => runNodeSkillToolAsync('docs_ai_detector', a),
  document_create: (a) => runNodeSkillToolAsync('document_create', a),
  spreadsheet_create: (a) => runNodeSkillToolAsync('spreadsheet_create', a),
  presentation_create: (a) => runNodeSkillToolAsync('presentation_create', a),
  diagram_create: (a) => runNodeSkillToolAsync('diagram_create', a),
  diagram_export: (a) => runNodeSkillToolAsync('diagram_export', a),
  animation_export: (a) => runNodeSkillToolAsync('animation_export', a),
  vault_list: (a) => Promise.resolve(require('./mcp/vault_tools').handleVaultList(a)),
  vault_run: (a) => require('./mcp/vault_tools').handleVaultRun(a),
  cve_lookup: (a) => require('./mcp/cve_tools').handleCveLookup(a)
};

function sanitizeValidationArgsForSchema(
  name: string,
  schema: JsonSchemaNode | undefined,
  validationArgs: unknown
): void {
  if (!schema || schema.additionalProperties !== false || !validationArgs || typeof validationArgs !== 'object' || Array.isArray(validationArgs)) {
    return;
  }
  const { normalizeAgentName } = getGeninGuard();
  const obj = validationArgs as AnyRec;
  // Preserve undeclared self-attribution checks specifically on the `akatsuki` tool
  const keepStrictAkatsukiAttr = name === 'akatsuki';
  if ((!schema.properties || !Object.prototype.hasOwnProperty.call(schema.properties, 'agent'))
      && (!keepStrictAkatsukiAttr || normalizeAgentName(obj.agent) !== 'akatsuki')) {
    delete obj.agent;
  }
  if ((!schema.properties || !Object.prototype.hasOwnProperty.call(schema.properties, 'agent_name'))
      && (!keepStrictAkatsukiAttr || normalizeAgentName(obj.agent_name) !== 'akatsuki')) {
    delete obj.agent_name;
  }
}

const GUARDED_TOOL_SET = new Set<string>([
  'code_index',
  'document_create',
  'spreadsheet_create',
  'presentation_create',
  'diagram_create',
  'diagram_export',
  'animation_export',
  'code_remove',
  'save_project_context',
  'save_persona_memory',
  'delete_persona_memory',
  'migrate_skills',
  'qa_codify',
  'akatsuki_init',
  'vault_run',
  'sannin',
  'aislop_fix',
  'aislop_baseline'
]);

function prepareToolCall(name: string, rawArgs: unknown): { args: AnyRec; error: string | null } {
  const args = normalizeToolArguments(name, (rawArgs || {}) as AnyRec) as AnyRec;
  const hasAgentHint = Boolean(
    args && typeof args === 'object' && !Array.isArray(args) && ('agent' in args || 'agent_name' in args)
  );
  const needsGuard = GUARDED_TOOL_SET.has(name) || hasAgentHint;
  const schema = getToolEntry(name)?.inputSchema as JsonSchemaNode | undefined;

  if (!needsGuard) {
    try {
      validateToolArguments(name, args, schema);
    } catch (err) {
      return { args, error: (err as Error).message || String(err) };
    }
    return { args, error: null };
  }

  const { checkGeninToolAccess, applyGeninCodeIndexBounds } = getGeninGuard();
  const geninCheck = checkGeninToolAccess(name, args);
  if (!geninCheck.allowed) {
    return { args, error: geninCheck.error };
  }
  const validationArgs = (args && typeof args === 'object' && !Array.isArray(args)) ? { ...args } : args;
  sanitizeValidationArgsForSchema(name, schema, validationArgs);
  try {
    validateToolArguments(name, validationArgs, schema);
  } catch (err) {
    return { args, error: (err as Error).message || String(err) };
  }
  const boundedArgs = applyGeninCodeIndexBounds(name, args, geninCheck.agent) as AnyRec;
  return { args: boundedArgs, error: null };
}

export function dispatchTool(name: string, rawArgs: unknown): { text: string; isError?: boolean } {
  const prepared = prepareToolCall(name, rawArgs);
  const args = prepared.args as AnyRec;
  if (prepared.error) {
    return { text: JSON.stringify({ error: prepared.error }), isError: true };
  }
  const handler = TOOL_HANDLERS[name];
  if (!handler) {
    return { text: JSON.stringify({ error: `Unknown tool: ${name}` }), isError: true };
  }
  try {
    const result = handler(args);
    return formatToolResult(result as ToolResult);
  } catch (err) {
    return { text: JSON.stringify({ error: (err as Error).message || String(err) }), isError: true };
  }
}

export async function dispatchToolAsync(name: string, rawArgs: unknown): Promise<{ text: string; isError?: boolean }> {
  const prepared = prepareToolCall(name, rawArgs);
  const args = prepared.args as AnyRec;
  if (prepared.error) {
    return { text: JSON.stringify({ error: prepared.error }), isError: true };
  }
  const handler = ASYNC_TOOL_HANDLERS[name] || TOOL_HANDLERS[name];
  if (!handler) {
    return { text: JSON.stringify({ error: `Unknown tool: ${name}` }), isError: true };
  }
  try {
    const result = await handler(args);
    return formatToolResult(result as ToolResult);
  } catch (err) {
    return { text: JSON.stringify({ error: (err as Error).message || String(err) }), isError: true };
  }
}

export function listToolSchemas(): unknown[] {
  return (MCP_MANIFEST.tools as { name: string }[]);
}

export function validateInstall(): string[] {
  const errors: string[] = [];
  const ext = path.extname(__filename) === '.ts' ? '.ts' : '.js';
  const mcpEntry = `file_tools_mcp${ext}`;
  if (!fs.existsSync(path.join(__dirname, mcpEntry))) {
    errors.push(`${mcpEntry} missing`);
  }
  const pkgRoot = loadWorkspacePackage<{ resolvePackageRoot: (d: string) => string }>(
    '@konoha/kernel/host_module_loader',
    'kernel'
  ).resolvePackageRoot(__dirname);
  const manifestCandidates = [
    path.join(__dirname, 'mcp_tool_manifest.json'),
    path.join(pkgRoot, 'src', 'mcp_tool_manifest.json'),
    path.join(__dirname, '..', 'src', 'mcp_tool_manifest.json')
  ];
  if (!manifestCandidates.some((p) => fs.existsSync(p))) {
    errors.push('mcp_tool_manifest.json missing');
  }
  for (const runtimeBase of ['server', 'migrate', 'tools_savings_logger', 'db']) {
    const runtimeFile = `${runtimeBase}${ext}`;
    if (!fs.existsSync(path.join(__dirname, runtimeFile))) errors.push(`${runtimeFile} missing`);
  }
  const kernelCandidates = [
    path.join(__dirname, 'packages', 'kernel', 'dist', 'index.js'),
    path.join(pkgRoot, 'packages', 'kernel', 'dist', 'index.js'),
    path.join(__dirname, '..', 'packages', 'kernel', 'dist', 'index.js')
  ];
  if (!kernelCandidates.some((p) => fs.existsSync(p))) {
    errors.push('@konoha/kernel dist/index.js missing');
  }
  return errors;
}

export const BOUNDED_FILE_TOOL_NAMES = Object.freeze(
  Object.keys(TOOL_HANDLERS).slice(0, 6)
);

module.exports = {
  BOUNDED_FILE_TOOL_NAMES,
  resolveInputPath,
  setWorkspaceRoot,
  getWorkspaceRoot,
  assertWithinAllowed,
  isIdeInstallationDirectory,
  uriToPath,
  dispatchTool,
  dispatchToolAsync,
  prepareToolCall,
  listToolSchemas,
  validateInstall,
  TOOL_HANDLERS,
  normalizeToolArguments,
  validateToolArguments,
  sanitizeValidationArgsForSchema,
  MCP_MANIFEST
};
