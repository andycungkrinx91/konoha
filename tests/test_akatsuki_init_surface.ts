'use strict';

/**
 * Merged Cluster 6 suite: `akatsuki_init` Kali catalog & multi-engine provisioning
 * plus Claude-BugHunter red-team integration, cross-harness deployment, and
 * Zero-Hidden-Errors self-audit.
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-akatsuki-init-'));
const ORIG_ENV = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  KONOHA_HOME: process.env.KONOHA_HOME,
  KONOHA_DB_PATH: process.env.KONOHA_DB_PATH,
  KONOHA_LAB_DB_ROOT: process.env.KONOHA_LAB_DB_ROOT,
  KONOHA_AKATSUKI_REDTEAM: process.env.KONOHA_AKATSUKI_REDTEAM
};
process.env.HOME = TMP_HOME;
process.env.USERPROFILE = TMP_HOME;
process.env.KONOHA_HOME = path.join(TMP_HOME, '.konoha');
process.env.KONOHA_DB_PATH = path.join(TMP_HOME, 'konoha.db');
process.env.KONOHA_LAB_DB_ROOT = path.join(TMP_HOME, 'akatsuki-lab');
process.env.KONOHA_AKATSUKI_REDTEAM = '1';

const ROOT = path.resolve(__dirname, '..');
const { getConnection, setupSchema } = require('../dist/src/db.js');
const { _executeToolInternal } = require('../dist/src/mcp/tool_dispatch.js');
const { TOOL_HANDLERS } = require('../dist/src/file_tools_router.js');
const {
  initLab,
  installToolset,
  listCustomTools,
  addTool,
  removeTool,
  listKaliTools
} = require('../dist/src/workflow/akatsuki/init.js');
const { openLabDb, closeLabDb } = require('../dist/src/workflow/akatsuki/lab_db.js');
const skillGuardian = require('../dist/src/workflow/kage-reviewer/skill_guardian');
const { getSkill } = require('../dist/src/mcp/skills_retrieval');
const { syncAllGlobalClientSkills, getGlobalHarnessSkillTargets } = require('@konoha/domain');
const ompManager = require('../dist/src/omp_manager');
const piManager = require('../dist/src/pi_manager');
const {
  AUDIT_DOMAIN_CATALOG,
  STANDARD_ATTACK_METHODS,
  STANDARD_PAYLOAD_LIBRARY,
  resolveAuditDomains,
  buildReconDirective
} = require('../dist/src/workflow/akatsuki/recon');
const { runRedTeamWorkflow, auditErrorSuppression } = require('../dist/src/workflow/akatsuki/workflows');

function runAkatsukiInitSuite(): void {
  console.log('\n=== 1. akatsuki_init Kali Catalog, Engines & Custom Tools ===');
  const tmpDbDir = fs.mkdtempSync(path.join(TMP_HOME, 'init-db-'));
  const prevLabRoot = process.env.KONOHA_LAB_DB_ROOT;
  const prevDbPath = process.env.KONOHA_DB_PATH;
  const prevCustomPath = process.env.KONOHA_CUSTOM_TOOLS_PATH;
  process.env.KONOHA_LAB_DB_ROOT = tmpDbDir;
  process.env.KONOHA_DB_PATH = path.join(tmpDbDir, 'main.db');

  let conn: { prepare(sql: string): { get(): { count: number }; all(): Array<{ name: string }> }; close(): void } | null = null;
  try {
    const labConn = openLabDb();
    conn = labConn;
    const row = labConn.prepare('SELECT COUNT(*) as count FROM kali_tools').get();
    assert.ok(row.count >= 360, `Kali tools table must contain >= 360 tools (found ${row.count})`);

    const mainConn = getConnection(process.env.KONOHA_DB_PATH);
    setupSchema(mainConn);
    const mainTables = mainConn.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r: { name: string }) => r.name);
    assert.ok(!mainTables.includes('kali_tools'), 'Main DB must not define a kali_tools table');
    mainConn.close();

    const allTools = listKaliTools({}, conn);
    assert.ok(allTools.length >= 360);
    const nmap = allTools.find((t: { slug: string }) => t.slug === 'nmap');
    assert.ok(nmap && nmap.id && typeof nmap.id === 'string' && nmap.package === 'nmap' && nmap.category);

    const searchRes = listKaliTools({ search: 'sqlmap' }, conn);
    assert.ok(searchRes.length >= 1 && searchRes[0].slug === 'sqlmap');

    const reconTools = listKaliTools({ category: 'information-gathering' }, conn);
    assert.ok(reconTools.length > 10 && reconTools.every((t: { category: string }) => t.category === 'information-gathering'));
    assert.equal(listKaliTools({ limit: 5 }, labConn).length, 5);
    closeLabDb(labConn);
    conn = null;

    const mockRunner = (cmd: string) => ({ status: 0, stdout: `/usr/bin/${cmd}`, stderr: '' });
    const mockOpts = {
      runner: mockRunner,
      mockProvisionResult: { ok: true, status: 'running', network_isolated: true, engine: 'docker' },
      mockLabStatus: { running: true, exists: true, network_isolated: true, details: 'mocked' },
      mockInstallResult: { ok: true, tools_installed: ['nmap', 'sqlmap', 'httpx'], profile: 'standard' }
    };

    const resDocker = initLab({ engines: 'docker' }, mockOpts);
    assert.ok(resDocker.ok && resDocker.engines.some((e: { engine: string; ok: boolean }) => e.engine === 'docker' && e.ok));
    const resLxc = initLab({ engines: 'lxc' }, mockOpts);
    assert.ok(resLxc.ok && resLxc.engines.some((e: { engine: string; ok: boolean }) => e.engine === 'lxc' && e.ok));
    const resBoth = initLab({ engines: 'both' }, mockOpts);
    assert.ok(resBoth.ok && resBoth.engines.some((e: { engine: string }) => e.engine === 'docker'));
    if (process.platform === 'linux') assert.ok(resBoth.engines.some((e: { engine: string }) => e.engine === 'lxc'));
    assert.ok(initLab({ engines: 'auto' }, { ...mockOpts, platform: 'linux' }).engines.length >= 1);
    const resWin = initLab({ engines: 'auto' }, { ...mockOpts, platform: 'win32' });
    assert.equal(resWin.engines[0].engine, 'docker');

    process.env.KONOHA_CUSTOM_TOOLS_PATH = path.join(tmpDbDir, 'custom_tools_env', 'custom_tools.json');
    assert.deepEqual(listCustomTools(), {});
    const addRes = addTool({
      id: 'custom_fuzzer',
      binary_candidates: ['fuzzer_bin'],
      allowed_operations: ['frame_fuzzing', 'state_machine_probe'],
      required_scope: 'local_or_dev',
      timeout_ms: 15000,
      cleanup_steps: ['pkill -f fuzzer_bin || true']
    });
    assert.ok(addRes.ok && addRes.tool.id === 'custom_fuzzer' && listCustomTools().custom_fuzzer?.id === 'custom_fuzzer');

    const { listSupportedTools, getToolProfile } = require('../dist/src/workflow/akatsuki/tool_registry.js');
    assert.ok(listSupportedTools({ includeCustom: true }).some((t: { id: string }) => t.id === 'custom_fuzzer'));
    assert.equal(getToolProfile('custom_fuzzer')?.id, 'custom_fuzzer');
    const rmRes = removeTool('custom_fuzzer');
    assert.ok(rmRes.ok && rmRes.removed);
    assert.deepEqual(listCustomTools(), {});

    const installRes = installToolset('docker', 'akatsuki-lab', 'standard', {
      runner: mockRunner,
      mockInstallResult: { ok: true, tools_installed: ['nmap', 'sqlmap', 'httpx'], profile: 'standard' }
    });
    assert.ok(installRes.ok && installRes.tools_installed.length === 3);

    const mcpCatalogRes = JSON.parse(_executeToolInternal('akatsuki_init', { action: 'list_tools', query: 'sqlmap' }));
    assert.ok(mcpCatalogRes.status === 'ok' && mcpCatalogRes.count >= 1 && mcpCatalogRes.tools[0].id);
    const mcpStatusRes = JSON.parse(_executeToolInternal('akatsuki_init', { action: 'status' }));
    assert.ok(mcpStatusRes.status === 'ok' && mcpStatusRes.detected_engines);
    assert.ok(TOOL_HANDLERS.akatsuki_init, 'TOOL_HANDLERS must include akatsuki_init');
    console.log('  ✓ Kali catalog, Docker/LXC engines, custom tools, and MCP dispatch passed');
  } finally {
    if (conn) closeLabDb(conn);
    if (prevCustomPath === undefined) delete process.env.KONOHA_CUSTOM_TOOLS_PATH;
    else process.env.KONOHA_CUSTOM_TOOLS_PATH = prevCustomPath;
    if (prevLabRoot === undefined) delete process.env.KONOHA_LAB_DB_ROOT;
    else process.env.KONOHA_LAB_DB_ROOT = prevLabRoot;
    if (prevDbPath === undefined) delete process.env.KONOHA_DB_PATH;
    else process.env.KONOHA_DB_PATH = prevDbPath;
  }
}

function runClaudeBughunterIntegration(): void {
  console.log('\n=== 2. Claude-BugHunter Red-Team Integration & Self-Audit ===');
  const akatsukiSkillDir = path.join(ROOT, 'src', 'templates', 'skills', 'akatsuki-skill');
  const expectedDomains = [
    'xss-audit', 'sqli-audit', 'ssrf-audit', 'idor-audit',
    'api-security-audit', 'cloud-iam-audit', 'bug-hunting-methodology'
  ];

  const guardianRes = skillGuardian.scanSkillDirectory(akatsukiSkillDir, 'akatsuki-skill');
  assert.ok(guardianRes.verdict === 'allow' && guardianRes.safe && guardianRes.score === 0);

  for (const slug of expectedDomains) {
    const refPath = path.join(akatsukiSkillDir, 'references', 'red-team', `${slug}.md`);
    assert.ok(fs.existsSync(refPath), `Missing red-team reference: ${refPath}`);
    const body = fs.readFileSync(refPath, 'utf8');
    assert.match(body, /Claude-BugHunter/i);
    assert.match(body, /MIT/i);
  }

  const syncRes = syncAllGlobalClientSkills({ homeDir: TMP_HOME });
  assert.equal(syncRes.ok, true);
  for (const target of getGlobalHarnessSkillTargets(TMP_HOME)) {
    for (const slug of expectedDomains) {
      assert.ok(fs.existsSync(path.join(target.skillsDir, 'akatsuki-skill', 'references', 'red-team', `${slug}.md`)));
    }
  }

  for (const slug of expectedDomains) {
    const route = `akatsuki-skill/red-team/${slug}`;
    for (const nonAkatsuki of ['genin', 'anbu', 'jonin', 'kage', 'sannin']) {
      assert.equal(JSON.parse(getSkill(route, nonAkatsuki)).code, 'SKILL_AUTHORIZATION_DENIED');
    }
    const allowed = JSON.parse(getSkill(route, 'akatsuki'));
    assert.ok(allowed.content && allowed.content.includes('Claude-BugHunter'));
  }

  assert.equal(AUDIT_DOMAIN_CATALOG.length, 7);
  for (const id of ['xss', 'sqli', 'ssrf', 'idor', 'api_security', 'cloud_iam', 'methodology']) {
    assert.ok(AUDIT_DOMAIN_CATALOG.some((d: { id: string }) => d.id === id));
  }
  assert.ok(STANDARD_PAYLOAD_LIBRARY.xss.length > 0 && STANDARD_PAYLOAD_LIBRARY.sqli.length > 0);
  assert.ok(STANDARD_PAYLOAD_LIBRARY.api_audit.length > 0 && STANDARD_PAYLOAD_LIBRARY.cloud_iam_indicators.length > 0);
  for (const re of [/XSS/i, /IDOR/i, /API Misconfiguration/i, /Cloud IAM/i]) {
    assert.ok(STANDARD_ATTACK_METHODS.some((m: { name: string }) => re.test(m.name)));
  }

  const cloudDirective = buildReconDirective({
    target: 'localhost:4566',
    task: 'Audit SSRF metadata, IDOR BOLA endpoints, and AWS Cognito RUM IAM role permissions'
  });
  const resolvedIds = resolveAuditDomains(cloudDirective.chunin_task).map((d: { id: string }) => d.id);
  assert.ok(resolvedIds.includes('ssrf') && resolvedIds.includes('idor') && resolvedIds.includes('cloud_iam'));
  assert.ok(cloudDirective.recommended_skill_references.includes('akatsuki-skill/red-team/cloud-iam-audit'));

  assert.equal(runRedTeamWorkflow({ agentName: 'akatsuki', task: 'Audit XSS', target: 'localhost:3000', authorized: false }).status, 'blocked');
  assert.equal(runRedTeamWorkflow({ agentName: 'akatsuki', task: 'Audit SSRF', target: 'https://external-prod.example.com', authorized: true }).status, 'blocked');
  const authRun = runRedTeamWorkflow(
    { agentName: 'akatsuki', task: 'Authorized red-team audit covering XSS, SQLi, SSRF, IDOR, mass assignment, and Cloud IAM', target: 'localhost:3000', authorized: true },
    {
      engine: 'docker',
      runner: () => ({ status: 0, stdout: '/usr/bin/docker', stderr: '' }),
      mockLabStatus: { exists: true, running: false, network_isolated: true, details: 'mocked lab' },
      mockCleanupResult: { cleanup_confirmed: true, engine: 'docker', message: 'mocked cleanup' }
    }
  );
  assert.ok(authRun.status === 'completed' && authRun.gate_decision === 'passed' && authRun.cleanup_confirmed && authRun.recommended_skill_references.length === 7);

  assert.ok(ompManager.deployOmpAgents({ home: TMP_HOME, silent: true }).ok);
  assert.match(fs.readFileSync(path.join(TMP_HOME, '.omp', 'agent', 'agents', 'akatsuki.md'), 'utf8'), /akatsuki-skill\/red-team\/xss-audit/);

  const piAgentsDir = path.join(TMP_HOME, '.pi', 'agent', 'agents');
  const piWritten = piManager.deployPiAgentProfiles(piAgentsDir, { silent: true });
  assert.ok(Array.isArray(piWritten) && piWritten.includes('akatsuki'));
  assert.match(fs.readFileSync(path.join(piAgentsDir, 'akatsuki.md'), 'utf8'), /akatsuki-skill\/red-team\/cloud-iam-audit/);

  const selfAudit = auditErrorSuppression(ROOT, {
    changedFiles: ['src/workflow/akatsuki/recon.ts', 'src/workflow/akatsuki/tool_registry.ts']
  });
  assert.deepEqual(selfAudit.findings, [], `Zero-Hidden-Errors findings: ${JSON.stringify(selfAudit.findings)}`);
  console.log('  ✓ Claude-BugHunter references, harness sync, workflows, and Zero-Hidden-Errors audit passed');
}

function run(): void {
  console.log('Running test_akatsuki_init_surface merged suite...');
  try {
    runAkatsukiInitSuite();
    runClaudeBughunterIntegration();
    console.log('\nAll test_akatsuki_init_surface assertions passed cleanly!');
  } finally {
    for (const [k, v] of Object.entries(ORIG_ENV)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSyncWithRetry(TMP_HOME, { recursive: true, force: true });
  }
}

run();
