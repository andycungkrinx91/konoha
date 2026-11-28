#!/usr/bin/env node
'use strict';

/**
 * Regression tests for Kage-verified Sannin keyword routing defects:
 *   1. File paths containing agent names (e.g. yamanaka-arena-90s/...) must not score.
 *   2. Negation, exclusion, and temporal deferral clauses ("before Yamanaka rendering",
 *      "not Yamanaka", "no video/audio generation") must not score as positive signals.
 *   3. Partial-token fallback must not award false hits ("generate" -> "generate 3d").
 *   4. Raw substring matching must not match inside unrelated words ("apply" -> "ply",
 *      "object" -> "obj").
 *   5. Shipped agents.yaml must not list "yamanaka" or broad "rendering" for yamanaka,
 *      and must cover backend refactor/split/module/python/test terms for anbu.
 *   6. Pipeline mode must not skip ambiguity judgment when candidates are tied.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
require(path.join(ROOT, 'tests', 'helpers', 'isolate_db.ts'));

const { getDb } = require(path.join(ROOT, 'dist', 'src', 'db'));
const { parseYaml } = require(path.join(ROOT, 'dist', 'src', 'yaml_utils'));
const scoring = require(path.join(ROOT, 'dist', 'src', 'mcp', 'sannin_keyword_scoring'));
const {
  rankAgentCandidates,
  routeByKeywordsWithPrompt,
  detectParallelWorkstreams,
  runSanninAsync
} = require(path.join(ROOT, 'dist', 'src', 'mcp', 'workflow_sannin'));

const sjPath = require.resolve(path.join(ROOT, 'dist', 'src', 'mcp', 'structured_judgment'));
const agentsYamlPath = path.join(ROOT, 'src', 'templates', 'agents.yaml');

function seedRealAgentsFromTemplate() {
  const parsed = parseYaml(fs.readFileSync(agentsYamlPath, 'utf8'));
  assert.ok(Array.isArray(parsed) && parsed.length >= 8, 'src/templates/agents.yaml must parse into agents');

  const conn = getDb();
  try {
    conn.prepare('DELETE FROM agents').run();
    const insert = conn.prepare(`
      INSERT INTO agents (name, title, purpose, delegation_keywords, skills)
      VALUES (?, ?, ?, ?, ?)
    `);
    for (const agent of parsed) {
      insert.run(
        agent.name,
        agent.title || null,
        agent.purpose || null,
        agent.delegationKeywords || agent.delegation_keywords || null,
        JSON.stringify(Array.isArray(agent.skills) ? agent.skills : [])
      );
    }
  } finally {
    conn.close();
  }
  return parsed;
}

let passed = 0;
function check(label, fn) {
  const res = fn();
  if (res && typeof res.then === 'function') {
    return res.then(() => {
      passed += 1;
      console.log(`  ok ${label}`);
    });
  }
  passed += 1;
  console.log(`  ok ${label}`);
  return Promise.resolve();
}

async function main() {
  const templateAgents = seedRealAgentsFromTemplate();
  const tmpTaskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sannin-routing-reg-'));

  try {
    await check('agents.yaml removes yamanaka self-keyword and broad rendering, and adds anbu refactor/python terms', () => {
      const yamanaka = templateAgents.find((a) => a.name === 'yamanaka');
      const anbu = templateAgents.find((a) => a.name === 'anbu');
      assert.ok(yamanaka && anbu, 'both yamanaka and anbu must exist in agents.yaml');

      const yKws = String(yamanaka.delegationKeywords).toLowerCase().split(',').map((s) => s.trim());
      assert.ok(!yKws.includes('yamanaka'), 'yamanaka must not list its own name as a delegation keyword');
      assert.ok(!yKws.includes('rendering'), 'yamanaka must not list broad "rendering"');
      assert.ok(yKws.includes('3d rendering'), 'yamanaka should keep scoped "3d rendering"');

      const aKws = String(anbu.delegationKeywords).toLowerCase().split(',').map((s) => s.trim());
      for (const term of ['refactor', 'split', 'module', 'python', 'test']) {
        assert.ok(aKws.includes(term), `anbu delegationKeywords missing "${term}"`);
      }
    });

    await check('file paths and exclusion/deferral clauses are stripped before scoring', () => {
      const raw = 'Refactor and split Shared/konoha-anime-film/yamanaka-arena-90s/build_90s_audio.py into cohesive modules under 700 lines before Yamanaka rendering. No audio/video generation, no Yamanaka contact, not Yamanaka.';
      const clean = scoring.sanitizePromptForRouting(raw);
      assert.ok(!clean.includes('yamanaka'), `sanitized prompt leaked yamanaka: ${clean}`);
      assert.ok(!clean.includes('rendering'), `sanitized prompt leaked deferral clause: ${clean}`);
      assert.ok(!clean.includes('generation'), `sanitized prompt leaked exclusion clause: ${clean}`);
      assert.ok(clean.includes('refactor') && clean.includes('split') && clean.includes('modules'), `positive intent lost: ${clean}`);
    });

    await check('partial-token fallback no longer awards false hits (generate -> generate 3d)', () => {
      assert.strictEqual(scoring.calculateSingleKeywordScore('generate regression tests for python audio script', 'generate 3d'), 0);
      assert.strictEqual(scoring.calculateSingleKeywordScore('update the data model schema', '3d model'), 0);
      assert.strictEqual(scoring.calculateSingleKeywordScore('generate a 3d procedural asset', 'generate 3d'), 2);
      assert.strictEqual(scoring.calculateSingleKeywordScore('generate 3d mesh in blender', 'generate 3d'), 4);
    });

    await check('word boundaries prevent raw substring false hits (apply -> ply, object -> obj)', () => {
      assert.strictEqual(scoring.calculateSingleKeywordScore('apply the fix and reply to the object handler', 'ply'), 0);
      assert.strictEqual(scoring.calculateSingleKeywordScore('apply the fix and reply to the object handler', 'obj'), 0);
      assert.strictEqual(scoring.calculateSingleKeywordScore('export the mesh to ply and obj formats', 'ply'), 2);
      assert.strictEqual(scoring.calculateSingleKeywordScore('export the mesh to ply and obj formats', 'obj'), 2);
      assert.strictEqual(scoring.calculateSingleKeywordScore('deploy via ci/cd pipeline', 'ci/cd'), 2);
    });

    await check('exact maintenance prompt with yamanaka path and exclusions routes to anbu, not yamanaka', () => {
      const exactPrompt =
        'Fix the Sannin routing bug and modularize Shared/konoha-anime-film/yamanaka-arena-90s/build_90s_audio.py into cohesive python modules <=700 lines, preserving behavior and tests before Yamanaka rendering. Generate regression tests (not Yamanaka). No audio/video generation, no Yamanaka contact, no release.';
      const ranked = rankAgentCandidates(exactPrompt);
      assert.ok(ranked.length > 0, 'ranked candidates must not be empty');
      assert.strictEqual(ranked[0].agent, 'anbu', `expected anbu top candidate, got ${JSON.stringify(ranked)}`);
      const yamanakaEntry = ranked.find((r) => r.agent === 'yamanaka');
      assert.strictEqual(yamanakaEntry, undefined, `yamanaka must score 0 on excluded prompt, got ${JSON.stringify(yamanakaEntry)}`);

      const routed = routeByKeywordsWithPrompt(tmpTaskDir, exactPrompt);
      assert.strictEqual(routed, 'anbu', `expected routeByKeywordsWithPrompt to return anbu, got ${routed}`);

      const workstreams = detectParallelWorkstreams(exactPrompt);
      assert.ok(!workstreams.some((w) => w.agent === 'yamanaka'), `yamanaka must not appear in parallel workstreams: ${JSON.stringify(workstreams)}`);
    });

    await check('negated spatial override ("do not create a 3d model") does not force yamanaka', () => {
      const prompt = 'Refactor python audio module with unit tests; do not create a 3d model or export glb.';
      const routed = routeByKeywordsWithPrompt(tmpTaskDir, prompt);
      assert.strictEqual(routed, 'anbu', `negated spatial signal must not force yamanaka, got ${routed}`);
    });

    await check('error messages containing "not found" or "no token" retain positive backend context', () => {
      const prompt = 'Fix 404 not found bug in backend API endpoint when there is no token';
      const clean = scoring.sanitizePromptForRouting(prompt);
      assert.ok(clean.includes('backend') && clean.includes('api endpoint'), `symptom phrasing stripped positive context: ${clean}`);
      assert.strictEqual(routeByKeywordsWithPrompt(tmpTaskDir, prompt), 'anbu');
    });

    await check('legitimate 3D/Blender prompts still route to yamanaka', () => {
      const prompt = 'Generate 3d model of a lantern in Blender, run manifold CSG checks, and export GLB with PBR texture';
      assert.strictEqual(routeByKeywordsWithPrompt(tmpTaskDir, prompt), 'yamanaka');
    });

    await check('pipeline mode runs ambiguity judgment instead of skipping it when candidates tie', async () => {
      const conn = getDb();
      try {
        conn.prepare('DELETE FROM agents').run();
        conn.prepare('INSERT INTO agents (name, delegation_keywords, skills) VALUES (?, ?, ?)').run('anbu', 'backend, server', '["anbu-skill"]');
        conn.prepare('INSERT INTO agents (name, delegation_keywords, skills) VALUES (?, ?, ?)').run('jonin', 'frontend, component', '["jonin-skill"]');
      } finally {
        conn.close();
      }

      const judgeCalls: ReturnType<typeof JSON.parse>[] = [];
      const realSj = require(sjPath);
      const distSjPath = (() => {
        try { return require.resolve(path.join(ROOT, 'dist', 'src', 'mcp', 'structured_judgment')); } catch (_) { return null; }
      })();
      const cacheTargets = distSjPath && distSjPath !== sjPath ? [sjPath, distSjPath] : [sjPath];
      const savedEntries: Array<[string, NodeModule | undefined]> = cacheTargets.map((p) => [p, require.cache[p]]);
      for (const targetPath of cacheTargets) {
        require.cache[targetPath] = {
          id: targetPath,
          filename: targetPath,
          loaded: true,
          children: [],
          paths: [],
          exports: {
            ...realSj,
            judgeRoute: async (opts) => {
              judgeCalls.push(opts);
              return { source: 'model', agent: 'anbu', confidence: 0.91, reason: 'backend owns split' };
            }
          }
        } as unknown as NodeModule;
      }

      try {
        const pipelinePrompt = 'pipeline: refactor backend server and frontend component';
        const res = JSON.parse(await runSanninAsync(pipelinePrompt, null, tmpTaskDir, 'pipeline-ambig-sess', {}));
        assert.strictEqual(res.execution_mode, 'pipeline', `expected pipeline mode, got ${res.execution_mode}`);
        assert.strictEqual(judgeCalls.length, 1, 'pipeline mode must invoke ambiguity judgment when top candidates tie');
        assert.strictEqual(res.selected_agent, 'anbu', `expected model verdict anbu, got ${res.selected_agent}`);
        assert.strictEqual(res.route.judgment.source, 'model');
      } finally {
        for (const [targetPath, entry] of savedEntries) {
          require.cache[targetPath] = entry;
        }
      }
    });

    console.log(`\n${passed} checks passed`);
    console.log('PASS test_sannin_routing_regressions.js');
  } finally {
    fs.rmSync(tmpTaskDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
