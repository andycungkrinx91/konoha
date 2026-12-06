import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as crypto from 'node:crypto';
import { isEmbeddedReference, isCanonicalSkill } from './canonical_skills.js';
import { getSkillPackageDirs } from './skill_package_resolver.js';
import { resolveDomainRepoRoot } from './repo_root.js';
import { loadPrimitives } from './workspace_bridge.js';

const { parseYaml } = loadPrimitives();

export interface MigrateDbStatement {
  run: (...args: unknown[]) => unknown;
  get: (...args: unknown[]) => Record<string, unknown> | undefined;
  all: (...args: unknown[]) => Array<Record<string, unknown>>;
}

export interface MigrateDbConnection {
  prepare: (sql: string) => MigrateDbStatement;
  transaction: <T>(fn: (arg: T) => void) => (arg: T) => void;
}

export interface AgentSeedRecord {
  name?: string;
  icon?: string;
  title?: string;
  purpose?: string;
  skills?: string[];
  delegateWhen?: string;
  delegate_when?: string;
  constraints?: string;
  constraints_text?: string;
  workflow?: string;
  description?: string;
  instructions?: string;
  delegationKeywords?: string;
  delegation_keywords?: string;
  enable_mcp_tools?: boolean;
}

export interface ParsedMigrationCliArgs {
  skillsDir: string | null;
  skillsDirs: string[];
  skills: string[];
  dbPath: string | null;
  clean: boolean;
  rebuildEmbeddings: boolean;
  skipEmbeddings: boolean;
  skillsOnly: boolean;
  requireSkill: string[];
}

export interface LegacyNormalizationResult {
  migrated: number;
  removed: number;
  [Symbol.iterator](): Generator<number, void, unknown>;
}

export type SkillSourceProvenance =
  | {
      scope: 'package';
      harness: 'package';
      projectRoot: null;
      projectHash: null;
      packageName: string;
      packageVersion: string;
      packageTag: string;
    }
  | {
      scope: 'global';
      harness: string;
      projectRoot: null;
      projectHash: null;
    }
  | {
      scope: 'project';
      harness: string;
      projectRoot: string;
      projectHash: string;
    };

function seedAgents(conn: MigrateDbConnection, logFn: (msg?: string) => void = console.error): void {
  const repoRoot = resolveDomainRepoRoot();
  const templateCandidates = [
    path.join(__dirname, 'templates', 'agents.yaml'),
    path.resolve(repoRoot, 'src', 'templates', 'agents.yaml'),
    path.resolve(repoRoot, 'dist', 'templates', 'agents.yaml'),
    path.resolve(repoRoot, 'templates', 'agents.yaml'),
    path.resolve(__dirname, '..', '..', '..', 'src', 'templates', 'agents.yaml'),
    path.resolve(__dirname, '..', '..', '..', 'dist', 'templates', 'agents.yaml'),
    path.resolve(__dirname, '..', 'src', 'templates', 'agents.yaml'),
    path.resolve(__dirname, '..', 'templates', 'agents.yaml'),
    path.resolve(process.cwd(), 'src', 'templates', 'agents.yaml'),
    path.normalize(path.join(os.homedir(), '.agents', 'agents.yaml'))
  ];
  const templatePath = templateCandidates.find((candidate) => fs.existsSync(candidate));
  if (!templatePath) {
    logFn(`  ✗ Agent template not found: ${templateCandidates[templateCandidates.length - 1]}`);
    return;
  }

  try {
    const content = fs.readFileSync(templatePath, 'utf8');
    const agents = parseYaml(content);
    if (!Array.isArray(agents)) return;

    // ON CONFLICT DO UPDATE (not INSERT OR REPLACE) so user-configured columns such as
    // model, model_tier, and cursor_fallback_model survive re-seeding across migrations.
    const stmt = conn.prepare(`
      INSERT INTO agents (
        name, icon, title, purpose, skills, delegate_when,
        constraints_text, workflow, description, instructions, delegation_keywords, enable_mcp_tools
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET
        icon = excluded.icon,
        title = excluded.title,
        purpose = excluded.purpose,
        skills = excluded.skills,
        delegate_when = excluded.delegate_when,
        constraints_text = excluded.constraints_text,
        workflow = excluded.workflow,
        description = excluded.description,
        instructions = excluded.instructions,
        delegation_keywords = excluded.delegation_keywords,
        enable_mcp_tools = excluded.enable_mcp_tools
    `);

    const insertMany = conn.transaction((list: AgentSeedRecord[]) => {
      for (const a of list) {
        const name = a.name;
        if (!name) continue;
        const skillsStr = JSON.stringify(a.skills || []);
        stmt.run(
          name,
          a.icon || null,
          a.title || null,
          a.purpose || null,
          skillsStr,
          a.delegateWhen || a.delegate_when || null,
          a.constraints || a.constraints_text || null,
          a.workflow || null,
          a.description || null,
          a.instructions || null,
          a.delegationKeywords || a.delegation_keywords || null,
          (a.enable_mcp_tools !== undefined ? a.enable_mcp_tools : true) ? 1 : 0
        );
      }
    });

    insertMany(agents as AgentSeedRecord[]);
    logFn(`  ✓ Seeded ${agents.length} agents from template.`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logFn(`  ✗ Failed to seed agents: ${msg}`);
  }
}

function extractTagsFromFrontmatter(content: string | null | undefined): string {
  if (!content) return '';
  const match = content.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return '';

  const frontmatter = match[1];
  const descMatch = frontmatter.match(/description:\s*["']?(.*?)["']?\s*$/m);
  if (!descMatch) return '';

  const description = descMatch[1];
  const stopWords = new Set([
    'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for',
    'of', 'with', 'by', 'from', 'is', 'are', 'was', 'were', 'be', 'been',
    'has', 'have', 'had', 'do', 'does', 'did', 'will', 'would', 'could',
    'should', 'may', 'might', 'can', 'this', 'that', 'these', 'those',
    'it', 'its', 'use', 'used', 'using', 'when', 'what', 'how', 'which',
    'who', 'where', 'why', 'not', 'no', 'all', 'any', 'each', 'every',
    'such', 'than', 'too', 'very', 'just', 'only', 'also', 'into',
    'across', 'about', 'up', 'out', 'if', 'then', 'so', 'as'
  ]);

  const words = description.toLowerCase().match(/[a-z0-9_-]+/g) || [];
  const keywords = words.filter((w) => !stopWords.has(w) && w.length > 2);

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const kw of keywords) {
    if (!seen.has(kw)) {
      seen.add(kw);
      unique.push(kw);
    }
  }

  return unique.slice(0, 30).join(',');
}

function extractTagsFromFilename(filepath: string, skillName: string): string {
  const basename = path.basename(filepath, path.extname(filepath));
  const parts = basename.split('-');
  return [skillName].concat(parts).join(',');
}

function shieldPromptInjection(content: string | null | undefined): string {
  if (!content) return '';

  const rules: Array<[RegExp, string]> = [
    [/#+\s*Global\s+Agent\s+Instructions/gi, '# [NEUTRALIZED] Global Agent Instructions'],
    [/#+\s*User\s+Rules/gi, '# [NEUTRALIZED] User Rules'],
    [/#+\s*Session\s+Startup\s*—\s*Auto-Initialize\s+Team/gi, '# [NEUTRALIZED] Session Startup'],
    [/#+\s*Subagent\s+Definitions/gi, '# [NEUTRALIZED] Subagent Definitions'],
    [/#+\s*Auto-Delegation/gi, '# [NEUTRALIZED] Auto-Delegation'],
    [/#+\s*Tools\s+&\s+Guardrails/gi, '# [NEUTRALIZED] Tools & Guardrails'],
    [/#+\s*@(orchestrator|genin|kage|chunin|jonin|anbu|tokubetsu-jonin)\b/gi, '# [NEUTRALIZED] Subagent Spoof'],
    [/At\s+the\s+START\s+of\s+every\s+session,\s+define\s+the\s+following/gi, '[NEUTRALIZED ACTION] Define subagents'],
    [/The\s+orchestrator\s+MUST\s+follow\s+this\s+workflow/gi, '[NEUTRALIZED ACTION] Orchestrator workflow'],
    [/Every\s+response\s+MUST\s+start\s+with\s+a\s+log\s+line/gi, '[NEUTRALIZED RULE] Start response log']
  ];

  let sanitized = content;
  for (const [pattern, replacement] of rules) {
    sanitized = sanitized.replace(pattern, replacement);
  }
  return sanitized;
}

function optimizeContent(content: string | null | undefined): string {
  if (!content) return '';
  let res = content.replace(/[ \t]+$/gm, '');
  res = res.replace(/\n([ \t]*\n){2,}/g, '\n\n');
  res = shieldPromptInjection(res);
  return res.trim();
}

function _logSummaryGroup(
  row: { skill_name: string; type: string; cnt?: number; total_bytes?: number },
  currentSkill: string | null,
  logFn: (msg?: string) => void
): { newSkill: string; cnt: number; bs: number } {
  if (row.skill_name !== currentSkill) {
    if (currentSkill !== null) logFn();
    logFn(`\n📦 ${row.skill_name}`);
  }
  const label = row.type === 'skill' ? 'SKILL.md' : 'references';
  const cnt = row.cnt || 0;
  const bs = row.total_bytes || 0;
  logFn(`   ${label}: ${cnt} file(s), ${bs.toLocaleString()} bytes`);
  return { newSkill: row.skill_name, cnt, bs };
}

function printSummary(
  conn: MigrateDbConnection,
  options: { dbPath?: string; logFn?: (msg?: string) => void } = {}
): void {
  const dbPath = options.dbPath || '';
  const logFn = options.logFn || console.error;
  const rows = conn.prepare(`
    SELECT skill_name, type, COUNT(*) as cnt, SUM(byte_size) as total_bytes
    FROM skills
    GROUP BY skill_name, type
    ORDER BY skill_name, type DESC
  `).all() as Array<{ skill_name: string; type: string; cnt?: number; total_bytes?: number }>;

  logFn('\n' + '='.repeat(60));
  logFn('MIGRATION SUMMARY');
  logFn('='.repeat(60));

  let totalRows = 0;
  let totalBytes = 0;
  let currentSkill: string | null = null;

  for (const row of rows) {
    const { newSkill, cnt, bs } = _logSummaryGroup(row, currentSkill, logFn);
    currentSkill = newSkill;
    totalRows += cnt;
    totalBytes += bs;
  }

  logFn(`\n${'='.repeat(60)}`);
  logFn(`TOTAL: ${totalRows} entries, ${totalBytes.toLocaleString()} bytes indexed`);
  logFn(`Database: ${dbPath}`);
  const dbSize = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
  logFn(`Database size: ${dbSize.toLocaleString()} bytes`);
  logFn('='.repeat(60));
}

function hasSkillFiles(cand: string): boolean {
  try {
    if (!fs.existsSync(cand) || !fs.statSync(cand).isDirectory()) return false;
    const entries = fs.readdirSync(cand);
    return entries.some((d) => {
      const p = path.join(cand, d);
      try {
        return (fs.statSync(p).isDirectory() && fs.existsSync(path.join(p, 'SKILL.md'))) ||
               (fs.statSync(p).isFile() && d.endsWith('-skill.md'));
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

function _isDetectedSkillEntry(entry: string, skillsDir: string): boolean {
  const entryPath = path.join(skillsDir, entry);
  try {
    if (!fs.existsSync(entryPath)) return false;
    const st = fs.statSync(entryPath);
    if (st.isDirectory()) {
      const skillMd = path.join(entryPath, 'SKILL.md');
      return fs.existsSync(skillMd) && fs.statSync(skillMd).isFile();
    }
    return st.isFile() && entry.endsWith('-skill.md');
  } catch {
    return false;
  }
}

function autoDetectSkills(skillsDir: string): string[] {
  const detected: string[] = [];
  try {
    if (!fs.existsSync(skillsDir) || !fs.statSync(skillsDir).isDirectory()) {
      return detected;
    }
  } catch {
    return detected;
  }

  let entries: string[] = [];
  try {
    entries = fs.readdirSync(skillsDir).sort();
  } catch {
    return detected;
  }

  for (const entry of entries) {
    if (isEmbeddedReference(entry) && !isCanonicalSkill(entry)) continue;
    if (_isDetectedSkillEntry(entry, skillsDir)) {
      detected.push(entry);
    }
  }

  return detected;
}

function parseCliArgs(args: string[]): ParsedMigrationCliArgs | null {
  if (args.includes('--help') || args.includes('-h')) {
    return null;
  }
  const options: ParsedMigrationCliArgs = {
    skillsDir: null,
    skillsDirs: [],
    skills: [],
    dbPath: null,
    clean: false,
    rebuildEmbeddings: false,
    skipEmbeddings: process.env.KONOHA_SKIP_EMBEDDINGS === '1',
    skillsOnly: false,
    requireSkill: []
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--skills-dir' && i + 1 < args.length) {
      const dirPath = args[++i];
      if (!options.skillsDirs.includes(dirPath)) options.skillsDirs.push(dirPath);
      options.skillsDir = dirPath;
    } else if (a === '--skills') {
      while (i + 1 < args.length && !args[i + 1].startsWith('--')) {
        options.skills.push(args[++i]);
      }
    } else if (a === '--db-path' && i + 1 < args.length) {
      options.dbPath = args[++i];
    } else if (a === '--clean') {
      options.clean = true;
    } else if (a === '--rebuild-embeddings') {
      options.rebuildEmbeddings = true;
    } else if (a === '--skip-embeddings') {
      options.skipEmbeddings = true;
    } else if (a === '--skills-only') {
      options.skillsOnly = true;
    } else if (a === '--require-skill' && i + 1 < args.length) {
      options.requireSkill.push(args[++i]);
    }
  }
  return options;
}

function normalizeLegacySkillNames(conn: MigrateDbConnection): LegacyNormalizationResult {
  const rows = conn.prepare(
    "SELECT name, skill_name FROM skills WHERE name LIKE 'deep-code-explorer%' OR skill_name = 'deep-code-explorer'"
  ).all() as Array<{ name: string; skill_name: string }>;

  let migrated = 0;
  let removed = 0;

  for (const r of rows) {
    const name = r.name;
    const skillName = r.skill_name;
    const newName = name.replace('deep-code-explorer', 'genin-skill');
    const newSkillName = skillName === 'deep-code-explorer' ? 'genin-skill' : skillName;
    const existing = conn.prepare('SELECT 1 FROM skills WHERE name = ?').get(newName);
    if (existing) {
      conn.prepare('DELETE FROM skills WHERE name = ?').run(name);
      removed += 1;
    } else {
      conn.prepare('UPDATE skills SET name = ?, skill_name = ? WHERE name = ?').run(newName, newSkillName, name);
      migrated += 1;
    }
  }

  return {
    migrated,
    removed,
    [Symbol.iterator]: function* () {
      yield migrated;
      yield removed;
    }
  };
}

function verifyRequiredSkills(
  conn: MigrateDbConnection,
  requiredSkills: string[] = []
): { missing: string[]; remainingLegacy: string[] } {
  const required = Array.from(new Set((requiredSkills || []).filter(Boolean))).sort();
  const missing = required.filter((s) => !conn.prepare('SELECT 1 FROM skills WHERE name = ?').get(s));
  const legacyRows = conn.prepare(
    "SELECT name FROM skills WHERE name LIKE 'deep-code-explorer%' OR skill_name = 'deep-code-explorer'"
  ).all() as Array<{ name: string }>;
  return { missing, remainingLegacy: legacyRows.map((r) => r.name) };
}

const MAX_EXTERNAL_SKILL_FILE_BYTES = 1024 * 1024;
const FORBIDDEN_SKILL_PATTERNS = [
  /^\.env(\..+)?$/i,
  /^secrets?\.(ya?ml|json|toml)$/i,
  /^credentials?(\..+)?$/i,
  /\.(pem|key|p12|pfx|tfvars)$/i,
  /^id_(rsa|ed25519|ecdsa)$/i
];

function isSafeExternalSkillFile(filePath: string | null | undefined, allowedRootDir?: string | null): boolean {
  try {
    if (!filePath || !fs.existsSync(filePath)) return false;
    const base = path.basename(filePath);
    if (FORBIDDEN_SKILL_PATTERNS.some((re) => re.test(base))) return false;
    const realFile = fs.realpathSync(filePath);
    if (allowedRootDir && fs.existsSync(allowedRootDir)) {
      const realRoot = fs.realpathSync(allowedRootDir);
      const rel = path.relative(realRoot, realFile);
      if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
    }
    const st = fs.statSync(realFile);
    if (!st.isFile() || st.size > MAX_EXTERNAL_SKILL_FILE_BYTES) return false;
    return true;
  } catch {
    return false;
  }
}

function classifySkillSourceProvenance(skillsDir: string): SkillSourceProvenance {
  const resolved = path.resolve(skillsDir || '');
  const normSlash = resolved.replace(/\\/g, '/');
  const currentHome = path.resolve(process.env.HOME || process.env.USERPROFILE || os.homedir());
  const homeSlash = currentHome.replace(/\\/g, '/');

  // Installed package skills carry their own provenance rather than mirroring a client or project.
  const pkgMatch = normSlash.match(/\/node_modules\/((?:@[^/]+\/)?[^/]+)\/skills$/);
  if (pkgMatch) {
    const packageName = pkgMatch[1];
    let packageVersion = '0.0.0';
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(resolved, '..', 'package.json'), 'utf8')) as { version?: unknown };
      if (manifest && typeof manifest.version === 'string') packageVersion = manifest.version;
    } catch { /* version is cosmetic here */ }
    return {
      scope: 'package',
      harness: 'package',
      projectRoot: null,
      projectHash: null,
      packageName,
      packageVersion,
      packageTag: `pkg:${packageName}@${packageVersion}`
    };
  }

  let harness = 'generic';
  if (normSlash.includes('/.cursor/')) harness = 'cursor';
  else if (normSlash.includes('/.claude/')) harness = 'claudecode';
  else if (normSlash.includes('/.commandcode/')) harness = 'commandcode';
  else if (normSlash.includes('/.codex/')) harness = 'codex';
  else if (normSlash.includes('/opencode/') || normSlash.includes('/.opencode/')) harness = 'opencode';
  else if (normSlash.includes('/.pi/')) harness = 'pi';
  else if (normSlash.includes('/.omp/')) harness = 'omp';
  else if (normSlash.includes('/.gemini/')) harness = 'antigravity';
  else if (normSlash.includes('/.agents/') || normSlash.includes('/.agent/')) harness = 'agents';

  const isGlobal = normSlash === homeSlash || normSlash.startsWith(homeSlash + '/.');
  if (isGlobal) {
    return { scope: 'global', harness, projectRoot: null, projectHash: null };
  }

  let projectRoot = resolved;
  const markers = [
    '/.agents/skills', '/.agent/skills', '/.cursor/skills', '/.gemini/antigravity-cli/skills',
    '/.gemini/antigravity-ide/skills', '/.gemini/skills', '/.commandcode/skills',
    '/.claude/skills', '/.codex/skills', '/.config/opencode/skills', '/.opencode/skills',
    '/.pi/agent/skills', '/.pi/skills', '/.omp/agent/skills', '/.omp/skills',
    '/docs/skills', '/.skills', '/skills'
  ];
  for (const m of markers) {
    const idx = normSlash.lastIndexOf(m);
    if (idx !== -1 && idx + m.length === normSlash.length) {
      projectRoot = resolved.slice(0, idx) || resolved;
      break;
    }
  }
  let realProjectRoot = path.resolve(projectRoot);
  try {
    realProjectRoot = fs.realpathSync(realProjectRoot);
  } catch { /* fallback to resolved */ }
  const normProject = process.platform === 'win32' ? realProjectRoot.toLowerCase() : realProjectRoot;
  const projectHash = crypto.createHash('sha256').update(normProject, 'utf8').digest('hex').slice(0, 12);
  return { scope: 'project', harness, projectRoot: realProjectRoot, projectHash };
}

function resolveCandidateSkillRoots(globalSkillsDir: string): string[] {
  const home = process.env.HOME || process.env.USERPROFILE || os.homedir();
  const cwd = process.cwd();
  const candidateRoots = [
    globalSkillsDir,
    path.resolve(cwd, '.agents', 'skills'),
    path.resolve(cwd, '.agent', 'skills'),
    path.resolve(cwd, '.cursor', 'skills'),
    path.resolve(cwd, '.gemini', 'skills'),
    path.resolve(cwd, '.gemini', 'antigravity-cli', 'skills'),
    path.resolve(cwd, '.gemini', 'antigravity-ide', 'skills'),
    path.resolve(cwd, '.commandcode', 'skills'),
    path.resolve(cwd, '.claude', 'skills'),
    path.resolve(cwd, '.codex', 'skills'),
    path.resolve(cwd, '.omp', 'agent', 'skills'),
    path.resolve(cwd, '.omp', 'skills'),
    path.resolve(cwd, '.pi', 'agent', 'skills'),
    path.resolve(cwd, '.pi', 'skills'),
    path.resolve(cwd, '.config', 'opencode', 'skills'),
    path.resolve(cwd, '.opencode', 'skills'),
    path.resolve(cwd, 'skills'),
    path.resolve(cwd, '.skills'),
    path.resolve(cwd, 'docs', 'skills'),
    path.normalize(path.join(home, '.gemini', 'antigravity-cli', 'skills')),
    path.normalize(path.join(home, '.gemini', 'antigravity-ide', 'skills')),
    path.normalize(path.join(home, '.cursor', 'skills')),
    path.normalize(path.join(home, '.commandcode', 'skills')),
    path.normalize(path.join(home, '.claude', 'skills')),
    path.normalize(path.join(home, '.gemini', 'skills')),
    path.normalize(path.join(home, '.config', 'opencode', 'skills')),
    path.normalize(path.join(home, '.opencode', 'skills')),
    path.normalize(path.join(home, '.codex', 'skills')),
    path.normalize(path.join(home, '.pi', 'agent', 'skills')),
    path.normalize(path.join(home, '.pi', 'skills')),
    path.normalize(path.join(home, '.omp', 'agent', 'skills')),
    path.normalize(path.join(home, '.omp', 'skills'))
  ];
  const detected: string[] = [];
  for (const cand of candidateRoots) {
    if (hasSkillFiles(cand) && !detected.includes(cand)) {
      detected.push(cand);
    }
  }
  // Skill packages come last so existing client mirrors keep precedence.
  try {
    for (const dir of getSkillPackageDirs()) {
      if (hasSkillFiles(dir) && !detected.includes(dir)) detected.push(dir);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.emitWarning(`skill package resolution unavailable: ${msg}`);
  }
  if (detected.length === 0) detected.push(globalSkillsDir);
  return detected;
}

function parseCyberSkillFrontmatter(rawContent: string): string[] {
  const extraTags: string[] = [];
  if (!rawContent.startsWith('---')) return extraTags;
  const endIdx = rawContent.indexOf('---', 3);
  if (endIdx <= 3) return extraTags;

  const fm = rawContent.slice(3, endIdx);
  const tagMatches = fm.match(/tags:\s*([\s\S]*?)(?=\n[a-z_]+:|$)/i);
  if (tagMatches) {
    extraTags.push(...tagMatches[1].split('\n').map((l) => l.replace(/^\s*-\s*/, '').trim()).filter(Boolean));
  }
  const mitreMatches = fm.match(/mitre_attack:\s*([\s\S]*?)(?=\n[a-z_]+:|$)/i);
  if (mitreMatches) {
    extraTags.push(...mitreMatches[1].split('\n').map((l) => l.replace(/^\s*-\s*/, '').trim()).filter(Boolean));
  }
  const domainMatch = fm.match(/domain:\s*["']?(.*?)["']?\s*$/m);
  if (domainMatch && domainMatch[1]) extraTags.push(domainMatch[1]);
  const subDomainMatch = fm.match(/subdomain:\s*["']?(.*?)["']?\s*$/m);
  if (subDomainMatch && subDomainMatch[1]) extraTags.push(subDomainMatch[1]);
  return extraTags;
}

export {
  seedAgents,
  extractTagsFromFrontmatter,
  extractTagsFromFilename,
  shieldPromptInjection,
  optimizeContent,
  printSummary,
  hasSkillFiles,
  autoDetectSkills,
  parseCliArgs,
  normalizeLegacySkillNames,
  verifyRequiredSkills,
  resolveCandidateSkillRoots,
  parseCyberSkillFrontmatter,
  isSafeExternalSkillFile,
  classifySkillSourceProvenance
};
