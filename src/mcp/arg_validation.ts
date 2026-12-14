/**
 * Argument normalization/validation split out of file_tools_router.js to keep that file under the 700-line lint cap.
 * The manifest loader is shared with the router; requiring the router back would be circular.
 */
import { getToolEntry, loadManifest } from './manifest';
import { loadWorkspacePackage } from '../workspace_pkg';

const { swallow } = loadWorkspacePackage<{ swallow: <T>(err: T, site: string) => T }>(
  '@konoha/kernel/swallowed_error',
  'kernel'
);

loadManifest();

export interface JsonSchemaNode {
  type?: string;
  items?: JsonSchemaNode;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  enum?: readonly unknown[];
  properties?: Record<string, JsonSchemaNode>;
  required?: readonly string[];
  additionalProperties?: boolean;
  anyOf?: readonly { required?: readonly string[] }[];
}

function _validateObjectValue(value: unknown, schema: JsonSchemaNode, key: string): void {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${key} must be an object`);
  const obj = value as Record<string, unknown>;
  for (const reqKey of schema.required || []) {
    if (!(reqKey in obj) || obj[reqKey] === undefined) throw new Error(`${key}.${reqKey} is required`);
  }
  if (schema.additionalProperties === false) {
    for (const propKey of Object.keys(obj)) {
      if (!schema.properties || !Object.prototype.hasOwnProperty.call(schema.properties, propKey)) {
        throw new Error(`Unknown argument: ${key}.${propKey}`);
      }
    }
  }
  for (const [propKey, propValue] of Object.entries(obj)) {
    const propSchema = schema.properties && schema.properties[propKey];
    if (propSchema) validateSchemaValue(propValue, propSchema, `${key}.${propKey}`);
  }
}

export function validateSchemaValue(value: unknown, schema: JsonSchemaNode, key: string): void {
  if (schema.enum && !schema.enum.includes(value)) {
    throw new Error(`${key} must be one of: ${schema.enum.join(', ')}`);
  }
  if (schema.type === 'object') {
    _validateObjectValue(value, schema, key);
    return;
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) throw new Error(`${key} must be an array`);
    if (schema.items) (value as unknown[]).forEach((item, index) => validateSchemaValue(item, schema.items as JsonSchemaNode, `${key}[${index}]`));
    return;
  }
  if (schema.type === 'number' || schema.type === 'integer') {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${key} must be a finite number`);
    // Integer-ness is derived from type === 'integer' ONLY. The legacy `integer: true`
    // annotation is not a JSON Schema keyword and is rejected by Gemini's tool-schema
    // validator, so it must never be required or honoured here.
    if (schema.type === 'integer' && !Number.isInteger(value)) throw new Error(`${key} must be an integer`);
    if (schema.minimum !== undefined && value < schema.minimum) throw new Error(`${key} must be at least ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) throw new Error(`${key} must be at most ${schema.maximum}`);
    return;
  }
  if (schema.type === 'string') {
    if (typeof value !== 'string') throw new Error(`${key} must be a string`);
    if (schema.minLength !== undefined && value.length < schema.minLength) throw new Error(`${key} must not be empty`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) throw new Error(`${key} is too long`);
    return;
  }
  if (schema.type === 'boolean' && typeof value !== 'boolean') throw new Error(`${key} must be a boolean`);
}

const TOOL_SPECIFIC_PARAM_MAP: Record<string, Record<string, string>> = {
  read_file_head: { lines: 'max_lines', limit: 'max_lines', count: 'max_lines', FilePath: 'file_path', filepath: 'file_path', Path: 'path' },
  read_file_range: { FilePath: 'file_path', filepath: 'file_path', Path: 'path', StartLine: 'start_line', EndLine: 'end_line' },
  file_info: { FilePath: 'file_path', filepath: 'file_path', Path: 'path' },
  token_efficient_grep: { DirectoryPath: 'dir', dir_path: 'dir', directory: 'dir', Pattern: 'pattern', Glob: 'glob', file_glob: 'glob', CaseInsensitive: 'ignore_case' },
  get_file_structure: { file_path: 'path', FilePath: 'path', filepath: 'path', Path: 'path', DirectoryPath: 'dir', dir_path: 'dir', directory: 'dir' },
  find_files_clean: { DirectoryPath: 'dir', dir_path: 'dir', directory: 'dir', Pattern: 'pattern', root_dir: 'dir', rootDir: 'dir', max_results: 'limit', maxResults: 'limit' },
  find_skill: { query: 'keyword', Query: 'keyword', keywords: 'keyword', Keywords: 'keyword' },
  code_related: { file_path: 'file', filepath: 'file', FilePath: 'file', rel_path: 'file', relPath: 'file', dir: 'root', directory: 'root', repo: 'root', name: 'symbol' },
  report_from_agent: { agent: 'agent_name', agentName: 'agent_name', result: 'summary' },
};

const GLOBAL_PARAM_MAP: Record<string, string> = {
  filepath: 'file_path',
  FilePath: 'file_path',
  Path: 'path',
  StartLine: 'start_line',
  EndLine: 'end_line',
  Pattern: 'pattern',
  CaseInsensitive: 'ignore_case',
  Keyword: 'keyword',
  TasteDials: 'taste_dials',
  ProjectPath: 'project_path',
  TaskDir: 'task_dir',
  AgentName: 'agent_name',
};

export function normalizeToolArguments(name: string, rawArgs: unknown): unknown {
  if (typeof rawArgs === 'string') {
    const trimmed = rawArgs.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        rawArgs = JSON.parse(trimmed);
      } catch (err) { swallow(err, 'arg_validation:parse_raw_args'); }
    }
    if (typeof rawArgs === 'string') {
      const AGENT_DELEGATION_TOOLS = ['genin', 'kage', 'jonin', 'anbu', 'chunin', 'tokubetsu_jonin', 'sannin', 'akatsuki', 'yamanaka'];
      if (AGENT_DELEGATION_TOOLS.includes(name)) {
        rawArgs = { task: trimmed };
      }
    }
  }
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) return rawArgs;
  const normalized = { ...(rawArgs as Record<string, unknown>) };
  const toolParamMap = TOOL_SPECIFIC_PARAM_MAP[name] || {};
  for (const [rawKey, targetKey] of Object.entries(toolParamMap)) {
    if (rawKey in normalized && !(targetKey in normalized)) {
      normalized[targetKey] = normalized[rawKey];
      delete normalized[rawKey];
    }
  }
  for (const [rawKey, targetKey] of Object.entries(GLOBAL_PARAM_MAP)) {
    if (rawKey in normalized && !(targetKey in normalized)) {
      normalized[targetKey] = normalized[rawKey];
      delete normalized[rawKey];
    }
  }
  return normalized;
}

export function validateToolArguments(name: string, args: unknown, preloadedSchema?: JsonSchemaNode): void {
  const schema = preloadedSchema ?? (getToolEntry(name)?.inputSchema as JsonSchemaNode | undefined);
  if (!schema) throw new Error(`Unknown tool: ${name}`);
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    const expectedProps = Object.keys(schema.properties || {}).join(', ');
    throw new Error(`Tool "${name}" expects a JSON args object with schema { ${expectedProps} }, received ${typeof args}`);
  }
  for (const required of schema.required || []) {
    if (!(required in args) || (args as Record<string, unknown>)[required] === undefined) {
      throw new Error(`${required} is required`);
    }
  }
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(args)) {
      if (!schema.properties || !Object.prototype.hasOwnProperty.call(schema.properties, key)) throw new Error(`Unknown argument: ${key}`);
    }
  }
  for (const [key, value] of Object.entries(args)) {
    const property = schema.properties && schema.properties[key];
    if (property) {
      validateSchemaValue(value, property, key);
    }
  }
  if (schema.anyOf && !schema.anyOf.some((option) => (option.required || []).every((key) => key in args && (args as Record<string, unknown>)[key] !== undefined))) {
    const options = schema.anyOf
      .map((opt) => (opt.required || []).join(' + '))
      .filter(Boolean);
    const detail = options.length > 0 ? ` (${options.join(' | ')})` : '';
    throw new Error(`one of the supported argument combinations is required${detail}`);
  }
}
