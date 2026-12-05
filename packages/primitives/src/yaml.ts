/**
 * packages/primitives/src/yaml.ts — pure, zero-dependency YAML subset reader/writer.
 *
 * Layer: primitives (ADR-0001) — depends on nothing.
 */

export type YamlScalar = string | number | boolean | null;
export type YamlValue = YamlScalar | YamlObject | YamlValue[];
export interface YamlObject {
  [key: string]: YamlValue;
}

interface StackEntry {
  indent: number;
  value: YamlObject | YamlValue[];
}

interface MultiLineState {
  inMultiLine: boolean;
  multiLineIndent: number;
  multiLineValue: string[];
  multiLineNode: YamlObject | null;
  multiLineKey: string | null;
}

interface ParseContext {
  lines: string[];
  i: number;
  indent: number;
  current: YamlObject;
  key: string;
}

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isSafeYamlKey(key: string): boolean {
  return !FORBIDDEN_OBJECT_KEYS.has(key);
}

function assignYamlProperty(target: YamlObject, key: string, value: YamlValue): void {
  if (!isSafeYamlKey(key)) return;
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true
  });
}

function coerceScalar(raw: string): YamlScalar {
  if (raw.startsWith('"') && raw.endsWith('"')) {
    try {
      return JSON.parse(raw) as YamlScalar;
    } catch (err: unknown) {
      // Malformed quotes fall through as literal text, matching Konoha's YAML parser contract.
      if (err instanceof SyntaxError) return raw;
      throw err;
    }
  }
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (raw === 'null') return null;
  if (raw !== '' && !Number.isNaN(Number(raw))) return Number(raw);
  return raw;
}

function handleMultiLineState(line: string, state: MultiLineState): boolean {
  const matchIndent = line.match(/^(\s*)/);
  const indent = matchIndent ? matchIndent[1].length : 0;
  if (line.trim() === '' || indent >= state.multiLineIndent) {
    state.multiLineValue.push(line.slice(state.multiLineIndent));
    return true;
  }
  if (state.multiLineNode && state.multiLineKey) {
    assignYamlProperty(state.multiLineNode, state.multiLineKey, state.multiLineValue.join('\n').replace(/\r/g, ''));
  }
  state.inMultiLine = false;
  return false;
}

function handleYamlArrayItem(
  trimmed: string,
  current: YamlObject | YamlValue[],
  stack: StackEntry[],
  indent: number
): void {
  const rest = trimmed.slice(1).trim();
  const colonIdx = rest.indexOf(':');
  if (colonIdx !== -1) {
    const key = rest.slice(0, colonIdx).trim();
    const val = coerceScalar(rest.slice(colonIdx + 1).trim());
    const obj: YamlObject = {};
    assignYamlProperty(obj, key, val);
    if (Array.isArray(current)) current.push(obj);
    stack.push({ indent, value: obj });
    return;
  }
  const val = coerceScalar(rest);
  if (Array.isArray(current)) current.push(val);
}

function resolveEmptyValBlock(ctx: ParseContext, stack: StackEntry[]): void {
  const { lines, i, indent, current, key } = ctx;
  let nextIdx = i + 1;
  while (nextIdx < lines.length && lines[nextIdx].trim() === '') nextIdx++;
  if (nextIdx < lines.length) {
    const nextMatch = lines[nextIdx].match(/^(\s*)/);
    const nextIndent = nextMatch ? nextMatch[1].length : 0;
    if (nextIndent > indent) {
      const isNextArray = lines[nextIdx].trim().startsWith('-');
      const nextVal: YamlValue[] | YamlObject = isNextArray ? [] : {};
      assignYamlProperty(current, key, nextVal);
      stack.push({ indent, value: nextVal });
      return;
    }
  }
  assignYamlProperty(current, key, '');
}

function initMultiLineBlock(ctx: ParseContext, state: MultiLineState): void {
  const { lines, i, indent, current, key } = ctx;
  state.inMultiLine = true;
  state.multiLineValue = [];
  state.multiLineNode = isSafeYamlKey(key) ? current : null;
  state.multiLineKey = isSafeYamlKey(key) ? key : null;
  let nextIdx = i + 1;
  while (nextIdx < lines.length && lines[nextIdx].trim() === '') nextIdx++;
  if (nextIdx < lines.length) {
    const nextMatch = lines[nextIdx].match(/^(\s*)/);
    state.multiLineIndent = nextMatch ? nextMatch[1].length : 0;
  } else {
    state.multiLineIndent = indent + 2;
  }
}

export function parseYaml(yamlStr: string | null | undefined): YamlValue {
  if (!yamlStr) return null;
  const lines = yamlStr.split(/\r?\n/);
  const root: YamlObject = {};
  let isRootArray = false;
  const rootArray: YamlValue[] = [];
  const stack: StackEntry[] = [];
  let current: YamlObject | YamlValue[] = root;
  const mlState: MultiLineState = {
    inMultiLine: false,
    multiLineIndent: 0,
    multiLineValue: [],
    multiLineNode: null,
    multiLineKey: null
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (mlState.inMultiLine && handleMultiLineState(line, mlState)) {
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const indentMatch = line.match(/^(\s*)/);
    const indent = indentMatch ? indentMatch[0].length : 0;
    while (stack.length > 0 && stack[stack.length - 1].indent >= indent) {
      stack.pop();
    }
    current = stack.length > 0 ? stack[stack.length - 1].value : (isRootArray ? rootArray : root);

    if (trimmed.startsWith('-')) {
      if (stack.length === 0 && Object.keys(root).length === 0 && !isRootArray) {
        isRootArray = true;
        current = rootArray;
      }
      handleYamlArrayItem(trimmed, current, stack, indent);
      continue;
    }

    const colonIdx = line.indexOf(':');
    if (colonIdx === -1 || Array.isArray(current)) continue;

    const key = line.slice(0, colonIdx).trim();
    const val = line.slice(colonIdx + 1).trim();

    if (val === '|') {
      initMultiLineBlock({ lines, i, indent, current, key }, mlState);
      continue;
    }
    if (!isSafeYamlKey(key)) {
      if (val === '') {
        resolveEmptyValBlock({ lines, i, indent, current, key }, stack);
      }
      continue;
    }
    if (val === '[]') {
      assignYamlProperty(current, key, []);
      continue;
    }
    if (val === '{}') {
      assignYamlProperty(current, key, {});
      continue;
    }
    if (val === '') {
      resolveEmptyValBlock({ lines, i, indent, current, key }, stack);
      continue;
    }
    assignYamlProperty(current, key, coerceScalar(val));
  }

  if (mlState.inMultiLine && mlState.multiLineNode && mlState.multiLineKey) {
    assignYamlProperty(mlState.multiLineNode, mlState.multiLineKey, mlState.multiLineValue.join('\n').replace(/\r/g, ''));
  }
  return isRootArray ? rootArray : root;
}

export function stringifyYaml(val: unknown, indent = 0): string {
  const spaces = ' '.repeat(indent);
  if (val === null || val === undefined) {
    return 'null';
  }
  if (typeof val === 'string') {
    if (val.includes('\n')) {
      const lines = val.split('\n').map((line) => '  ' + spaces + line).join('\n');
      return '|\n' + lines;
    }
    if (
      /[#:*?[\]{}|&%@!]/.test(val) ||
      val.startsWith('-') ||
      val.startsWith(' ') ||
      val === 'true' ||
      val === 'false' ||
      val === 'null' ||
      !Number.isNaN(Number(val))
    ) {
      return JSON.stringify(val);
    }
    return val;
  }
  if (typeof val === 'number' || typeof val === 'boolean') {
    return String(val);
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return '[]';
    const prefix = indent === 0 ? '' : '\n';
    return prefix + val.map((item) => `${spaces}- ${stringifyYaml(item, indent + 2).trim()}`).join('\n');
  }
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (keys.length === 0) return '{}';
    const prefix = indent === 0 ? '' : '\n';
    const serializedKeys = keys.map((k) => {
      const v = obj[k];
      const serialized = stringifyYaml(v, indent + 2);
      return serialized.startsWith('\n')
        ? `${spaces}${k}:${serialized}`
        : `${spaces}${k}: ${serialized}`;
    }).join('\n');
    return prefix + serializedKeys;
  }
  return '';
}
