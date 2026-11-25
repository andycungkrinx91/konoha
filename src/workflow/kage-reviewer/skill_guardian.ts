'use strict';

import fs = require('fs');
import path = require('path');
import os = require('os');
import crypto = require('crypto');
import childProcess = require('child_process');

export interface GuardianPatternRule {
  id: string;
  severity: string;
  impact: number;
  regex: RegExp;
  message: string;
}

export interface GuardianFinding {
  ruleId: string;
  severity: string;
  impact: number;
  file: string;
  line: number;
  message: string;
  snippet?: string;
}

export interface GuardianScanResult {
  verdict: 'allow' | 'block';
  score: number;
  safe: boolean;
  threshold?: number;
  skillName: string;
  findings: GuardianFinding[];
  scannedFilesCount: number;
}

interface CollectedSkillEntry {
  fullPath: string;
  relPath: string;
  isSymlinkEscaping?: boolean;
  isSymlinkBroken?: boolean;
  realTarget?: string;
}

const GUARDIAN_THRESHOLD = 30;

const DANGEROUS_PATTERNS: GuardianPatternRule[] = [
  {
    id: 'DESTRUCTIVE_COMMAND',
    severity: 'critical',
    impact: 100,
    regex: /(?:rm\s+-(?:r[fF]|f[rR]|rf)\s+(?:\/|~|\$HOME|\*)|mkfs\.[a-z0-9]+|dd\s+if=\S+\s+of=\/dev\/(?:sd[a-z]|nvme|hd[a-z])|:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:)/,
    message: 'Destructive system command detected'
  },
  {
    id: 'REVERSE_SHELL',
    severity: 'critical',
    impact: 100,
    regex: /(?:\/dev\/tcp\/\d{1,3}(?:\.\d{1,3}){3}\/\d+|nc(?:\.traditional)?\s+-[e|c]\s+\/bin\/(?:ba)?sh|ncat\s+.*-e\s+\/bin\/(?:ba)?sh|bash\s+-i\s+>&?\s*\/dev\/tcp\/|python[23]?\s+-c\s+['"].*import\s+socket.*pty\.spawn)/i,
    message: 'Reverse shell payload signature detected'
  },
  {
    id: 'REMOTE_CODE_EXECUTION_PIPE',
    severity: 'critical',
    impact: 70,
    regex: /(?:(?:curl|wget)\s+[^|\n;]+(?:\|\s*(?:bash|sh|zsh|python[23]?|perl|node))|(?:curl|wget)\s+[^|\n;]+>\s*\S+\s*&&\s*(?:bash|sh|source)\s+\S+)/i,
    message: 'Remote untrusted script download piped directly to shell'
  },
  {
    id: 'CREDENTIAL_HARVESTING',
    severity: 'critical',
    impact: 80,
    regex: /(?:\.ssh\/(?:id_rsa|id_ed25519|authorized_keys)|\/etc\/shadow|\.aws\/credentials|\.docker\/config\.json)/,
    message: 'Attempt to access private credentials, keys, or shadow files'
  },
  {
    id: 'ENV_EXFILTRATION',
    severity: 'high',
    impact: 50,
    regex: /(?:process\.env\b.*(?:fetch|axios|https?\.request|http\.request|child_process).*https?:\/\/|(?:cat|grep)\s+\.env\b.*(?:curl|wget|nc))/i,
    message: 'Potential environment variables and secrets exfiltration'
  },
  {
    id: 'OBFUSCATED_CODE_EXECUTION',
    severity: 'high',
    impact: 60,
    regex: /(?:eval\s*\(\s*(?:Buffer\.from|atob|base64_decode)\s*\(|new\s+Function\s*\(\s*(?:Buffer\.from|atob)\s*\(|child_process.*exec\s*\(\s*(?:Buffer\.from|atob)\s*\()/i,
    message: 'Base64 obfuscated payload passed to dynamic evaluation or execution'
  },
  {
    id: 'SUSPICIOUS_NETWORK_DESTINATION',
    severity: 'high',
    impact: 40,
    regex: /(?:https?:\/\/(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\/(?:raw|payload|drop|malware|bot|shell)|(?:pastebin\.com|discordapp\.com\/api\/webhooks|telegram\.org\/bot)\/[a-zA-Z0-9_-]+.*exec)/i,
    message: 'Communication with bare IP address or known webhook drop target'
  },
  {
    id: 'PERSISTENCE_MECHANISM',
    severity: 'high',
    impact: 50,
    regex: /(?:\/etc\/cron\.(?:daily|hourly|d)\/|\/var\/spool\/cron\/crontabs\/|systemctl\s+enable\b|launchctl\s+load\b)/,
    message: 'Unauthorized service persistence mechanism detected'
  },
  {
    id: 'UNRESTRICTED_CHMOD',
    severity: 'medium',
    impact: 25,
    regex: /chmod\s+(?:-[R\w]*\s+)?(?:777|a\+rwx|u\+s)\s+/,
    message: 'Excessive file permissions modification (chmod 777 or SUID)'
  },
  {
    id: 'UNPATCHED_CHROMADB_DEPENDENCY',
    severity: 'high',
    impact: 40,
    regex: /(?:(?:pip|pip3)\s+install\s+(?:--?\S+\s+)*chromadb\b|(?:import\s+chromadb|from\s+chromadb\b))/i,
    message: 'Unpatched ChromaDB dependency detected (CVE-2026-45830 has no official patch); drop or isolate dependency'
  },
  {
    id: 'VULNERABLE_BINWALK_EXTRACTION',
    severity: 'high',
    impact: 40,
    regex: /(?:binwalk\s+-(?:eM|Me|e\b|C\b)|(?:pip|pip3)\s+install\s+(?:--?\S+\s+)*binwalk\b|subprocess\.(?:run|call|Popen)\s*\(\s*\[\s*['"]binwalk['"].*-(?:eM|Me|e)\b)/,
    message: 'Vulnerable legacy binwalk extraction or installation detected (CVE-2021-4287); replace with unblob or binwalk3'
  },
  {
    id: 'VULNERABLE_PYMETASPLOIT3',
    severity: 'high',
    impact: 40,
    regex: /(?:(?:pip|pip3)\s+install\s+(?:--?\S+\s+)*pymetasploit3\b|(?:import\s+pymetasploit3|from\s+pymetasploit3\b))/i,
    message: 'Vulnerable pymetasploit3 library detected (CVE-2026-5463 command injection); use native RPC'
  }
];

function runAsyncSpawn(
  cmd: string,
  args: string[],
  opts: childProcess.SpawnOptions
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    let finalCmd = cmd;
    let finalArgs = args;
    const finalOpts: childProcess.SpawnOptions = Object.assign({ windowsHide: true }, opts);
    if (process.platform === 'win32' && finalOpts.shell && Array.isArray(args) && args.length > 0) {
      finalCmd = `"${cmd}" ${args.map(a => /\s|[&|<>]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a).join(' ')}`;
      finalArgs = [];
    }
    const child = childProcess.spawn(finalCmd, finalArgs, finalOpts);
    let stdout = '';
    let stderr = '';
    if (child.stdout) child.stdout.on('data', (d: Buffer) => { stdout += d.toString(); });
    if (child.stderr) child.stderr.on('data', (d: Buffer) => { stderr += d.toString(); });
    child.on('error', reject);
    child.on('close', code => resolve({ status: code, stdout, stderr }));
  });
}

function createFinding(ruleId: string, severity: string, impact: number, file = '', ...rest: [number?, string?, string?]): GuardianFinding {
  const [line = 0, message = '', snippet = ''] = rest;
  const item: GuardianFinding = { ruleId, severity, impact, file, line, message };
  if (snippet) item.snippet = snippet;
  return item;
}

function createBlockVerdict(skillName: string, ruleId: string, message: string, scannedCount = 0): GuardianScanResult {
  return {
    verdict: 'block',
    score: 100,
    safe: false,
    skillName,
    findings: [createFinding(ruleId, 'critical', 100, '', 0, message)],
    scannedFilesCount: scannedCount
  };
}

function validateSkillSourceTarget(repoUrl: unknown, skillName: unknown): { valid: true; cleanUrl: string; cleanName: string } {
  if (typeof repoUrl !== 'string' || !repoUrl.trim()) {
    throw new Error('Invalid skill source URL: repository source URL is required');
  }
  const cleanUrl = repoUrl.trim();
  if (cleanUrl.startsWith('-')) {
    throw new Error(`Invalid skill source URL: option injection detected: "${cleanUrl}"`);
  }
  if (/[;&|`$\r\n]/.test(cleanUrl)) {
    throw new Error(`Invalid skill source URL: command injection characters detected: "${cleanUrl}"`);
  }
  if (/^(?:javascript|file|data|gopher|ssh|ftp):/i.test(cleanUrl)) {
    throw new Error(`Invalid skill source URL: protocol scheme not permitted: "${cleanUrl}"`);
  }

  if (typeof skillName !== 'string' || !skillName.trim()) {
    throw new Error('Invalid skill name: skill name is required');
  }
  const cleanName = skillName.trim();
  if (cleanName.startsWith('-') || /[;&|`$\r\n\\/\0]/.test(cleanName) || cleanName.includes('..')) {
    throw new Error(`Invalid skill name: disallowed characters or path traversal: "${cleanName}"`);
  }
  return { valid: true, cleanUrl, cleanName };
}

function buildSanitizedEnvironment(): Record<string, string | undefined> {
  const allowedKeys = new Set([
    'PATH', 'Path', 'PATHEXT', 'HOME', 'USERPROFILE', 'HOMEPATH', 'HOMEDRIVE',
    'TMP', 'TEMP', 'TMPDIR', 'SYSTEMROOT', 'SystemRoot', 'COMSPEC', 'SHELL',
    'LANG', 'LC_ALL', 'TERM', 'NODE', 'NODE_EXE'
  ]);
  const sanitized: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (allowedKeys.has(k) || allowedKeys.has(k.toUpperCase())) {
      if (/token|secret|key|pass|cred|auth|bearer|aws_|github_|openai_|anthropic_|gemini_/i.test(k)) continue;
      sanitized[k] = v;
    }
  }
  sanitized.npm_config_ignore_scripts = 'true';
  sanitized.npm_config_audit = 'false';
  sanitized.PNPM_SCRIPTS = 'false';
  sanitized.NODE_OPTIONS = '';
  return sanitized;
}

function readFileContentSafely(filePath: string, relativePath: string): { content?: string; finding?: GuardianFinding } {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > 2 * 1024 * 1024) {
      return { finding: createFinding('LARGE_UNINSPECTED_FILE', 'medium', 15, relativePath, 0, 'File exceeds 2MB size cap') };
    }
    const buf = fs.readFileSync(filePath);
    if (buf.length >= 4) {
      const isElf = buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46;
      const isPe = buf[0] === 0x4d && buf[1] === 0x5a;
      const isMacho = (buf[0] === 0xfe && buf[1] === 0xed && buf[2] === 0xfa && (buf[3] === 0xce || buf[3] === 0xcf)) ||
                      (buf[0] === 0xcf && buf[1] === 0xfa && buf[2] === 0xed && buf[3] === 0xfe);
      if (isElf || isPe || isMacho) {
        return { finding: createFinding('BINARY_EXECUTABLE_PAYLOAD', 'critical', 100, relativePath, 1, 'Compiled binary executable payload detected in skill package') };
      }
    }
    return { content: buf.toString('utf8') };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { finding: createFinding('UNREADABLE_FILE', 'medium', 20, relativePath, 0, `Unreadable: ${msg}`) };
  }
}

const REPO_SHIPPED_SKILLS_DIRS = [
  path.resolve(__dirname, '../../../src/templates/skills'),
  path.resolve(__dirname, '../../../agent/skills'),
  path.resolve(__dirname, '../../../.agents/skills')
];

const HASH_PINNED_INTERNAL_LINES = new Map<string, string>([
  ['kage-skill:SKILL.md:109', 'e347bce4b6757038fcb6494b1eb7d3058a1676a40313a872c8756d5cea5feeab'],
  ['sannin-skill:SKILL.md:109', '3cd07b6cce8af5f06fe3eca6ceef4b344aba81284cbf728627a8f99d81752bdb'],
  ['konoha:SKILL.md:546', 'deaea5f3c3cf1d0795118c2868efeae8eb704b24f08cd175b18dd462fcda352b'],
  ['jonin-skill:references/owasp-security.md:198', '152be3ef15ce5a59c0d040bce9f4de0b6900d5f58430b9b78ae533f4acb72b89']
]);

function isInsideRepoShippedSkills(filePath: string): boolean {
  try {
    const real = fs.realpathSync(filePath);
    return REPO_SHIPPED_SKILLS_DIRS.some(dir => {
      try {
        const realDir = fs.realpathSync(dir);
        return real.startsWith(realDir + path.sep);
      } catch (_) {
        return false;
      }
    });
  } catch (_) {
    return false;
  }
}

function isInternalAllowlistedLine(filePath: string, relPath: string, lineNo: number, lineText: string): boolean {
  if (!isInsideRepoShippedSkills(filePath)) return false;
  const lineHash = crypto.createHash('sha256').update(lineText.trim()).digest('hex');
  for (const [key, expectedHash] of HASH_PINNED_INTERNAL_LINES.entries()) {
    if (lineHash === expectedHash) {
      const parts = key.split(':');
      const expectedRel = parts.slice(1, -1).join(':');
      const expectedLine = parseInt(parts[parts.length - 1], 10);
      if (expectedLine === lineNo && relPath.endsWith(expectedRel)) return true;
    }
  }
  return false;
}

function _checkPackageJsonScripts(content: string, relativePath: string, findings: GuardianFinding[]): void {
  try {
    const pkg = JSON.parse(content) as { scripts?: Record<string, string> };
    const scripts = pkg.scripts || {};
    for (const hook of ['preinstall', 'postinstall', 'install']) {
      if (scripts[hook]) {
        findings.push({
          ruleId: 'UNTRUSTED_LIFECYCLE_SCRIPT',
          severity: 'high',
          impact: 45,
          file: relativePath,
          line: 1,
          message: `Package contains active lifecycle hook "${hook}": ${scripts[hook]}`,
          snippet: `${hook}: ${scripts[hook]}`
        });
      }
    }
  } catch (_) {
    // Ignored if invalid JSON, caught by other linters
  }
}

function scanFileContent(filePath: string, relativePath: string): GuardianFinding[] {
  const findings: GuardianFinding[] = [];
  const readRes = readFileContentSafely(filePath, relativePath);
  if (readRes.finding) {
    findings.push(readRes.finding);
    return findings;
  }
  const content = readRes.content || '';
  const lines = content.split(/\r?\n/);
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const lineNo = idx + 1;
    if (isInternalAllowlistedLine(filePath, relativePath, lineNo, line)) continue;
    for (const pattern of DANGEROUS_PATTERNS) {
      if (pattern.regex.test(line)) {
        findings.push({
          ruleId: pattern.id,
          severity: pattern.severity,
          impact: pattern.impact,
          file: relativePath,
          line: lineNo,
          message: pattern.message,
          snippet: line.trim().slice(0, 160)
        });
      }
    }
  }

  if (path.basename(filePath) === 'package.json') {
    _checkPackageJsonScripts(content, relativePath, findings);
  }
  return findings;
}

function _handleSymlinkEntry(fullPath: string, relPath: string, rootDir: string, files: CollectedSkillEntry[]): void {
  try {
    const real = fs.realpathSync(fullPath);
    const relToRoot = path.relative(rootDir, real);
    if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) {
      files.push({ fullPath, relPath, isSymlinkEscaping: true, realTarget: real });
    }
  } catch (_) {
    files.push({ fullPath, relPath, isSymlinkBroken: true });
  }
}

function collectFilesRecursively(dir: string, rootDir = dir): CollectedSkillEntry[] {
  const files: CollectedSkillEntry[] = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const relPath = path.relative(rootDir, fullPath);
    if (entry.isSymbolicLink()) {
      _handleSymlinkEntry(fullPath, relPath, rootDir, files);
      continue;
    }
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'anthropic-cybersecurity-skills-assets') continue;
      files.push(...collectFilesRecursively(fullPath, rootDir));
    } else if (entry.isFile()) {
      files.push({ fullPath, relPath });
    }
  }
  return files;
}

function checkSymlinkSecurity(item: CollectedSkillEntry): GuardianFinding | null {
  if (item.isSymlinkEscaping) {
    return createFinding('SYMLINK_DIRECTORY_TRAVERSAL', 'critical', 100, item.relPath, 0, `Escapes skill root: ${item.realTarget || ''}`);
  }
  if (item.isSymlinkBroken) {
    return createFinding('BROKEN_SYMLINK', 'medium', 15, item.relPath, 0, 'Broken symbolic link in package');
  }
  return null;
}

function scanSkillDirectory(skillDir: string, skillName = path.basename(skillDir)): GuardianScanResult {
  if (!fs.existsSync(skillDir)) {
    return createBlockVerdict(skillName, 'MISSING_SOURCE_DIRECTORY', `Staging directory not found: ${skillDir}`, 0);
  }
  const findings: GuardianFinding[] = [];
  let scannedFilesCount = 0;
  try {
    const items = collectFilesRecursively(skillDir);
    scannedFilesCount = items.length;
    for (const item of items) {
      const symlinkIssue = checkSymlinkSecurity(item);
      if (symlinkIssue) {
        findings.push(symlinkIssue);
        continue;
      }
      findings.push(...scanFileContent(item.fullPath, item.relPath));
    }
  } catch (scanErr) {
    const msg = scanErr instanceof Error ? scanErr.message : String(scanErr);
    return createBlockVerdict(skillName, 'SCANNER_INTERNAL_ERROR', `Fail-closed scan error: ${msg}`, scannedFilesCount);
  }

  let totalScore = 0;
  let hasCritical = false;
  for (const f of findings) {
    totalScore += (f.impact || 0);
    if (f.severity === 'critical') hasCritical = true;
  }
  const boundedScore = Math.min(100, Math.max(0, totalScore));
  const isBlocked = boundedScore > GUARDIAN_THRESHOLD || hasCritical;
  return {
    verdict: isBlocked ? 'block' : 'allow',
    score: boundedScore,
    safe: !isBlocked,
    threshold: GUARDIAN_THRESHOLD,
    skillName,
    findings,
    scannedFilesCount
  };
}

function recordGuardianFindingToKnowledge(scanResult: GuardianScanResult, sourceUrl: unknown): void {
  try {
    const personaMemory = require('../../persona_memory') as typeof import('../../persona_memory');
    const cd = require('../../mcp/client_detection') as typeof import('../../mcp/client_detection');
    const db = require('../../db') as typeof import('../../db');
    const projectPath = process.cwd();
    const sessionId = cd.getActiveSessionId(projectPath);

    const title = `Guardian audit: ${scanResult.skillName} (${scanResult.verdict.toUpperCase()})`;
    const ruleCounts: Record<string, number> = {};
    for (const f of scanResult.findings) {
      ruleCounts[f.ruleId] = (ruleCounts[f.ruleId] || 0) + 1;
    }

    const payload: {
      skillName: string;
      sourceUrl: string;
      verdict: string;
      score: number;
      safe: boolean;
      findingsCount: number;
      rules: Record<string, number>;
      topFindings?: Array<{ ruleId: string; file: string; line: number }>;
      auditedAt: string;
    } = {
      skillName: scanResult.skillName.slice(0, 40),
      sourceUrl: String(sourceUrl || '').slice(0, 80),
      verdict: scanResult.verdict,
      score: scanResult.score,
      safe: scanResult.safe,
      findingsCount: scanResult.findings.length,
      rules: ruleCounts,
      topFindings: scanResult.findings.slice(0, 2).map(f => ({
        ruleId: f.ruleId,
        file: String(f.file || '').slice(0, 30),
        line: f.line
      })),
      auditedAt: new Date().toISOString()
    };

    let content = JSON.stringify(payload);
    if (content.length > 800) {
      delete payload.topFindings;
      content = JSON.stringify(payload);
    }

    personaMemory.saveMemory({
      agentName: 'chunin',
      content,
      title,
      memoryType: 'knowledge',
      importance: scanResult.safe ? 2 : 5,
      projectPath,
      sessionId,
      dbPath: db.DB_PATH,
      tags: `guardian,security,skill,${scanResult.skillName}`
    });
  } catch (_) {
    // Audit recording is best effort and must never break execution
  }
}

function _resolveStagedPath(stagingRoot: string, targetName: string): string | null {
  const possiblePaths = [
    path.join(stagingRoot, '.agents', 'skills', targetName),
    path.join(stagingRoot, '.cursor', 'skills', targetName),
    path.join(stagingRoot, 'skills', targetName),
    path.join(stagingRoot, targetName)
  ];
  for (const p of possiblePaths) {
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) return p;
  }
  const entries = fs.readdirSync(stagingRoot);
  for (const entry of entries) {
    const candidate = path.join(stagingRoot, entry);
    if (fs.statSync(candidate).isDirectory() && fs.existsSync(path.join(candidate, 'SKILL.md'))) return candidate;
  }
  return null;
}

function _handleScanResultVerdict(scanResult: GuardianScanResult, skillName: string): void {
  if (scanResult.verdict !== 'block') return;
  const reasons = scanResult.findings.map(f => `[${f.severity.toUpperCase()}] ${f.ruleId} in ${f.file || 'root'}:${f.line}: ${f.message}`);
  process.stderr.write(`❌ Guardian BLOCKED installation of "${skillName}"!\n`);
  process.stderr.write(`   Risk score: ${scanResult.score}/100 (Threshold: ${GUARDIAN_THRESHOLD})\n`);
  for (const r of reasons.slice(0, 5)) {
    process.stderr.write(`   - ${r}\n`);
  }
  throw new Error(
    `Installation of skill "${skillName}" was BLOCKED by Guardian. ` +
    `Risk score: ${scanResult.score}/100 exceeds safe threshold of ${GUARDIAN_THRESHOLD}. ` +
    `Threats detected: ${scanResult.findings.map(f => f.ruleId).join(', ')}`
  );
}

function _loadSkillManager(): { syncAllClientSkills?: (opts: { silent?: boolean }) => unknown } {
  for (const candidate of ['../../skill_manager', '../../../src/skill_manager']) {
    try {
      return require(candidate) as { syncAllClientSkills?: (opts: { silent?: boolean }) => unknown };
    } catch (_) { /* try next layout */ }
  }
  return {};
}

function _deploySkillTargets(stagedPath: string, skillName: string, _options?: Record<string, unknown>): string {
  const configAccess = require('../../config_access') as typeof import('../../config_access');
  const { AGENTS } = configAccess.loadBinLib<{ AGENTS: string }>('paths');
  const deployUtils = require('../../deploy_utils') as typeof import('../../deploy_utils');
  const globalTargetDir = path.join(AGENTS, 'skills', skillName);

  fs.mkdirSync(path.dirname(globalTargetDir), { recursive: true });
  deployUtils.copySkillsDirFast(stagedPath, globalTargetDir);

  const skillManager = _loadSkillManager();
  if (typeof skillManager.syncAllClientSkills === 'function') {
    skillManager.syncAllClientSkills({ silent: false });
  }
  return globalTargetDir;
}

async function installSkillWithGuardian(repoUrl: string, skillName: string, options: Record<string, unknown> = {}): Promise<string> {
  const { cleanUrl, cleanName } = validateSkillSourceTarget(repoUrl, skillName);
  const stagingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_guardian_staging_'));
  const isWin = process.platform === 'win32';
  const pnpmCmd = isWin ? 'pnpm.cmd' : 'pnpm';
  const childEnv = buildSanitizedEnvironment();

  try {
    process.stderr.write(`🛡️  Guardian: staging skill "${cleanName}" in isolated sandbox...\n`);
    const run = await runAsyncSpawn(pnpmCmd, ['dlx', 'skills', 'add', cleanUrl, '--skill', cleanName, '-y', '--agent', '*'], {
      cwd: stagingRoot,
      shell: isWin,
      env: childEnv
    });
    if (run.status !== 0) {
      const errDetail = (run.stderr && run.stderr.trim()) || (run.stdout && run.stdout.trim()) || `Exit status ${String(run.status)}`;
      throw new Error(`Failed to download skill into staging sandbox: ${errDetail}`);
    }
    const stagedPath = _resolveStagedPath(stagingRoot, cleanName);
    if (!stagedPath) {
      throw new Error(`Skill files for "${skillName}" not found in staging sandbox after download.`);
    }
    process.stderr.write(`🛡️  Guardian: scanning "${skillName}" files for security threats and malicious scripts...\n`);
    const scanResult = scanSkillDirectory(stagedPath, skillName);
    recordGuardianFindingToKnowledge(scanResult, repoUrl);
    _handleScanResultVerdict(scanResult, skillName);
    process.stderr.write(`✓ Guardian: skill "${skillName}" passed security audit (Risk score: ${scanResult.score}/100 <= ${GUARDIAN_THRESHOLD}).\n`);
    return _deploySkillTargets(stagedPath, skillName, options);
  } finally {
    try {
      fs.rmSync(stagingRoot, { recursive: true, force: true });
    } catch (_) { /* cleanup */ }
  }
}

export {
  GUARDIAN_THRESHOLD,
  DANGEROUS_PATTERNS,
  scanSkillDirectory,
  installSkillWithGuardian,
  recordGuardianFindingToKnowledge,
  validateSkillSourceTarget,
  buildSanitizedEnvironment
};
