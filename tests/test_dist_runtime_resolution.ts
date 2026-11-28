#!/usr/bin/env node
'use strict';

/**
 * Verifies that compiled `dist/` modules resolve templates, skill registries,
 * tool manifests, and 3D scene builders reliably when invoked from a working
 * directory outside the repository and with an isolated HOME, plus safety paths.
 */

const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function runOutsideRepo(script, extraEnv = {}) {
  const outsideCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-outside-cwd-'));
  const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-iso-home-'));
  try {
    const res = spawnSync(process.execPath, ['-e', script], {
      cwd: outsideCwd,
      env: {
        ...process.env,
        HOME: isolatedHome,
        USERPROFILE: isolatedHome,
        KONOHA_HOME: path.join(isolatedHome, '.konoha'),
        KONOHA_SEMANTIC_SEARCH: '0',
        ...extraEnv
      },
      encoding: 'utf8',
      timeout: 30000
    });
    assert.strictEqual(
      res.status,
      0,
      `Outside-repo dist probe failed (exit ${res.status}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`
    );
    return JSON.parse(res.stdout.trim());
  } finally {
    fs.rmSync(outsideCwd, { recursive: true, force: true });
    fs.rmSync(isolatedHome, { recursive: true, force: true });
  }
}

function testDistMigrateSeedAgents() {
  const result = runOutsideRepo(`
    const fs = require('node:fs');
    const path = require('node:path');
    const helpers = require(${JSON.stringify(path.join(ROOT, 'dist', 'src', 'migrate_helpers'))});
    const Database = require(${JSON.stringify(path.join(ROOT, 'dist', 'src', 'sqlite_driver'))});

    const db = new Database(':memory:');
    db.exec(\`
      CREATE TABLE agents (
        name TEXT PRIMARY KEY, icon TEXT, title TEXT, purpose TEXT, skills TEXT,
        delegate_when TEXT, constraints_text TEXT, workflow TEXT, description TEXT,
        instructions TEXT, delegation_keywords TEXT, enable_mcp_tools INTEGER,
        model_tier TEXT
      );
    \`);

    const logs = [];
    helpers.seedAgents(db, (m) => logs.push(String(m)));
    const firstCount = db.prepare('SELECT COUNT(*) AS c FROM agents').get().c;
    db.prepare("UPDATE agents SET model_tier = 'CustomTier' WHERE name = 'sannin'").run();
    helpers.seedAgents(db, () => {});
    const sannin = db.prepare("SELECT model_tier, title FROM agents WHERE name = 'sannin'").get();
    db.close();

    // Missing-template error branch must log without throwing when no agents.yaml exists.
    const origExists = fs.existsSync;
    const missLogs = [];
    fs.existsSync = (p) => String(p).endsWith('agents.yaml') ? false : origExists.call(fs, p);
    try {
      helpers.seedAgents(null, (m) => missLogs.push(String(m)));
    } finally {
      fs.existsSync = origExists;
    }

    console.log(JSON.stringify({ logs, firstCount, sannin, missLogs }));
  `);

  assert.ok(result.firstCount >= 9, `Expected >= 9 seeded agents, got ${result.firstCount}`);
  assert.ok(result.logs.some((l) => /Seeded \d+ agents/.test(l)), 'seedAgents must log seeded count');
  assert.strictEqual(result.sannin.model_tier, 'CustomTier', 'reseeding must preserve user model_tier');
  assert.ok(result.sannin.title, 'reseeding must populate title from template');
  assert.ok(
    result.missLogs.some((l) => l.includes('Agent template not found')),
    'missing agents.yaml must log safe error without crashing'
  );
  console.log('  ok   dist/migrate_helpers.seedAgents resolves agents.yaml outside repo and handles missing template safely');
}

function testDistCanonicalSkillsEmbeddedRefs() {
  const result = runOutsideRepo(`
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const cs = require(${JSON.stringify(path.join(ROOT, 'dist', 'src', 'canonical_skills'))});

    const refs = cs.getEmbeddedReferenceSkills();
    const pruneRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-dist-prune-'));
    try {
      fs.mkdirSync(path.join(pruneRoot, 'anbu-skill'), { recursive: true });
      fs.mkdirSync(path.join(pruneRoot, 'helm-chart-scaffolding'), { recursive: true });
      fs.mkdirSync(path.join(pruneRoot, 'custom-user-skill'), { recursive: true });
      const brokenLink = path.join(pruneRoot, 'dangling-ref');
      fs.symlinkSync(path.join(pruneRoot, 'does-not-exist'), brokenLink);

      const pruned = cs.pruneObsoleteStandaloneSkills(pruneRoot);
      const survivedCanonical = fs.existsSync(path.join(pruneRoot, 'anbu-skill'));
      const survivedUser = fs.existsSync(path.join(pruneRoot, 'custom-user-skill'));
      const removedEmbedded = !fs.existsSync(path.join(pruneRoot, 'helm-chart-scaffolding'));
      const removedDangling = !fs.existsSync(brokenLink);

      console.log(JSON.stringify({
        knownSize: cs.KNOWN_EMBEDDED_REFERENCE_SKILLS.size,
        refsSize: refs.size,
        hasIHaveAdhd: refs.has('i-have-adhd'),
        hasSecurityGate: refs.has('security-final-gate'),
        hasHelm: cs.isEmbeddedReference('helm-chart-scaffolding'),
        hasCustom: cs.isEmbeddedReference('custom-user-skill'),
        hasInvalid: cs.isEmbeddedReference(null),
        pruned,
        survivedCanonical,
        survivedUser,
        removedEmbedded,
        removedDangling
      }));
    } finally {
      fs.rmSync(pruneRoot, { recursive: true, force: true });
    }
  `);

  assert.ok(
    result.refsSize > result.knownSize,
    `Expected dynamic template scan to exceed static ${result.knownSize}, got ${result.refsSize}`
  );
  assert.strictEqual(result.hasIHaveAdhd, true, 'must discover i-have-adhd from src/templates/skills');
  assert.strictEqual(result.hasSecurityGate, true, 'must discover security-final-gate from src/templates/skills');
  assert.strictEqual(result.hasHelm, true, 'helm-chart-scaffolding must be recognized as embedded reference');
  assert.strictEqual(result.hasCustom, false, 'custom user skill must not be flagged as embedded reference');
  assert.strictEqual(result.hasInvalid, false, 'null skill name must return false safely');
  assert.strictEqual(result.survivedCanonical, true, 'canonical skill folder must not be pruned');
  assert.strictEqual(result.survivedUser, true, 'custom user skill folder must never be pruned');
  assert.strictEqual(result.removedEmbedded, true, 'standalone embedded reference folder must be pruned');
  assert.strictEqual(result.removedDangling, true, 'broken symlink must be pruned cleanly');
  console.log('  ok   dist/canonical_skills.getEmbeddedReferenceSkills scans templates outside repo and prunes safely');
}

function testDistDeployInstallerAndManifest() {
  assert.strictEqual(
    fs.existsSync(path.join(ROOT, 'dist', 'mcp_tool_manifest.json')),
    false,
    'dist/mcp_tool_manifest.json must not exist as stale artifact'
  );
  const deploySrc = fs.readFileSync(path.join(ROOT, 'src', 'deploy_installer.ts'), 'utf8');
  assert.ok(
    !deploySrc.includes("path.join(__dirname, 'mcp_tool_manifest.json')"),
    'deploy_installer.ts must not reference dead dist/mcp_tool_manifest.json path'
  );

  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'src', 'mcp_tool_manifest.json'), 'utf8'));
  const activeTools = manifest.tools.filter((t) => !t.deprecated).map((t) => t.name);

  const result = runOutsideRepo(`
    const os = require('node:os');
    const path = require('node:path');
    const installer = require(${JSON.stringify(path.join(ROOT, 'dist', 'src', 'deploy_installer'))});

    let blockedUnsafe = false;
    try {
      installer.cleanKonohaRuntimeDir({ targetDir: os.homedir() });
    } catch (err) {
      blockedUnsafe = /Refusing to clean unsafe directory/.test(err.message);
    }

    let blockedRoot = false;
    try {
      installer.cleanKonohaRuntimeDir({ targetDir: path.parse(os.homedir()).root });
    } catch (err) {
      blockedRoot = /Refusing to clean unsafe directory/.test(err.message);
    }

    const entry = installer.buildKonohaFilesMcpEntry('antigravity');
    console.log(JSON.stringify({
      canonicalTools: installer.KONOHA_CANONICAL_TOOLS,
      hasMcpEntry: Boolean(entry && entry.type === 'stdio' && Array.isArray(entry.autoApprove)),
      blockedUnsafe,
      blockedRoot
    }));
  `);

  assert.deepStrictEqual(result.canonicalTools, activeTools, 'compiled deploy_installer must load exact active manifest tools');
  assert.strictEqual(result.hasMcpEntry, true, 'buildKonohaFilesMcpEntry must produce valid stdio MCP config');
  assert.strictEqual(result.blockedUnsafe, true, 'cleanKonohaRuntimeDir must refuse HOME directory');
  assert.strictEqual(result.blockedRoot, true, 'cleanKonohaRuntimeDir must refuse filesystem root');
  console.log('  ok   dist/deploy_installer resolves manifest outside repo and enforces unsafe-dir guards');
}

function testSceneBuilderNoAnyAndOutsideRepo() {
  const sceneSrc = fs.readFileSync(path.join(ROOT, 'src', 'mcp', 'three_asset', 'scene_builder.ts'), 'utf8');
  assert.ok(
    !/(?::\s*any\b|\bas\s+any\b|<any>|Record<[^,]+,\s*any>|Promise<any>)/.test(sceneSrc),
    'scene_builder.ts must not contain explicit any types'
  );

  const result = runOutsideRepo(`
    (async () => {
      const sb = require(${JSON.stringify(path.join(ROOT, 'dist', 'src', 'mcp', 'three_asset', 'scene_builder'))});
      const built = await sb.buildSceneFromSpec({
        name: 'DistSceneOutsideCwd',
        target_polycount: 6000,
        nodes: [
          { name: 'unit_box', geometry: { type: 'box', params: { width: 1, height: 1, depth: 1 } } },
          {
            name: 'csg_group',
            csg: {
              op: 'group',
              operands: [
                { name: 'child_sphere', geometry: { type: 'sphere', params: { radius: 0.4 } } }
              ]
            }
          }
        ],
        lights: [{ type: 'point', color: '#ffffff', intensity: 1.2, position: [1, 2, 3] }]
      });
      const wasm = await sb.getManifoldWasm();
      console.log(JSON.stringify({
        meshCount: built.meshCount,
        triangleCount: built.triangleCount,
        wasmValid: wasm === null || typeof wasm === 'object'
      }));
    })().catch((e) => {
      console.error(e);
      process.exit(1);
    });
  `);

  assert.strictEqual(result.meshCount, 2, 'scene_builder must build both standard and grouped CSG nodes outside repo');
  assert.ok(result.triangleCount > 0, 'scene_builder must count generated triangles');
  assert.strictEqual(result.wasmValid, true, 'getManifoldWasm must return null or module object');
  console.log('  ok   scene_builder.ts is any-free and builds scenes cleanly from compiled dist outside repo');
}

function main() {
  console.log('Running test_dist_runtime_resolution.js...');
  testDistMigrateSeedAgents();
  testDistCanonicalSkillsEmbeddedRefs();
  testDistDeployInstallerAndManifest();
  testSceneBuilderNoAnyAndOutsideRepo();
  console.log('PASS test_dist_runtime_resolution (all outside-repo dist & safety checks passed)');
}

main();
