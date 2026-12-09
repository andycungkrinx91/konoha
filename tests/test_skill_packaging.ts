#!/usr/bin/env node
'use strict';

/**
 * Merged Cluster 2 suite: skill package manifests, node_modules resolution & provenance,
 * `konoha skill embed/unembed` CLI persistence, Node >= 24 env compatibility, and registry validation.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { rmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

const ROOT = path.resolve(__dirname, '..');

function runSkillPackageManifest(): void {
  console.log('\n=== 1. Skill Package Manifest Verification ===');
  const { readSkillPackage, SCOPE, NAME_PREFIX } = require('@konoha/domain');
  const packagesDir = path.join(ROOT, 'packages', 'skills');
  assert.ok(fs.existsSync(packagesDir), 'packages/skills must exist');

  const packageDirs = fs.readdirSync(packagesDir, { withFileTypes: true })
    .filter((e: { isDirectory: () => boolean }) => e.isDirectory())
    .map((e: { name: string }) => path.join(packagesDir, e.name));
  assert.ok(packageDirs.length > 0, 'at least one skill package must ship');

  for (const packageDir of packageDirs) {
    const manifestPath = path.join(packageDir, 'package.json');
    assert.ok(fs.existsSync(manifestPath), `${path.basename(packageDir)} must carry a package.json`);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

    assert.strictEqual(manifest.konoha && manifest.konoha.skill, true, `${manifest.name}: package.json must declare konoha.skill = true`);
    assert.ok(typeof manifest.konoha.canonicalName === 'string' && manifest.konoha.canonicalName.trim(), `${manifest.name}: konoha.canonicalName must be non-empty`);
    assert.ok(manifest.name.startsWith(`${SCOPE}/${NAME_PREFIX}`), `${manifest.name}: must live under ${SCOPE}/${NAME_PREFIX}*`);
    assert.ok(Array.isArray(manifest.files) && manifest.files.includes('skills/'), `${manifest.name}: files list must include skills/`);

    const resolved = readSkillPackage(packageDir);
    assert.ok(!resolved.skipped, `${manifest.name}: ${resolved.skipped}`);
    assert.strictEqual(resolved.canonicalName, manifest.konoha.canonicalName);
    assert.ok(fs.existsSync(path.join(resolved.skillsDir, resolved.canonicalName, 'SKILL.md')));
    assert.strictEqual(resolved.provenance, `pkg:${manifest.name}@${manifest.version}`);

    const skillMd = fs.readFileSync(path.join(resolved.skillsDir, resolved.canonicalName, 'SKILL.md'), 'utf8');
    const nameMatch = /^name:\s*(\S+)/m.exec(skillMd);
    assert.ok(nameMatch && nameMatch[1] === resolved.canonicalName, `${manifest.name}: SKILL.md frontmatter name must match canonicalName`);
    console.log(`  ✓ ${manifest.name}@${manifest.version} → ${resolved.canonicalName}`);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_pkg_manifest_'));
  try {
    const brokenDir = path.join(tmp, 'skill-broken');
    fs.mkdirSync(path.join(brokenDir, 'skills', 'broken'), { recursive: true });
    fs.writeFileSync(path.join(brokenDir, 'package.json'), JSON.stringify({ name: '@konoha/skill-broken', version: '1.0.0', konoha: { skill: true } }));
    fs.writeFileSync(path.join(brokenDir, 'skills', 'broken', 'SKILL.md'), '---\nname: broken\n---\n');
    const broken = readSkillPackage(brokenDir);
    assert.ok(broken.skipped && /canonicalName/.test(broken.skipped), `Refusal must name canonicalName, got: ${broken.skipped}`);

    const missingDir = path.join(tmp, 'skill-missing');
    fs.mkdirSync(path.join(missingDir, 'skills'), { recursive: true });
    fs.writeFileSync(path.join(missingDir, 'package.json'), JSON.stringify({ name: '@konoha/skill-missing', version: '1.0.0', konoha: { skill: true, canonicalName: 'missing' } }));
    const missing = readSkillPackage(missingDir);
    assert.ok(missing.skipped && /SKILL\.md/.test(missing.skipped), `Missing SKILL.md must be skipped, got: ${missing.skipped}`);

    const plainDir = path.join(tmp, 'plain');
    fs.mkdirSync(plainDir, { recursive: true });
    fs.writeFileSync(path.join(plainDir, 'package.json'), JSON.stringify({ name: 'plain', version: '1.0.0' }));
    const plain = readSkillPackage(plainDir);
    assert.ok(plain.skipped && /not a konoha skill package/.test(plain.skipped), `Plain package must be refused, got: ${plain.skipped}`);
  } finally {
    rmSyncWithRetry(tmp, { recursive: true, force: true, maxRetries: 10 });
  }
}

function writeSkillPkgFixture(
  nodeModules: string,
  name: string,
  { canonicalName, version = '1.0.0', skillBody, omitCanonical = false }: { canonicalName?: string | null; version?: string; skillBody?: string; omitCanonical?: boolean }
): string {
  const packageDir = path.join(nodeModules, ...name.split('/'));
  fs.mkdirSync(packageDir, { recursive: true });
  const konoha: { skill: boolean; canonicalName?: string | null } = { skill: true };
  if (!omitCanonical) konoha.canonicalName = canonicalName;
  fs.writeFileSync(path.join(packageDir, 'package.json'), JSON.stringify({ name, version, files: ['skills/'], konoha }));
  if (canonicalName) {
    const skillDir = path.join(packageDir, 'skills', canonicalName);
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), skillBody || `---\nname: ${canonicalName}\n---\n\n# ${canonicalName}\n`);
  }
  return packageDir;
}

function runSkillPackageResolution(): void {
  console.log('\n=== 2. Skill Package Resolution & Provenance ===');
  const { resolveSkillPackages, getSkillPackageDirs, classifySkillSourceProvenance } = require('@konoha/domain');
  const skillManager = require('../dist/src/skill_manager');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_pkg_resolve_'));
  const nodeModules = path.join(root, 'node_modules');

  try {
    writeSkillPkgFixture(nodeModules, '@konoha/skill-alpha', { canonicalName: 'alpha' });
    writeSkillPkgFixture(nodeModules, '@konoha/skill-beta', { canonicalName: 'beta', version: '2.3.4' });
    writeSkillPkgFixture(nodeModules, '@konoha/skill-broken', { canonicalName: null, omitCanonical: true });
    fs.mkdirSync(path.join(nodeModules, 'some-other-lib'), { recursive: true });
    fs.writeFileSync(path.join(nodeModules, 'some-other-lib', 'package.json'), JSON.stringify({ name: 'some-other-lib', version: '1.0.0' }));

    const { packages, skipped } = resolveSkillPackages({ roots: [root] });
    const names = packages.map((p: { name: string }) => p.name).sort();
    assert.deepStrictEqual(names, ['@konoha/skill-alpha', '@konoha/skill-beta']);
    assert.ok(skipped.some((s: string) => /canonicalName/.test(s)), 'Malformed package must be reported');

    const beta = packages.find((p: { name: string }) => p.name === '@konoha/skill-beta');
    assert.strictEqual(beta.provenance, 'pkg:@konoha/skill-beta@2.3.4');
    assert.ok(fs.existsSync(path.join(beta.skillsDir, 'beta', 'SKILL.md')));
    const dirs = getSkillPackageDirs({ roots: [root] });
    assert.strictEqual(dirs.length, 2);
    assert.ok(dirs.every((d: string) => d.includes('node_modules')));

    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'consumer', version: '1.0.0', optionalDependencies: { '@konoha/skill-absent': '^1.0.0' } }));
    assert.strictEqual(resolveSkillPackages({ roots: [root] }).packages.length, 2);

    const scanDirs = skillManager.getSkillsScanDirs();
    assert.strictEqual(scanDirs.filter((d: string) => d.includes('node_modules')).length, 0);
    assert.ok(scanDirs.length > 0);

    const prov = classifySkillSourceProvenance(beta.skillsDir);
    assert.strictEqual(prov.scope, 'package');
    assert.strictEqual(prov.packageName, '@konoha/skill-beta');
    assert.strictEqual(prov.packageTag, 'pkg:@konoha/skill-beta@2.3.4');
    const mirrorProv = classifySkillSourceProvenance(path.join(os.homedir(), '.agents', 'skills'));
    assert.notStrictEqual(mirrorProv.scope, 'package');
    console.log(`  ✓ resolved ${packages.length} package(s), skipped ${skipped.length} malformed`);
  } finally {
    rmSyncWithRetry(root, { recursive: true, force: true, maxRetries: 10 });
  }
}

function stripAnsi(str: string): string {
  return str.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');
}

function runSkillEmbedCli(): void {
  console.log('\n=== 3. Skill Embed & Unembed CLI ===');
  const agentManager = require('../dist/src/agent_manager');
  const cliPath = path.join(ROOT, 'dist', 'bin', 'cli.js');
  const cleanupTestEmbeds = () => {
    agentManager.unembedSkill('anbu', 'test-helm-skill-unit');
    agentManager.unembedSkill('anbu', 'test-cli-skill');
    agentManager.unembedSkill('anbu', 'test-alias-skill');
  };

  cleanupTestEmbeds();
  try {
    const testSkillName = 'test-helm-skill-unit';
    assert.strictEqual(agentManager.embedSkill('anbu', testSkillName), true);
    assert.ok(agentManager.loadAgents(true).find((a: { name: string }) => a.name === 'anbu')?.skills.includes(testSkillName));
    assert.strictEqual(agentManager.embedSkill('anbu', testSkillName), false);
    assert.strictEqual(agentManager.unembedSkill('anbu', testSkillName), true);
    assert.ok(!agentManager.loadAgents(true).find((a: { name: string }) => a.name === 'anbu')?.skills.includes(testSkillName));

    const cliEmbed = spawnSync(process.execPath, [cliPath, 'skill', 'test-cli-skill', 'embed', 'anbu'], { encoding: 'utf8' });
    assert.strictEqual(cliEmbed.status, 0, `CLI embed failed: ${cliEmbed.stderr}`);
    assert.ok(stripAnsi(cliEmbed.stdout).includes('Successfully embedded skill "test-cli-skill" into @anbu'));
    assert.ok(agentManager.loadAgents(true).find((a: { name: string }) => a.name === 'anbu').skills.includes('test-cli-skill'));

    const cliUnembed = spawnSync(process.execPath, [cliPath, 'skill', 'test-cli-skill', 'unembed', 'anbu'], { encoding: 'utf8' });
    assert.strictEqual(cliUnembed.status, 0, `CLI unembed failed: ${cliUnembed.stderr}`);
    assert.ok(stripAnsi(cliUnembed.stdout).includes('Successfully removed skill "test-cli-skill" from @anbu'));
    assert.ok(!agentManager.loadAgents(true).find((a: { name: string }) => a.name === 'anbu').skills.includes('test-cli-skill'));

    const cliAliasEmbed = spawnSync(process.execPath, [cliPath, 'skill', 'embed', 'test-alias-skill', 'anbu'], { encoding: 'utf8' });
    assert.strictEqual(cliAliasEmbed.status, 0, `CLI alias embed failed: ${cliAliasEmbed.stderr}`);
    assert.ok(stripAnsi(cliAliasEmbed.stdout).includes('Successfully embedded skill "test-alias-skill" into @anbu'));
    assert.ok(agentManager.loadAgents(true).find((a: { name: string }) => a.name === 'anbu').skills.includes('test-alias-skill'));

    const cliAliasUnembed = spawnSync(process.execPath, [cliPath, 'skill', 'unembed', 'test-alias-skill', 'anbu'], { encoding: 'utf8' });
    assert.strictEqual(cliAliasUnembed.status, 0, `CLI alias unembed failed: ${cliAliasUnembed.stderr}`);
    assert.ok(stripAnsi(cliAliasUnembed.stdout).includes('Successfully removed skill "test-alias-skill" from @anbu'));
    assert.ok(!agentManager.loadAgents(true).find((a: { name: string }) => a.name === 'anbu').skills.includes('test-alias-skill'));

    const nonInteractiveRun = spawnSync(process.execPath, [cliPath, 'agent', 'skill', 'anbu'], { input: '', encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
    assert.strictEqual(nonInteractiveRun.status, 0);
    const nonIntOut = stripAnsi(nonInteractiveRun.stdout);
    assert.ok(nonIntOut.includes('Skills Status for @anbu') && nonIntOut.includes('Tip: Run interactively in a TTY'));

    const helpRun = spawnSync(process.execPath, [cliPath, 'skill', '--help'], { encoding: 'utf8' });
    assert.strictEqual(helpRun.status, 0);
    const helpOut = stripAnsi(helpRun.stdout);
    assert.ok(helpOut.includes('embed <agent>') && helpOut.includes('unembed <agent>'));
    console.log('  ✓ agentManager and CLI embed/unembed tests passed');
  } finally {
    cleanupTestEmbeds();
  }
}

function runSkillsNodeCompat(): void {
  console.log('\n=== 4. Skills Node Version Compatibility ===');
  const deployUtils = require('../dist/src/deploy_utils');

  assert.deepStrictEqual(deployUtils.parseNodeVersion('v16.20.2'), { major: 16, minor: 20, patch: 2 });
  assert.deepStrictEqual(deployUtils.parseNodeVersion('18.12.0'), { major: 18, minor: 12, patch: 0 });
  assert.deepStrictEqual(deployUtils.parseNodeVersion('v26.5.1'), { major: 26, minor: 5, patch: 1 });
  assert.strictEqual(deployUtils.parseNodeVersion('invalid'), null);

  for (const [ver, ok] of [['16.20.2', false], ['v14.21.3', false], ['18.11.0', false], ['18.12.0', false], ['20.11.1', false], ['22.13.0', false], ['24.0.0', true], ['v24.11.0', true], ['v26.5.1', true]] as const) {
    assert.strictEqual(deployUtils.isNodeVersionCompatible(ver), ok, `Expected ${ver} -> ${ok}`);
  }

  const resolvedNode = deployUtils.resolveCompatibleNode();
  assert.ok(resolvedNode && fs.existsSync(resolvedNode), `Resolved node must exist: ${resolvedNode}`);
  const check = spawnSync(resolvedNode, ['-v'], { encoding: 'utf8' });
  assert.strictEqual(check.status, 0);
  assert.ok(deployUtils.isNodeVersionCompatible(check.stdout.trim()), `Node ${check.stdout.trim()} must be >= 24.0.0`);

  const nvmDir = process.env.NVM_DIR || path.join(os.homedir(), '.nvm');
  const nvmNodeVersions = path.join(nvmDir, 'versions', 'node');
  let simulatedOldNodeDir: string | null = null;
  if (fs.existsSync(nvmNodeVersions)) {
    const entries = fs.readdirSync(nvmNodeVersions)
      .map((name: string) => ({ name, ver: deployUtils.parseNodeVersion(name) }))
      .filter((item: { ver: unknown }) => item.ver && !deployUtils.isNodeVersionCompatible(item.ver))
      .sort((a: { ver: { major: number } }, b: { ver: { major: number } }) => a.ver.major - b.ver.major);
    if (entries.length > 0) simulatedOldNodeDir = path.join(nvmNodeVersions, entries[0].name, 'bin');
  }

  let tempFixtureDir: string | null = null;
  if (!simulatedOldNodeDir || !fs.existsSync(simulatedOldNodeDir)) {
    tempFixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-node-test-'));
    simulatedOldNodeDir = tempFixtureDir;
  }

  try {
    const baseEnv = { PATH: `${simulatedOldNodeDir}${path.delimiter}${process.env.PATH || ''}`, USER: process.env.USER || 'test' };
    const { env: childEnv, nodePath, nodeBinDir } = deployUtils.resolveCompatibleNodeEnv(baseEnv);
    assert.ok(nodePath && nodeBinDir && childEnv.PATH.startsWith(nodeBinDir));
    assert.ok(childEnv.PATH.indexOf(nodeBinDir) < childEnv.PATH.indexOf(simulatedOldNodeDir));

    const isWin = process.platform === 'win32';
    const pnpmRes = spawnSync(isWin ? 'pnpm.cmd' : 'pnpm', ['-v'], { env: childEnv, encoding: 'utf8', shell: isWin });
    if (pnpmRes.status === 0) assert.ok(!pnpmRes.stderr.includes('requires at least Node.js v24'));
    const npxRes = spawnSync(isWin ? 'npx.cmd' : 'npx', ['--version'], { env: childEnv, encoding: 'utf8', shell: isWin });
    if (npxRes.status === 0) assert.ok(npxRes.stdout.trim().length > 0);
    console.log('  ✓ Node >= 24 path selection verified');
  } finally {
    if (tempFixtureDir && fs.existsSync(tempFixtureDir)) {
      rmSyncWithRetry(tempFixtureDir, { recursive: true, force: true, maxRetries: 10 });
    }
  }
}

async function runSkillsRegistryAndInstall(): Promise<void> {
  console.log('\n=== 5. Skills Registry Validation & Install Provenance ===');
  const skillManager = require('../dist/src/skill_manager');
  for (const fn of ['searchRegistry', 'addSkill', 'addSkillDirect', 'validateInputs']) {
    assert.strictEqual(typeof skillManager[fn], 'function', `skillManager.${fn} must be exported`);
  }
  assert.doesNotThrow(() => skillManager.validateInputs('file:///tmp/local-skill-repo', 'my-local-skill'));
  assert.doesNotThrow(() => skillManager.validateInputs('https://github.com/example/skill', 'valid-skill-name'));
  assert.doesNotThrow(() => skillManager.validateInputs('git@github.com:example/skill.git', 'git-ssh-skill'));
  assert.throws(() => skillManager.validateInputs('ftp://example.com/skill', 'ftp-skill'), /Invalid repository URL/);
  assert.throws(() => skillManager.validateInputs('file:///tmp/repo', '../traversal-skill'), /Invalid skill name/);
  assert.throws(() => skillManager.validateInputs('file:///tmp/repo', 'nested/slash/skill'), /Invalid skill name/);

  try {
    const results = await skillManager.searchRegistry('docker');
    assert.ok(Array.isArray(results), 'searchRegistry should return an array');
    if (results.length > 0) assert.ok(results[0].skillId || results[0].name);
  } catch (err) {
    const code = (err as { code?: string | number }).code;
    const msg = err instanceof Error ? err.message : String(err);
    if (code !== 'ETIMEDOUT' && code !== 'ENOTFOUND' && !msg.includes('skills.sh')) throw err;
  }

  assert.strictEqual(typeof require('@konoha/kernel').backfillAllEmbeddings, 'function');
  const { classifySkillSourceProvenance } = require('@konoha/domain');
  const probeTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_pkg_probe_'));
  try {
    const fakePkgSkills = path.join(probeTmp, 'node_modules', '@konoha', 'skill-probe', 'skills');
    fs.mkdirSync(fakePkgSkills, { recursive: true });
    fs.writeFileSync(path.join(fakePkgSkills, '..', 'package.json'), JSON.stringify({ name: '@konoha/skill-probe', version: '4.5.6', konoha: { skill: true, canonicalName: 'probe' } }));
    const prov = classifySkillSourceProvenance(fakePkgSkills);
    assert.strictEqual(prov.scope, 'package');
    assert.strictEqual(prov.packageTag, 'pkg:@konoha/skill-probe@4.5.6');
    console.log('  ✓ Registry inputs, embeddings export, and package provenance verified');
  } finally {
    rmSyncWithRetry(probeTmp, { recursive: true, force: true, maxRetries: 10 });
  }
}

async function run(): Promise<void> {
  console.log('Running test_skill_packaging merged suite...');
  runSkillPackageManifest();
  runSkillPackageResolution();
  runSkillEmbedCli();
  runSkillsNodeCompat();
  await runSkillsRegistryAndInstall();
  console.log('\nAll test_skill_packaging tests passed cleanly!');
}

if (require.main === module) {
  run().catch((err) => {
    console.error(err && err.stack ? err.stack : err);
    process.exit(1);
  });
}

module.exports = { run };
