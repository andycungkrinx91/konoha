'use strict';

/**
 * Merged Cluster 6 suite: Akatsuki red/blue mode & lab templates, root/suffix
 * red-skill name authorization, and curated tool/blue-team/red-team reference parity.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ORIG_HOME = os.homedir();
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-akatsuki-policy-'));
const ORIG_ENV = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  KONOHA_HOME: process.env.KONOHA_HOME,
  KONOHA_DB_PATH: process.env.KONOHA_DB_PATH,
  KONOHA_LAB_DB_ROOT: process.env.KONOHA_LAB_DB_ROOT
};
process.env.HOME = TMP_ROOT;
process.env.USERPROFILE = TMP_ROOT;
process.env.KONOHA_HOME = path.join(TMP_ROOT, '.konoha');
process.env.KONOHA_DB_PATH = path.join(TMP_ROOT, 'konoha.db');
process.env.KONOHA_LAB_DB_ROOT = path.join(TMP_ROOT, 'akatsuki-lab');

const ROOT = path.resolve(__dirname, '..');
const dbModule = require('../dist/src/db');
const authz = require('@konoha/domain');
const toolDispatch = require('../dist/src/mcp/tool_dispatch');
const { getSkill, useSkills } = require('../dist/src/mcp/skills_retrieval');
const { findSkill } = require('../dist/src/mcp/skills_search');
const {
  setAkatsukiMode,
  getAkatsukiMode,
  getAkatsukiEnv,
  setAkatsukiEnv
} = require('../dist/src/workflow/akatsuki/config');
const { provisionLab, stopLab } = require('../dist/src/workflow/akatsuki/lab');
const { CURATED_TOOL_REGISTRY } = require('../dist/src/workflow/akatsuki/tool_profiles');

function testAkatsukiModeAndTemplates(): void {
  console.log('\n=== 1. Akatsuki Mode, Lab Templates & Authz Gate ===');
  const tmpConfig = path.join(TMP_ROOT, `akatsuki_cfg_${Date.now()}.json`);
  const origCfgEnv = process.env.KONOHA_AKATSUKI_CONFIG;
  process.env.KONOHA_AKATSUKI_CONFIG = tmpConfig;

  try {
    assert.strictEqual(getAkatsukiMode(), 'blue');
    assert.strictEqual(getAkatsukiEnv(), 'docker');
    setAkatsukiMode('red');
    assert.strictEqual(getAkatsukiMode(), 'red');
    setAkatsukiMode('blue');
    assert.strictEqual(getAkatsukiMode(), 'blue');
    setAkatsukiEnv('lxc');
    assert.strictEqual(getAkatsukiEnv(), 'lxc');
    setAkatsukiEnv('docker');
    assert.strictEqual(getAkatsukiEnv(), 'docker');
    setAkatsukiMode('lxc');
    assert.strictEqual(getAkatsukiEnv(), 'lxc');
    setAkatsukiMode('docker');
    assert.strictEqual(getAkatsukiEnv(), 'docker');
    assert.throws(() => setAkatsukiMode('invalid_mode'), /Invalid Akatsuki mode/);

    for (const rel of [
      'src/templates/akatsuki_lab/lxc/lab.conf',
      'src/templates/akatsuki_lab/lxc/setup.sh',
      'src/templates/akatsuki_lab/lxc/teardown.sh',
      'src/templates/akatsuki_lab/docker/Dockerfile',
      'src/templates/akatsuki_lab/docker/setup.sh',
      'src/templates/akatsuki_lab/docker/teardown.sh'
    ]) {
      assert.ok(fs.existsSync(path.join(ROOT, rel)), `Template missing: ${rel}`);
    }

    const dockerContent = fs.readFileSync(path.join(ROOT, 'src/templates/akatsuki_lab/docker/Dockerfile'), 'utf8');
    for (const tool of [
      'metasploit-framework', 'burpsuite', 'nmap', 'tshark', 'sqlmap', 'nikto', 'whatweb',
      'feroxbuster', 'wpscan', 'testssl.sh', 'zaproxy', 'trivy', 'droopescan',
      'nuclei', 'httpx', 'katana', 'ffuf'
    ]) {
      assert.ok(dockerContent.includes(tool), `Dockerfile must register tool: ${tool}`);
    }

    const provMock = provisionLab('akatsuki-lab', 'lxc', {
      mockProvisionResult: { ok: true, status: 'provisioned', lab_name: 'akatsuki-lab', engine: 'lxc' }
    });
    assert.strictEqual(provMock.ok, true);
    assert.strictEqual(provMock.lab_name, 'akatsuki-lab');

    const stopMock = stopLab('akatsuki-lab', 'lxc', {
      mockStopResult: { ok: true, status: 'stopped', lab_name: 'akatsuki-lab', engine: 'lxc' }
    });
    assert.strictEqual(stopMock.ok, true);
    assert.strictEqual(stopMock.status, 'stopped');

    assert.strictEqual(JSON.parse(getSkill('akatsuki-skill', 'genin')).code, 'SKILL_AUTHORIZATION_DENIED');
    assert.strictEqual(JSON.parse(findSkill('pentest-osint-recon', 5, 'jonin')).code, 'SKILL_AUTHORIZATION_DENIED');
    const allowed = JSON.parse(getSkill('akatsuki-skill', 'akatsuki'));
    assert.ok(!allowed.error || !allowed.error.includes('Access restricted'), 'Akatsuki must be permitted akatsuki-skill');
    console.log('  ✓ mode, templates, lab mock lifecycle, and red gate verified');
  } finally {
    if (origCfgEnv === undefined) delete process.env.KONOHA_AKATSUKI_CONFIG;
    else process.env.KONOHA_AKATSUKI_CONFIG = origCfgEnv;
  }
}

function testAkatsukiRedRootNames(): void {
  console.log('\n=== 2. Akatsuki Red Root-Name & Alias Authorization ===');
  const skillsRoot = path.join(TMP_ROOT, '.agents', 'skills');
  const secretMarker = 'RED_ROOT_NAME_SECRET_BODY';
  const redSkill = 'akatsuki-skill';
  const redNameForms = [
    redSkill,
    `${redSkill}/abusing-dpapi-for-credential-access`,
    `${redSkill}@global-omp`,
    `${redSkill}@proj-2d06f9de96c6`,
    `${redSkill}-fixture`
  ];

  const writeSkillDir = (name: string, body: string): string => {
    const dir = path.join(skillsRoot, name);
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'SKILL.md');
    fs.writeFileSync(file, body, 'utf8');
    return file;
  };
  const upsertSkill = (row: { name: string; skill_name: string; tags: string; content: string; file_path: string }) => {
    const conn = dbModule.getConnection();
    try {
      dbModule.setupSchema(conn);
      conn.prepare(
        'INSERT OR REPLACE INTO skills (name, skill_name, type, tags, content, byte_size, line_count, file_path) VALUES (?,?,?,?,?,?,?,?)'
      ).run(row.name, row.skill_name, 'skill', row.tags, row.content, row.content.length, row.content.split('\n').length, row.file_path);
    } finally {
      conn.close();
    }
  };

  for (const name of redNameForms) {
    const res = authz.classifySkill(name);
    assert.strictEqual(res.red, true, `${name} must classify red`);
    assert.strictEqual(res.requires_lab, true, `${name} must require lab`);

    const surfaces: Record<string, string> = {
      getSkill: getSkill(name, 'kage'),
      useSkills: useSkills(name, 'kage'),
      findSkill: findSkill(name, { agentName: 'kage' }),
      dispatch: toolDispatch.executeToolSync('get_skill', { name, agent: 'kage' })
    };
    for (const [surface, raw] of Object.entries(surfaces)) {
      assert.ok(raw.includes('SKILL_AUTHORIZATION_DENIED'), `${surface} must deny ${name}`);
      assert.ok(!raw.includes(secretMarker), `${surface} must not leak ${name}`);
    }
    assert.strictEqual(JSON.parse(getSkill(name, null)).code, 'SKILL_AUTHORIZATION_DENIED', name);
  }

  const redBody = `# red\n\n${secretMarker}\n`;
  const redFile = writeSkillDir('red-seed', redBody);
  for (const name of redNameForms) {
    upsertSkill({ name, skill_name: redSkill, tags: 'red-team,pentest', content: redBody, file_path: redFile });
    assert.ok(getSkill(name, 'akatsuki', { tokenBudget: 50 }).includes(secretMarker), `akatsuki must receive ${name}`);
  }

  const aliasFile = writeSkillDir('ops-helper', secretMarker);
  upsertSkill({ name: 'ops-helper', skill_name: redSkill, tags: 'ops,helper', content: secretMarker, file_path: aliasFile });
  for (const raw of [getSkill('ops-helper', 'kage'), useSkills('ops-helper', 'kage')]) {
    assert.ok(raw.includes('SKILL_AUTHORIZATION_DENIED') && !raw.includes(secretMarker));
  }
  assert.ok(getSkill('ops-helper', 'akatsuki').includes(secretMarker));

  const blueFile = writeSkillDir('anbu-skill', 'BACKEND_BLUE_BODY');
  upsertSkill({ name: 'anbu-skill@proj-deadbeef', skill_name: 'anbu-skill', tags: 'backend,devops', content: 'BACKEND_BLUE_BODY', file_path: blueFile });
  const blueRaw = getSkill('anbu-skill@proj-deadbeef', 'kage');
  assert.ok(blueRaw.includes('BACKEND_BLUE_BODY') && !blueRaw.includes('SKILL_AUTHORIZATION_DENIED'));
  console.log('  ✓ red root/suffix/alias authorization verified across surfaces');
}

function testAkatsukiSkillReferences(): void {
  console.log('\n=== 3. Akatsuki Curated Tool, Reference & Mirror Parity ===');
  const canonicalDir = path.join(ROOT, 'src', 'templates', 'skills', 'akatsuki-skill');
  const canonicalSkillMd = path.join(canonicalDir, 'SKILL.md');
  const toolsDir = path.join(canonicalDir, 'references', 'tools');
  const blueDir = path.join(canonicalDir, 'references', 'blue-team');
  const redDir = path.join(canonicalDir, 'references', 'red-team');

  assert.ok(fs.existsSync(canonicalSkillMd) && fs.existsSync(toolsDir) && fs.existsSync(blueDir) && fs.existsSync(redDir));
  const registryToolIds = new Set<string>(Object.keys(CURATED_TOOL_REGISTRY));
  const toolRefIds = new Set<string>(
    fs.readdirSync(toolsDir).filter((f: string) => f.endsWith('.md')).map((f: string) => f.replace(/\.md$/, ''))
  );
  for (const toolId of registryToolIds) assert.ok(toolRefIds.has(toolId), `Missing tools/${toolId}.md`);
  for (const refId of toolRefIds) assert.ok(registryToolIds.has(refId), `Orphan tools/${refId}.md`);

  const expectedBlue = [
    'sast-static-analysis.md', 'secret-leakage-audit.md', 'dependency-cve-audit.md',
    'skill-guardian-perimeter.md', 'config-hardening.md', 'security-final-gate.md'
  ];
  const expectedRed = [
    'xss-audit.md', 'sqli-audit.md', 'ssrf-audit.md', 'idor-audit.md',
    'api-security-audit.md', 'cloud-iam-audit.md', 'bug-hunting-methodology.md'
  ];
  for (const f of expectedBlue) assert.ok(fs.existsSync(path.join(blueDir, f)), `Missing blue-team/${f}`);
  for (const f of expectedRed) assert.ok(fs.existsSync(path.join(redDir, f)), `Missing red-team/${f}`);

  const skillMdContent = fs.readFileSync(canonicalSkillMd, 'utf8');
  for (const toolId of registryToolIds) assert.ok(skillMdContent.includes(`akatsuki-skill/tools/${toolId}`), `Missing route tools/${toolId}`);
  for (const f of expectedBlue) assert.ok(skillMdContent.includes(`akatsuki-skill/blue-team/${f.replace(/\.md$/, '')}`));
  for (const f of expectedRed) assert.ok(skillMdContent.includes(`akatsuki-skill/red-team/${f.replace(/\.md$/, '')}`));

  const getAllFiles = (dir: string): string[] => {
    const results: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) results.push(...getAllFiles(full));
      else if (entry.isFile()) results.push(full);
    }
    return results;
  };
  const canonicalFiles = getAllFiles(canonicalDir);
  const mirrorTrees = [
    path.join(ORIG_HOME, '.agents', 'skills', 'akatsuki-skill'),
    path.join(ORIG_HOME, '.cursor', 'skills', 'akatsuki-skill'),
    path.join(ORIG_HOME, '.gemini', 'skills', 'akatsuki-skill'),
    path.join(ORIG_HOME, '.commandcode', 'skills', 'akatsuki-skill'),
    path.join(ORIG_HOME, '.claude', 'skills', 'akatsuki-skill'),
    path.join(ORIG_HOME, '.omp', 'agent', 'skills', 'akatsuki-skill')
  ];
  for (const mirrorDir of mirrorTrees) {
    if (!fs.existsSync(mirrorDir)) continue;
    for (const canFile of canonicalFiles) {
      const relFile = path.relative(canonicalDir, canFile);
      const mirrorFile = path.join(mirrorDir, relFile);
      assert.ok(fs.existsSync(mirrorFile), `Mirror missing ${relFile}`);
      assert.ok(fs.readFileSync(canFile).equals(fs.readFileSync(mirrorFile)), `Mirror drift at ${relFile}`);
    }
  }
  console.log(`  ✓ 1:1 tool registry (${registryToolIds.size}), 6 blue, 7 red references & mirrors verified`);
}

function run(): void {
  console.log('Running test_akatsuki_policy merged suite...');
  try {
    testAkatsukiModeAndTemplates();
    testAkatsukiRedRootNames();
    testAkatsukiSkillReferences();
    console.log('\nAll test_akatsuki_policy assertions passed cleanly!');
  } finally {
    for (const [k, v] of Object.entries(ORIG_ENV)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSyncWithRetry(TMP_ROOT, { recursive: true, force: true });
  }
}

run();
