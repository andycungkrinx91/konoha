'use strict';

/**
 * src/workflow/akatsuki/tool_registry.ts
 *
 * Strict profile registry and command validation for Akatsuki Red-Team sandbox tools.
 * Governs which tools are permitted to execute inside 'akatsuki-lab' container sandbox.
 */

import fs = require('fs');
import configAccess = require('../../config_access');
import path = require('path');
import os = require('os');
import toolProfiles = require('./tool_profiles');
import akatsukiConfig = require('./config');
import { swallow } from '../../swallowed_error';

export interface RegistryToolProfile {
  id: string;
  display_name: string;
  version: string;
  category: string;
  binary_candidates: string[];
  container_images: string[];
  safety_class: string;
  allowed_operations: string[];
  blocked_operations: string[];
  required_scope: string;
  timeout_ms: number;
  evidence_outputs: string[];
  cleanup_steps: string[];
  is_custom?: boolean;
  is_kali_catalog?: boolean;
  kali_url?: string;
  phase_command?: string[];
  description?: string;
}

export interface ToolSummaryItem {
  id: string;
  display_name: string;
  category: string;
  safety_class: string;
  allowed_operations: string[];
  timeout_ms: number;
  is_custom?: boolean;
}

export interface ToolExecutionPhase {
  phase: string;
  title: string;
  safety_class: string;
  tools: string[];
  status: string;
  exit_status?: number;
  commands?: unknown[];
  evidence_reference?: string;
  recon_directive?: unknown;
  recon_sources?: unknown;
  chunin_dispatch?: unknown;
  cleanup_result?: unknown;
}

const VALID_CATEGORIES = new Set<string>([
  'network_discovery',
  'packet_analysis',
  'vulnerability_audit',
  'web_api_assessment',
  'controlled_verification',
  'container_security',
  'protocol_probe',
  'custom'
]);

const VALID_SAFETY_CLASSES = new Set<string>([
  'read_only',
  'active_recon',
  'vulnerability_audit',
  'controlled_verification'
]);

const FORBIDDEN_CAPABILITIES: RegExp[] = [
  /host[-_]network/i,
  /host[-_]filesystem/i,
  /persistence/i,
  /lateral[-_]movement/i,
  /credential[-_]dumping/i,
  /ransomware/i,
  /rootkit/i,
  /destructive[-_]dos/i,
  /privilege[-_]escalation[-_]auto/i,
  /credential[-_]theft/i,
  /malware[-_]deployment/i,
  /docker\.sock/i,
  /c2[-_]external/i,
  /external[-_]sweep/i
];

let _cachedCustomTools: Record<string, RegistryToolProfile> | null = null;
let _cachedCustomToolsMtime = 0;

function getCustomToolsPath(): string {
  const custom = String(process.env.KONOHA_CUSTOM_TOOLS_PATH || configAccess.getConfigValue('custom_tools_path') || '');
  return custom
    ? path.normalize(custom)
    : path.join(os.homedir(), '.konoha', 'akatsuki_custom_tools.json');
}

function loadPersistedCustomTools(): Record<string, RegistryToolProfile> {
  const customFile = getCustomToolsPath();
  try {
    if (!fs.existsSync(customFile)) return {};
    const stat = fs.statSync(customFile);
    if (_cachedCustomTools && stat.mtimeMs === _cachedCustomToolsMtime) {
      return _cachedCustomTools;
    }
    const raw = fs.readFileSync(customFile, 'utf8');
    const parsed = JSON.parse(raw) as unknown;
    _cachedCustomTools = (parsed && typeof parsed === 'object') ? (parsed as Record<string, RegistryToolProfile>) : {};
    _cachedCustomToolsMtime = stat.mtimeMs;
    return _cachedCustomTools;
  } catch (err) {
    swallow(err, 'akatsuki_tool_registry:load_custom_tools');
    return _cachedCustomTools || {};
  }
}

function _checkDangerousBinaries(binaryCandidates: string[]): string | null {
  const dangerousBinaries = ['rm', 'dd', 'mkfs', 'nc', 'netcat', 'socat', 'bash', 'sh', 'zsh', 'ssh', 'scp', 'sudo'];
  for (const bin of binaryCandidates) {
    const baseBin = bin.split(/[/\\]/).pop()?.toLowerCase() || '';
    if (dangerousBinaries.includes(baseBin)) {
      return `Binary candidate "${bin}" is a restricted system utility and cannot be registered as a red-team tool profile.`;
    }
  }
  return null;
}

function _checkForbiddenCapabilities(combinedText: string): string | null {
  for (const pattern of FORBIDDEN_CAPABILITIES) {
    if (pattern.test(combinedText)) {
      return `Tool profile violates safety policy: matches restricted pattern ${pattern}.`;
    }
  }
  return null;
}

function validateCustomToolProfile(
  profile: Record<string, unknown> | null | undefined,
  options: { mode?: string; redteam_enabled?: boolean } = {}
): { valid: boolean; reason?: string; sanitized?: RegistryToolProfile } {
  if (!profile || typeof profile !== 'object') {
    return { valid: false, reason: 'Tool profile must be a non-null object.' };
  }
  const isRed = options.mode === 'red' || options.redteam_enabled === true;

  if (!profile.id || typeof profile.id !== 'string') {
    return { valid: false, reason: 'Tool profile requires a string "id".' };
  }
  const cleanId = profile.id.trim().toLowerCase();
  if (!/^[a-z0-9_-]{2,32}$/.test(cleanId)) {
    return { valid: false, reason: `Tool profile id "${profile.id}" contains invalid characters. Must match ^[a-z0-9_-]{2,32}$.` };
  }

  const displayName = (profile.display_name && typeof profile.display_name === 'string') ? profile.display_name.trim() : cleanId;
  const category = (typeof profile.category === 'string' && profile.category ? profile.category : 'custom').toLowerCase();
  if (!VALID_CATEGORIES.has(category)) {
    return { valid: false, reason: `Invalid category "${String(profile.category)}". Must be one of: ${[...VALID_CATEGORIES].join(', ')}` };
  }

  const safetyClass = (typeof profile.safety_class === 'string' && profile.safety_class ? profile.safety_class : 'vulnerability_audit').toLowerCase();
  if (!VALID_SAFETY_CLASSES.has(safetyClass)) {
    return { valid: false, reason: `Invalid safety_class "${String(profile.safety_class)}". Must be one of: ${[...VALID_SAFETY_CLASSES].join(', ')}` };
  }

  const binaryCandidates = Array.isArray(profile.binary_candidates)
    ? profile.binary_candidates.filter((b): b is string => typeof b === 'string' && Boolean(b.trim()))
    : [cleanId];
  if (binaryCandidates.length === 0) binaryCandidates.push(cleanId);

  const dangerousReason = _checkDangerousBinaries(binaryCandidates);
  if (dangerousReason) return { valid: false, reason: dangerousReason };

  const allowedOperations = Array.isArray(profile.allowed_operations)
    ? profile.allowed_operations.filter((op): op is string => typeof op === 'string' && Boolean(op.trim()))
    : ['custom_probe'];
  const blockedOperations = Array.isArray(profile.blocked_operations)
    ? profile.blocked_operations.filter((op): op is string => typeof op === 'string' && Boolean(op.trim()))
    : [];

  if (!isRed) {
    const combinedText = [
      cleanId, displayName, category, safetyClass,
      ...binaryCandidates, ...allowedOperations,
      JSON.stringify(profile.blocked_operations || []), typeof profile.description === 'string' ? profile.description : ''
    ].join(' ');
    const forbiddenReason = _checkForbiddenCapabilities(combinedText);
    if (forbiddenReason) return { valid: false, reason: forbiddenReason };
  }

  const requiredScope = (typeof profile.required_scope === 'string' && profile.required_scope ? profile.required_scope : 'local_or_dev').toLowerCase();
  if (requiredScope !== 'local_or_dev') {
    return { valid: false, reason: 'All red-team tools must enforce "local_or_dev" required_scope.' };
  }

  const rawTimeout = Number(profile.timeout_ms);
  const timeoutMs = (!Number.isNaN(rawTimeout) && rawTimeout >= 1000 && rawTimeout <= 120000)
    ? rawTimeout
    : (isRed ? 60000 : 30000);
  const cleanupSteps = Array.isArray(profile.cleanup_steps)
    ? profile.cleanup_steps.filter((s): s is string => typeof s === 'string' && Boolean(s.trim()))
    : [`pkill -f "${cleanId}" || true`];

  const sanitized: RegistryToolProfile = {
    id: cleanId,
    display_name: displayName,
    version: typeof profile.version === 'string' ? profile.version : 'custom',
    category,
    binary_candidates: binaryCandidates,
    container_images: Array.isArray(profile.container_images) ? (profile.container_images as string[]) : [],
    safety_class: safetyClass,
    allowed_operations: allowedOperations,
    blocked_operations: blockedOperations,
    required_scope: requiredScope,
    timeout_ms: timeoutMs,
    evidence_outputs: Array.isArray(profile.evidence_outputs) ? (profile.evidence_outputs as string[]) : [`/tmp/akatsuki_${cleanId}.out`],
    cleanup_steps: cleanupSteps,
    is_custom: true
  };
  return { valid: true, sanitized };
}

function _lookupKaliCatalogProfile(normalizedId: string): RegistryToolProfile | null {
  try {
    const initMod = require('./init') as { listKaliTools: (f: { query: string; limit: number }) => Array<{ id?: string; slug?: string; name?: string; package?: string; url?: string }> };
    const kaliMatches = initMod.listKaliTools({ query: normalizedId, limit: 5 });
    const kaliMatch = (kaliMatches || []).find(
      (t) => t.slug === normalizedId || t.id === normalizedId || t.name === normalizedId
    );
    if (!kaliMatch) return null;
    const slug = kaliMatch.slug || kaliMatch.id || normalizedId;
    return {
      id: slug,
      display_name: `Kali Linux Tool: ${kaliMatch.name || slug}`,
      version: 'kali-rolling',
      category: 'vulnerability_audit',
      binary_candidates: [kaliMatch.package || slug, `/usr/bin/${slug}`],
      container_images: ['kalilinux/kali-rolling'],
      safety_class: 'active_recon',
      allowed_operations: ['scan', 'audit', 'enumerate', 'recon', 'passive_probe', 'active_probe'],
      blocked_operations: ['rm -rf', 'format', 'dd if=', 'wipe', 'ransomware', 'dos_attack', 'packet_flood', 'exfiltration'],
      required_scope: 'local_or_dev',
      timeout_ms: 60000,
      evidence_outputs: [`/tmp/akatsuki_${slug}.out`],
      cleanup_steps: [`rm -f /tmp/akatsuki_${slug}.*`, `pkill -f "${slug}" || true`],
      is_kali_catalog: true,
      kali_url: kaliMatch.url
    };
  } catch (err) {
    swallow(err, 'akatsuki_tool_registry:lookup_kali_catalog');
    return null;
  }
}

function getToolProfile(
  toolId: unknown,
  customProfiles: Record<string, RegistryToolProfile> = {},
  options: akatsukiConfig.AkatsukiConfigOptions & { mode?: string } = {}
): RegistryToolProfile | null {
  if (!toolId || typeof toolId !== 'string') return null;
  const normalizedId = toolId.trim().toLowerCase();
  const isRed = options.mode === 'red' || akatsukiConfig.isRedTeamEnabled(options);

  let profile: RegistryToolProfile | null = toolProfiles.CURATED_TOOL_REGISTRY[normalizedId]
    ? { ...toolProfiles.CURATED_TOOL_REGISTRY[normalizedId] }
    : (customProfiles[normalizedId] ? { ...customProfiles[normalizedId] } : null);

  if (!profile) {
    const persisted = loadPersistedCustomTools();
    if (persisted[normalizedId]) profile = { ...persisted[normalizedId] };
  }
  if (!profile) profile = _lookupKaliCatalogProfile(normalizedId);

  if (profile && isRed) {
    profile.timeout_ms = Math.min(profile.timeout_ms || 60000, 120000);
  }
  return profile;
}

function _appendPersistedCustomTools(tools: ToolSummaryItem[]): void {
  const persisted = loadPersistedCustomTools();
  for (const t of Object.values(persisted)) {
    if (t && t.id && !toolProfiles.CURATED_TOOL_REGISTRY[t.id]) {
      tools.push({
        id: t.id,
        display_name: t.display_name || t.id,
        category: t.category || 'custom',
        safety_class: t.safety_class || 'vulnerability_audit',
        allowed_operations: t.allowed_operations || [],
        timeout_ms: t.timeout_ms || 30000,
        is_custom: true
      });
    }
  }
}

function listSupportedTools(options: { includeCustom?: boolean } = {}): ToolSummaryItem[] {
  const tools: ToolSummaryItem[] = Object.values(toolProfiles.CURATED_TOOL_REGISTRY).map(t => ({
    id: t.id,
    display_name: t.display_name,
    category: t.category,
    safety_class: t.safety_class,
    allowed_operations: t.allowed_operations,
    timeout_ms: t.timeout_ms
  }));
  if (options && options.includeCustom) _appendPersistedCustomTools(tools);
  return tools;
}

function _validateAndMapCustomTools(
  customTools: unknown,
  options: { mode?: string; redteam_enabled?: boolean },
  customProfileMap: Record<string, RegistryToolProfile>,
  toolsBlocked: Array<{ tool: string; reason: string }>
): void {
  if (!Array.isArray(customTools)) return;
  for (const custom of customTools) {
    const customObj = custom as Record<string, unknown> | null | undefined;
    const val = validateCustomToolProfile(customObj, options);
    if (val.valid && val.sanitized) {
      customProfileMap[val.sanitized.id] = val.sanitized;
    } else {
      toolsBlocked.push({
        tool: (customObj && typeof customObj.id === 'string' && customObj.id) ? customObj.id : 'unknown',
        reason: `Invalid custom tool profile: ${val.reason || 'invalid'}`
      });
    }
  }
}

function _resolveRequestedTools(
  requestedTools: unknown[],
  customProfileMap: Record<string, RegistryToolProfile>,
  exploitPermitted: boolean,
  options: akatsukiConfig.AkatsukiConfigOptions & { mode?: string },
  toolsBlocked: Array<{ tool: string; reason: string }>
): RegistryToolProfile[] {
  const toolsAvailable: RegistryToolProfile[] = [];
  for (const rawTool of requestedTools) {
    const toolId = String(rawTool).trim().toLowerCase();
    const profile = getToolProfile(toolId, customProfileMap, options);
    if (!profile) {
      toolsBlocked.push({ tool: toolId, reason: `Tool "${toolId}" is not recognized or profiled. Supply an explicit custom tool profile.` });
      continue;
    }
    if (profile.safety_class === 'controlled_verification' && !exploitPermitted) {
      toolsBlocked.push({ tool: toolId, reason: `Tool "${profile.display_name}" requires explicit flag "allow_controlled_exploit_verification: true".` });
      continue;
    }
    toolsAvailable.push(profile);
  }
  return toolsAvailable;
}

function planToolExecution(
  params: {
    mode?: string;
    tools?: string[];
    custom_tools?: unknown[];
    allow_controlled_exploit_verification?: boolean;
    target?: string;
  } = {},
  options: akatsukiConfig.AkatsukiConfigOptions & { mode?: string; redteam_enabled?: boolean } = {}
): { phases: ToolExecutionPhase[]; tools_available: RegistryToolProfile[]; tools_blocked: Array<{ tool: string; reason: string }>; stop_conditions: string[] } {
  const isRed = params.mode === 'red' || akatsukiConfig.isRedTeamEnabled(options);
  const requestedTools = Array.isArray(params.tools) && params.tools.length > 0
    ? params.tools
    : ['nmap', 'whatweb', 'httpx', 'nuclei', 'nikto', 'ffuf', 'sqlmap', 'testssl'];

  const customProfileMap: Record<string, RegistryToolProfile> = {};
  const toolsBlocked: Array<{ tool: string; reason: string }> = [];
  _validateAndMapCustomTools(params.custom_tools, options, customProfileMap, toolsBlocked);

  const exploitPermitted = params.allow_controlled_exploit_verification === true ||
    (params.allow_controlled_exploit_verification === undefined && isRed);
  const toolsAvailable = _resolveRequestedTools(requestedTools, customProfileMap, exploitPermitted, options, toolsBlocked);
  const stopConditions: string[] = [];

  const phases: ToolExecutionPhase[] = [
    { phase: 'rules_of_engagement', title: 'Rules of Engagement & Target Scope Verification', safety_class: 'read_only', tools: [], status: 'planned' },
    { phase: 'sandbox_containment', title: 'Sandbox Containment & Network Isolation Verification', safety_class: 'read_only', tools: [], status: 'planned' },
    { phase: 'reconnaissance', title: 'Chunin Passive Reconnaissance & Threat Intelligence', safety_class: 'read_only', tools: [], status: 'planned' }
  ];

  const discoveryTools = toolsAvailable.filter(t => t.category === 'network_discovery' || t.category === 'protocol_probe');
  if (discoveryTools.length > 0) {
    phases.push({ phase: 'asset_discovery', title: 'Service & Surface Enumeration', safety_class: 'active_recon', tools: discoveryTools.map(t => t.id), status: 'planned' });
  }
  const enumTools = toolsAvailable.filter(t => t.category === 'web_api_assessment' && t.safety_class === 'active_recon');
  if (enumTools.length > 0) {
    phases.push({ phase: 'service_enumeration', title: 'Web Application & API Service Enumeration', safety_class: 'active_recon', tools: enumTools.map(t => t.id), status: 'planned' });
  }
  const packetTools = toolsAvailable.filter(t => t.category === 'packet_analysis');
  if (packetTools.length > 0) {
    phases.push({ phase: 'packet_analysis', title: 'Passive Capture & Protocol Dissection', safety_class: 'read_only', tools: packetTools.map(t => t.id), status: 'planned' });
  }
  const auditTools = toolsAvailable.filter(t =>
    (t.category === 'vulnerability_audit' || t.category === 'container_security' ||
     (t.category === 'web_api_assessment' && t.safety_class !== 'active_recon')) &&
    t.safety_class !== 'controlled_verification'
  );
  if (auditTools.length > 0) {
    phases.push({ phase: 'vulnerability_audit', title: 'OWASP & Misconfiguration Assessment', safety_class: 'vulnerability_audit', tools: auditTools.map(t => t.id), status: 'planned' });
  }
  const verificationTools = toolsAvailable.filter(t => t.safety_class === 'controlled_verification');
  if (verificationTools.length > 0 && exploitPermitted) {
    phases.push({ phase: 'controlled_verification', title: 'Controlled Non-Destructive Exploitability Proof', safety_class: 'controlled_verification', tools: verificationTools.map(t => t.id), status: 'planned' });
  }
  phases.push({ phase: 'containment_teardown', title: 'Post-Assessment Teardown & Residual Artifact Removal', safety_class: 'read_only', tools: toolsAvailable.map(t => t.id), status: 'planned' });

  return { phases, tools_available: toolsAvailable, tools_blocked: toolsBlocked, stop_conditions: stopConditions };
}

function buildPhaseCommand(tool: Partial<RegistryToolProfile> | null | undefined, target: unknown = 'localhost:8080'): string[] {
  if (!tool) return ['echo', 'probe'];
  const bin = (tool.binary_candidates && tool.binary_candidates[0]) || tool.id || 'echo';
  const cleanTarget = String(target).trim();
  const hostPort = cleanTarget.replace(/^https?:\/\//i, '').split('/')[0];
  const urlTarget = cleanTarget.startsWith('http://') || cleanTarget.startsWith('https://') ? cleanTarget : `http://${cleanTarget}`;

  switch (tool.id) {
    case 'nmap': return [bin, '-sT', '-sV', '-p', '80,443,8080,3000,8000', '--open', '-T4', hostPort, '-oA', '/tmp/akatsuki_nmap'];
    case 'whatweb': return [bin, '-a', '1', '--log-json=/tmp/akatsuki_whatweb.json', urlTarget];
    case 'httpx': return [bin, '-u', urlTarget, '-tech-detect', '-status-code', '-json'];
    case 'katana': return [bin, '-u', urlTarget, '-d', '2', '-jc', '-o', '/tmp/akatsuki_katana.json'];
    case 'ffuf': return [bin, '-u', `${urlTarget}/FUZZ`, '-w', '/usr/share/seclists/Discovery/Web-Content/common.txt', '-mc', '200,204,301,302,307,401,403', '-t', '10'];
    case 'feroxbuster': return [bin, '-u', urlTarget, '-w', '/usr/share/seclists/Discovery/Web-Content/common.txt', '-t', '5', '--quiet'];
    case 'nuclei': return [bin, '-target', urlTarget, '-severity', 'low,medium,high', '-c', '10', '-silent', '-o', '/tmp/akatsuki_nuclei_results.json'];
    case 'nikto': return [bin, '-h', urlTarget, '-Format', 'json', '-o', '/tmp/akatsuki_nikto.json'];
    case 'sqlmap': return [bin, '-u', urlTarget, '--batch', '--level=1', '--risk=1'];
    case 'wpscan': return [bin, '--url', urlTarget, '--enumerate', 'vp,vt,u', '--no-update'];
    case 'droopescan': return [bin, 'scan', 'drupal', '-u', urlTarget];
    case 'searchsploit': return [bin, '--nmap', '/tmp/akatsuki_nmap.xml'];
    case 'tshark': return [bin, '-c', '5', '-i', 'any'];
    case 'zap': return [bin, '-cmd', '-quickurl', urlTarget];
    case 'testssl': return [bin, '--fast', hostPort];
    case 'trivy': return [bin, 'fs', '--severity', 'HIGH,CRITICAL', '/tmp'];
    case 'curl_probe': return [bin, '-sI', '--connect-timeout', '5', urlTarget];
    case 'metasploit': return [bin, '-q', '-x', 'version; exit'];
    default: {
      if (tool.phase_command && Array.isArray(tool.phase_command)) {
        return tool.phase_command.map(arg => arg.replace('{{TARGET}}', cleanTarget).replace('{{HOST_PORT}}', hostPort).replace('{{URL}}', urlTarget));
      }
      return [bin, '--version'];
    }
  }
}

const CURATED_TOOL_REGISTRY = toolProfiles.CURATED_TOOL_REGISTRY;

export {
  CURATED_TOOL_REGISTRY,
  VALID_CATEGORIES,
  VALID_SAFETY_CLASSES,
  FORBIDDEN_CAPABILITIES,
  validateCustomToolProfile,
  getToolProfile,
  listSupportedTools,
  planToolExecution,
  buildPhaseCommand
};
