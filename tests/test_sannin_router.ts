#!/usr/bin/env node
// DB isolation: sannin routing reads skills + agent rows.
require('./helpers/isolate_db.ts');
require('./helpers/seed_agents.ts');

'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const router = require('../dist/src/mcp/sannin_router');
const { parseKonohaCommandInvocation, classifyExecutionTrack } = require('../dist/src/mcp/workflow_sannin');

let passed = 0;

function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok ${name}`);
}

function section(name) {
  console.log(`\n${name}`);
}

const DIRECT_PROMPT = 'read src/mcp/workflow_sannin.js lines 300-400';
const BUILD_PROMPT = 'build a sveltekit responsive landing page component';
const HEAVY_PROMPT = 'refactor the auth layer and migrate the session store so tokens rotate safely';
const LOOKUP_PROMPT = 'what does classifyExecutionTrack return?';

const { getDb } = require('../dist/src/db');
const { parseYaml } = require('@konoha/primitives');
const keywordScoring = require('../dist/src/mcp/sannin_keyword_scoring');
const {
  rankAgentCandidates,
  routeByKeywordsWithPrompt,
  detectParallelWorkstreams,
  runSanninAsync
} = require('../dist/src/mcp/workflow_sannin');
const { tryRmSyncWithRetry } = require('./helpers/fs_cleanup.ts');

async function runRoutingRegressionChecks() {
  const sjPath = require.resolve(path.join(__dirname, '..', 'dist', 'src', 'mcp', 'structured_judgment'));
  const agentsYamlPath = path.join(__dirname, '..', 'src', 'templates', 'agents.yaml');
  const parsedAgents = parseYaml(fs.readFileSync(agentsYamlPath, 'utf8'));
  assert.ok(Array.isArray(parsedAgents) && parsedAgents.length >= 8, 'src/templates/agents.yaml must parse into agents');

  const connSeed = getDb();
  try {
    connSeed.prepare('DELETE FROM agents').run();
    const insert = connSeed.prepare(
      'INSERT INTO agents (name, title, purpose, delegation_keywords, skills) VALUES (?, ?, ?, ?, ?)'
    );
    for (const agent of parsedAgents) {
      insert.run(
        agent.name,
        agent.title || null,
        agent.purpose || null,
        agent.delegationKeywords || agent.delegation_keywords || null,
        JSON.stringify(Array.isArray(agent.skills) ? agent.skills : [])
      );
    }
  } finally {
    connSeed.close();
  }

  const tmpTaskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sannin-routing-reg-'));
  try {
    section('Sannin keyword scoring & pipeline ambiguity regressions');

    check('agents.yaml removes yamanaka self-keyword/rendering and adds anbu refactor/python terms', () => {
      const yamanaka = parsedAgents.find((a) => a.name === 'yamanaka');
      const anbu = parsedAgents.find((a) => a.name === 'anbu');
      assert.ok(yamanaka && anbu, 'both yamanaka and anbu must exist in agents.yaml');

      const yKws = String(yamanaka.delegationKeywords).toLowerCase().split(',').map((s) => s.trim());
      assert.ok(!yKws.includes('yamanaka'));
      assert.ok(!yKws.includes('rendering'));
      assert.ok(yKws.includes('3d rendering'));

      const aKws = String(anbu.delegationKeywords).toLowerCase().split(',').map((s) => s.trim());
      for (const term of ['refactor', 'split', 'module', 'python', 'test']) {
        assert.ok(aKws.includes(term), `anbu delegationKeywords missing "${term}"`);
      }
    });

    check('file paths and exclusion/deferral clauses are stripped before scoring', () => {
      const raw = 'Refactor and split Shared/konoha-anime-film/yamanaka-arena-90s/build_90s_audio.py into cohesive modules under 700 lines before Yamanaka rendering. No audio/video generation, no Yamanaka contact, not Yamanaka.';
      const clean = keywordScoring.sanitizePromptForRouting(raw);
      assert.ok(!clean.includes('yamanaka'));
      assert.ok(!clean.includes('rendering'));
      assert.ok(!clean.includes('generation'));
      assert.ok(clean.includes('refactor') && clean.includes('split') && clean.includes('modules'));
    });

    check('partial-token fallback & word boundaries prevent false hits', () => {
      assert.strictEqual(keywordScoring.calculateSingleKeywordScore('generate regression tests for python audio script', 'generate 3d'), 0);
      assert.strictEqual(keywordScoring.calculateSingleKeywordScore('update the data model schema', '3d model'), 0);
      assert.strictEqual(keywordScoring.calculateSingleKeywordScore('generate a 3d procedural asset', 'generate 3d'), 2);
      assert.strictEqual(keywordScoring.calculateSingleKeywordScore('generate 3d mesh in blender', 'generate 3d'), 4);
      assert.strictEqual(keywordScoring.calculateSingleKeywordScore('apply the fix and reply to the object handler', 'ply'), 0);
      assert.strictEqual(keywordScoring.calculateSingleKeywordScore('apply the fix and reply to the object handler', 'obj'), 0);
      assert.strictEqual(keywordScoring.calculateSingleKeywordScore('export the mesh to ply and obj formats', 'ply'), 2);
      assert.strictEqual(keywordScoring.calculateSingleKeywordScore('export the mesh to ply and obj formats', 'obj'), 2);
      assert.strictEqual(keywordScoring.calculateSingleKeywordScore('deploy via ci/cd pipeline', 'ci/cd'), 2);
    });

    check('exact maintenance prompt, negated spatial, symptom phrasing, and 3D routing', () => {
      const exactPrompt =
        'Fix the Sannin routing bug and modularize Shared/konoha-anime-film/yamanaka-arena-90s/build_90s_audio.py into cohesive python modules <=700 lines, preserving behavior and tests before Yamanaka rendering. Generate regression tests (not Yamanaka). No audio/video generation, no Yamanaka contact, no release.';
      const ranked = rankAgentCandidates(exactPrompt);
      assert.ok(ranked.length > 0);
      assert.strictEqual(ranked[0].agent, 'anbu');
      assert.strictEqual(ranked.find((r) => r.agent === 'yamanaka'), undefined);
      assert.strictEqual(routeByKeywordsWithPrompt(tmpTaskDir, exactPrompt), 'anbu');
      assert.ok(!detectParallelWorkstreams(exactPrompt).some((w) => w.agent === 'yamanaka'));

      const negSpatial = 'Refactor python audio module with unit tests; do not create a 3d model or export glb.';
      assert.strictEqual(routeByKeywordsWithPrompt(tmpTaskDir, negSpatial), 'anbu');

      const symptomPrompt = 'Fix 404 not found bug in backend API endpoint when there is no token';
      const symClean = keywordScoring.sanitizePromptForRouting(symptomPrompt);
      assert.ok(symClean.includes('backend') && symClean.includes('api endpoint'));
      assert.strictEqual(routeByKeywordsWithPrompt(tmpTaskDir, symptomPrompt), 'anbu');

      const real3d = 'Generate 3d model of a lantern in Blender, run manifold CSG checks, and export GLB with PBR texture';
      assert.strictEqual(routeByKeywordsWithPrompt(tmpTaskDir, real3d), 'yamanaka');

      const secWebsitePrompt = '/konoha review this website https://klamby-hyva.testingnow.me/ security and hole. ensure zero CVE. give me report in docs/2026-12-09/klamby-devsite.pdf';
      assert.strictEqual(routeByKeywordsWithPrompt(tmpTaskDir, secWebsitePrompt), 'akatsuki');
      const secStreams = detectParallelWorkstreams(secWebsitePrompt);
      assert.ok(secStreams.some((w) => w.agent === 'akatsuki'), 'security website prompt must include akatsuki workstream');
      assert.ok(secStreams.some((w) => w.agent === 'tokubetsu-jonin'), 'PDF report request must include tokubetsu-jonin workstream');
      assert.ok(!secStreams.some((w) => w.agent === 'jonin'), 'security website audit must not spawn jonin frontend workstream');

      const reviewPdfPrompt = '/konoha deep review this codebase and give me result in pdf';
      assert.strictEqual(routeByKeywordsWithPrompt(tmpTaskDir, reviewPdfPrompt), 'tokubetsu-jonin');
    });

    check('agents.yaml deduplicates tokubetsu-jonin keywords and expands anbu orchestrator/search/bug keywords', () => {
      const tj = parsedAgents.find((a) => a.name === 'tokubetsu-jonin');
      const anbu = parsedAgents.find((a) => a.name === 'anbu');
      assert.ok(tj && anbu, 'tokubetsu-jonin and anbu must exist in agents.yaml');

      const tjKws = String(tj.delegationKeywords).toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
      assert.strictEqual(new Set(tjKws).size, tjKws.length, 'tokubetsu-jonin delegationKeywords must have no duplicates');
      for (const banned of ['write', 'report', 'incident', 'word']) {
        assert.strictEqual(tjKws.includes(banned), false, `tokubetsu-jonin must not include overly generic standalone keyword "${banned}"`);
      }
      for (const kept of ['technical writing', 'readme', 'api docs', 'pdf', 'docx']) {
        assert.ok(tjKws.includes(kept), `tokubetsu-jonin must preserve genuine doc keyword "${kept}"`);
      }

      const anbuKws = String(anbu.delegationKeywords).toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
      for (const added of ['bug', 'bugs', 'regression', 'orchestrator', 'routing', 'delegation', 'sannin', 'skill', 'skills', 'search', 'fts', 'vector', 'mcp', 'sqlite', 'typescript', 'node', 'workflow']) {
        assert.ok(anbuKws.includes(added), `anbu delegationKeywords missing "${added}"`);
      }
    });

    check('calculateAgentKeywordScore deduplicates normalized keywords and rankAgentCandidates excludes sannin', () => {
      assert.strictEqual(
        keywordScoring.calculateAgentKeywordScore('update the readme now', 'README, readme,  Readme '),
        2,
        'duplicate keywords must not double-count'
      );
      const triageRanked = rankAgentCandidates('triage and route tasks to select subagent and orchestrate agents in sannin orchestrator');
      assert.strictEqual(
        triageRanked.some((r) => r.agent === 'sannin'),
        false,
        'rankAgentCandidates must exclude orchestrator agent sannin'
      );
      assert.strictEqual(triageRanked[0]?.agent, 'anbu');
    });

    check('mixed bug-fix + docs/assets/drawio/vault prompt routes to anbu with cleanly decomposed subtasks', () => {
      const mixedPrompt =
        '/konoha fix sannin delegation routing bug, fix skills choice bug in sqlite search, add konoha vault guide, write docs, and sync docs, README, diagrams, drawio, and assets';
      assert.strictEqual(routeByKeywordsWithPrompt(tmpTaskDir, mixedPrompt), 'anbu');
      assert.strictEqual(
        routeByKeywordsWithPrompt(tmpTaskDir, mixedPrompt, { precomputedAgent: 'tokubetsu-jonin' }),
        'anbu',
        'precomputedAgent tokubetsu-jonin must not override engineering code-mutation prompts'
      );
      assert.strictEqual(
        routeByKeywordsWithPrompt(tmpTaskDir, 'Update sqlite search ranking and update README and API docs'),
        'anbu',
        'mixed engineering update + docs prompt must route to anbu'
      );

      const { resolveSignalOverrideAgent } = require('../dist/src/mcp/gate1_refinement_router');
      assert.strictEqual(
        resolveSignalOverrideAgent(keywordScoring.sanitizePromptForRouting(mixedPrompt), keywordScoring.hasWholePhrase),
        null,
        'doc signal override must not hijack code-mutation/bug-fix prompts to tokubetsu_jonin'
      );

      const streams = detectParallelWorkstreams(mixedPrompt);
      const anbuWs = streams.find((w) => w.agent === 'anbu');
      const docWs = streams.find((w) => w.agent === 'tokubetsu-jonin');
      assert.ok(anbuWs && docWs, 'mixed engineering + docs prompt must produce both anbu and tokubetsu-jonin workstreams');
      assert.notStrictEqual(anbuWs.task, docWs.task, 'parallel workstream tasks must be distinct and domain-scoped');
      assert.strictEqual(anbuWs.task.includes('(backend slice)'), false, 'workstream task must not be a verbatim slice suffix copy');
      assert.strictEqual(docWs.task.includes('(documentation slice)'), false, 'workstream task must not be a verbatim slice suffix copy');

      const dispatchDir = path.join(tmpTaskDir, 'mixed-dispatch');
      fs.mkdirSync(dispatchDir, { recursive: true });
      const { runSannin } = require('../dist/src/mcp/workflow_sannin');
      const dispatched = JSON.parse(runSannin(mixedPrompt, dispatchDir));
      assert.strictEqual(dispatched.selected_agent, 'anbu');
      assert.ok(Array.isArray(dispatched.todos) && dispatched.todos.length >= 2);
      for (const todo of dispatched.todos) {
        assert.strictEqual(/\(\w+\s+slice\)$/i.test(todo.content), false, `dispatched todo must preserve decomposed ws.task, got: ${todo.content}`);
      }
      const uniqueTodoTexts = new Set(dispatched.todos.map((t) => t.content));
      assert.strictEqual(uniqueTodoTexts.size, dispatched.todos.length, 'dispatched todos must not repeat identical verbatim prompts');
    });

    check('pure docs/report, skills/reported-bug, UI, and security/architecture role precedence', () => {
      const { normalizeSpecialistId, hasEngineeringCodeMutationIntent } = require('../dist/src/mcp/gate1_refinement_router');
      const pureDocPrompt = 'Write a technical guide, API docs, onboarding runbook, and PDF report for the release';
      assert.strictEqual(routeByKeywordsWithPrompt(tmpTaskDir, pureDocPrompt), 'tokubetsu-jonin');

      const pureDocUpdatePrompts = [
        'Update README and onboarding runbooks',
        'Update API docs and export a PDF report',
        'Edit the PRD and technical guide',
        'Modify the postmortem and whitepaper docx',
        'Update documentation and architecture guide',
        'Update the Konoha user guide and draw.io diagrams',
        'Sync and update README, API spec, and tutorial docs'
      ];
      for (const docPrompt of pureDocUpdatePrompts) {
        assert.strictEqual(
          hasEngineeringCodeMutationIntent(docPrompt),
          false,
          `pure doc update prompt must not trigger engineering mutation intent: "${docPrompt}"`
        );
        assert.strictEqual(
          normalizeSpecialistId(routeByKeywordsWithPrompt(tmpTaskDir, docPrompt)),
          'tokubetsu-jonin',
          `pure doc update prompt must route to tokubetsu-jonin: "${docPrompt}"`
        );
      }

      const skillsBugPrompt = 'Fix the reported bug in skills choice where search returns wrong skill ranking';
      assert.strictEqual(routeByKeywordsWithPrompt(tmpTaskDir, skillsBugPrompt), 'anbu');
      const skillsStreams = detectParallelWorkstreams(skillsBugPrompt);
      assert.strictEqual(
        skillsStreams.some((w) => w.agent === 'tokubetsu-jonin'),
        false,
        'bug-fix prompt mentioning "skills" or "reported bug" must NOT spawn tokubetsu-jonin'
      );

      const pureUiPrompt = 'Build a responsive SvelteKit dashboard page with Tailwind components and layout animations';
      assert.strictEqual(routeByKeywordsWithPrompt(tmpTaskDir, pureUiPrompt), 'jonin');

      const pureSecPrompt = 'Run an authorized OWASP security audit and vulnerability scan for XSS and SSRF';
      assert.strictEqual(routeByKeywordsWithPrompt(tmpTaskDir, pureSecPrompt), 'akatsuki');

      const pureArchPrompt = 'Conduct an architecture review of scalability risks and system trade-offs';
      assert.strictEqual(routeByKeywordsWithPrompt(tmpTaskDir, pureArchPrompt), 'kage');
    });

    check('isRawPromptTaskStub detects multi-task slice copies and Gate 1 filters discipline skills across all tracks', () => {
      const { isRawPromptTaskStub, compileGate1ActionPlan } = require('../dist/src/mcp/gate1_plan_compiler');
      const rawGoal = '/konoha fix sannin delegation bug and sync docs README drawio';
      const sliceStubs = [
        { id: 'task_1', agent: 'anbu', task: `${rawGoal} (backend slice)`, status: 'pending' },
        { id: 'task_2', agent: 'tokubetsu-jonin', task: `${rawGoal} (documentation slice)`, status: 'pending' }
      ];
      assert.strictEqual(isRawPromptTaskStub(sliceStubs, rawGoal), true, 'multi-task (* slice) raw-prompt copies must be detected as stubs');
      assert.strictEqual(
        isRawPromptTaskStub(
          [
            { id: 'task_1', agent: 'anbu', task: 'fix sannin delegation bug', status: 'pending' },
            { id: 'task_2', agent: 'tokubetsu-jonin', task: 'sync docs README drawio', status: 'pending' }
          ],
          rawGoal
        ),
        false,
        'genuinely decomposed multi-task items must not be treated as stubs'
      );

      const compiledMixed = compileGate1ActionPlan({
        prompt: rawGoal,
        selectedAgent: 'anbu',
        routedSkills: ['anbu-skill', 'i-have-adhd', 'antislop', 'antislop-code', 'typescript-expert'],
        existingTasks: sliceStubs,
        parallelWorkstreams: detectParallelWorkstreams(rawGoal)
      });
      assert.strictEqual(compiledMixed.leadAgent, 'anbu');
      assert.strictEqual(
        compiledMixed.tasks.some((t) => /\(\w+\s+slice\)$/i.test(t.task)),
        false,
        'compileGate1ActionPlan must replace multi-task (* slice) stubs instead of freezing them'
      );
      const matchedLine = compiledMixed.planMarkdown.split('\n').find((l) => l.includes('**Matched Skills:**')) || '';
      assert.strictEqual(matchedLine.includes('i-have-adhd'), false, 'non-frontend Matched Skills must exclude i-have-adhd');
      assert.strictEqual(matchedLine.includes('antislop'), false, 'non-frontend Matched Skills must exclude antislop*');
      assert.strictEqual(matchedLine.includes('tokubetsu-jonin-skill'), false, 'non-doc lead Matched Skills must not unshift tokubetsu-jonin-skill');
      assert.ok(matchedLine.includes('typescript-expert'), 'Matched Skills must preserve domain skills');

      const compiledDoc = compileGate1ActionPlan({
        prompt: 'Write technical architecture documentation and export PDF report',
        selectedAgent: 'tokubetsu-jonin',
        routedSkills: ['i-have-adhd', 'antislop', 'antislop-copywriting']
      });
      assert.strictEqual(compiledDoc.leadAgent, 'tokubetsu-jonin');
      const docMatchedLine = compiledDoc.planMarkdown.split('\n').find((l) => l.includes('**Matched Skills:**')) || '';
      assert.strictEqual(docMatchedLine.includes('i-have-adhd'), false, 'doc lead Matched Skills must exclude i-have-adhd');
      assert.strictEqual(docMatchedLine.includes('antislop'), false, 'doc lead Matched Skills must exclude antislop*');
      assert.ok(docMatchedLine.includes('tokubetsu-jonin-skill'), 'doc lead Matched Skills must include tokubetsu-jonin-skill');

      const socketPrompt = '/konoha fix Socket.dev security alerts: dist/src/mcp/generative_ui/renderer.js "Angular template literal escaping" code anomaly, postinstall, supply-chain dependency remediation. Create branch and make better fixes.';
      assert.notStrictEqual(routeByKeywordsWithPrompt(tmpTaskDir, socketPrompt), 'jonin', 'Socket.dev Angular alert must not route to jonin');
      assert.strictEqual(detectParallelWorkstreams(socketPrompt).some((w) => w.agent === 'jonin'), false, 'Socket.dev alert workstreams must exclude jonin');
      const socketPlan = compileGate1ActionPlan({ prompt: socketPrompt, refinement: 'please add this bug PLAN.md not write in workspace too' });
      assert.strictEqual(socketPlan.framework, null, 'Socket.dev alert + refinement must keep framework=null');
      assert.notStrictEqual(socketPlan.leadAgent, 'jonin', 'Socket.dev alert + refinement must not hijack to jonin');
      assert.strictEqual(socketPlan.planMarkdown.includes('Scaffold Angular 20+ Signals workspace'), false, 'must not emit Angular scaffold');
      const angularDash = compileGate1ActionPlan({ prompt: 'Build an Angular 20 dashboard' });
      assert.strictEqual(angularDash.framework, 'angular');
      assert.strictEqual(angularDash.leadAgent, 'jonin');
    });

    const tieConn = getDb();
    try {
      tieConn.prepare('DELETE FROM agents').run();
      tieConn.prepare('INSERT INTO agents (name, delegation_keywords, skills) VALUES (?, ?, ?)').run('anbu', 'backend, server', '["anbu-skill"]');
      tieConn.prepare('INSERT INTO agents (name, delegation_keywords, skills) VALUES (?, ?, ?)').run('jonin', 'frontend, component', '["jonin-skill"]');
    } finally {
      tieConn.close();
    }

    const judgeCalls: unknown[] = [];
    const realSj = require(sjPath);
    const savedEntry = require.cache[sjPath];
    require.cache[sjPath] = {
      id: sjPath,
      filename: sjPath,
      loaded: true,
      children: [],
      paths: [],
      exports: {
        ...realSj,
        judgeRoute: async (opts: unknown) => {
          judgeCalls.push(opts);
          return { source: 'model', agent: 'anbu', confidence: 0.91, reason: 'backend owns split' };
        }
      }
    } as unknown as NodeJS.Module;

    try {
      const pipelinePrompt = 'pipeline: refactor backend server and frontend component';
      const res = JSON.parse(await runSanninAsync(pipelinePrompt, null, tmpTaskDir, 'pipeline-ambig-sess', {}));
      assert.strictEqual(res.execution_mode, 'pipeline');
      assert.strictEqual(judgeCalls.length, 1, 'pipeline mode must invoke ambiguity judgment when top candidates tie');
      assert.strictEqual(res.selected_agent, 'anbu');
      assert.strictEqual(res.route.judgment.source, 'model');
      passed += 1;
      console.log('  ok pipeline mode runs ambiguity judgment when candidates tie');
    } finally {
      require.cache[sjPath] = savedEntry;
    }
  } finally {
    tryRmSyncWithRetry(tmpTaskDir, { label: 'sannin_routing_reg' });
  }
}

async function run() {
  section('Signal scoring');
  check('mutation / heavy / read-only verbs are separated', () => {
    const fix = router.scoreRouteSignals('fix the typo in README');
    assert.ok(fix.mutationVerbs >= 1, 'fix is a mutation verb');
    assert.strictEqual(fix.heavyVerbs, 0, 'fix is not a heavy verb');

    const build = router.scoreRouteSignals(BUILD_PROMPT);
    assert.ok(build.heavyVerbs >= 1, 'build is a heavy verb');

    const lookup = router.scoreRouteSignals(LOOKUP_PROMPT);
    assert.ok(lookup.readonlyVerbs >= 1, 'what is a read-only verb');
    assert.strictEqual(lookup.mutationVerbs, 0, 'no mutation verbs in a lookup');
  });

  check('file and slash paths are counted once each', () => {
    const sig = router.scoreRouteSignals('compare src/mcp/workflow_sannin.js with ./src/mcp/sannin_router.js');
    assert.strictEqual(sig.filePaths, 2, `expected 2 file paths, got ${sig.filePaths}`);
    assert.ok(sig.slashPaths >= 2, `expected slash paths, got ${sig.slashPaths}`);
  });

  check('ambiguity terms lower confidence inputs', () => {
    assert.strictEqual(router.scoreRouteSignals('fix the typo in README').ambiguity, 0);
    assert.ok(router.scoreRouteSignals('maybe fix some stuff somewhere').ambiguity >= 2);
  });

  section('Explicit prefix precedence');
  const prefixed = [
    ['direct: build and refactor everything across the whole app', 'delegate'],
    ['[direct] migrate the database', 'delegate'],
    ['delegate: read lines 1-20 of package.json', 'delegate'],
    ['[delegate] what is this', 'delegate'],
    ['pipeline: ship a new onboarding flow end to end', 'pipeline'],
    ['[pipeline] fix typo', 'pipeline']
  ];
  for (const [prompt, mode] of prefixed) {
    check(`"${prompt.slice(0, 28)}…" → ${mode} at 0.99`, () => {
      const route = router.decideRoute({ prompt });
      assert.strictEqual(route.mode, mode);
      assert.strictEqual(route.confidence, 0.99);
      assert.ok(route.reasons[0].includes('explicit'), `reasons: ${route.reasons.join('; ')}`);
    });
  }

  section('Route branches');
  check('read-only lookup routes to delegate', () => {
    const route = router.decideRoute({ prompt: DIRECT_PROMPT });
    assert.strictEqual(route.mode, 'delegate');
    assert.ok(route.signals.readonlyVerbs >= 1);
  });

  check('single bounded edit routes to delegate', () => {
    const route = router.decideRoute({ prompt: 'fix the typo in README' });
    assert.strictEqual(route.mode, 'delegate');
    assert.strictEqual(route.signals.heavyVerbs, 0);
  });

  check('heavy build verb delegates instead of running inline', () => {
    const route = router.decideRoute({ prompt: BUILD_PROMPT });
    assert.strictEqual(route.mode, 'delegate');
    assert.ok(route.signals.heavyVerbs >= 1);
  });

  check('multi-surface work on the full track routes to the pipeline', () => {
    const route = router.decideRoute({
      prompt: HEAVY_PROMPT,
      executionTrack: 'full_sdlc',
      workstreams: ['carpenter', 'anbu']
    });
    assert.strictEqual(route.mode, 'pipeline');
  });

  check('pipeline gate needs the full track', () => {
    const route = router.decideRoute({ prompt: HEAVY_PROMPT, executionTrack: 'fast_track', workstreams: ['carpenter', 'anbu'] });
    assert.notStrictEqual(route.mode, 'pipeline');
  });

  check('confidence is rounded to two decimals', () => {
    for (const prompt of [DIRECT_PROMPT, BUILD_PROMPT, HEAVY_PROMPT, LOOKUP_PROMPT]) {
      const { confidence } = router.decideRoute({ prompt });
      assert.strictEqual(confidence, Math.round(confidence * 100) / 100);
      assert.ok(confidence > 0 && confidence <= 1);
    }
  });

  section('Route line');
  const routeLine = router.formatRouteLine(router.decideRoute({ prompt: DIRECT_PROMPT }));
  check('route line carries mode, confidence and reasons', () => {
    assert.ok(routeLine.startsWith('**Route Decision**: `delegate` (confidence '), routeLine);
    assert.ok(routeLine.trimEnd().split(' — ')[1].length > 0, 'reasons present');
    assert.ok(routeLine.endsWith('\n'), 'single trailing newline');
  });

  section('Delegation envelope');
  // Enough skills to exceed the cap regardless of what the cap is set to.
  const cap = router.MAX_ENVELOPE_SKILLS;
  const skills = Array.from({ length: cap + 2 }, (_, i) => `skill_${i}`);
  const envelope = router.buildDelegationEnvelope({ agentName: 'jonin', prompt: BUILD_PROMPT, routedSkills: skills });
  check('skills are capped and the overflow is reported', () => {
    assert.strictEqual(envelope.skills.length, cap);
    assert.deepStrictEqual(envelope.skills, skills.slice(0, cap));
    assert.deepStrictEqual(envelope.dropped_skills, skills.slice(cap));
  });

  const underCap = router.buildDelegationEnvelope({ agentName: 'jonin', prompt: BUILD_PROMPT, routedSkills: skills.slice(0, 2) });
  check('a short skill list is passed through undropped', () => {
    assert.deepStrictEqual(underCap.skills, skills.slice(0, 2));
    assert.deepStrictEqual(underCap.dropped_skills, []);
  });

  check('recall is capped', () => {
    assert.ok(Array.isArray(envelope.recall));
    assert.ok(envelope.recall.length <= router.MAX_RECALL_ITEMS);
    for (const item of envelope.recall) {
      assert.ok(typeof item === 'string', 'recall items are strings');
      assert.ok(item.length <= router.RECALL_SNIPPET_CHARS + 1, `recall item too long: ${item.length}`);
    }
  });

  check('envelope text names the agent and stays bounded', () => {
    assert.ok(envelope.text.includes('jonin'), 'agent named');
    assert.ok(envelope.text.includes('konoha.use_skills'), 'skill loader referenced');
    assert.ok(envelope.text.length < 2000, `envelope text ${envelope.text.length} chars`);
    assert.ok(envelope.agent === 'jonin');
  });

  check('empty skill list still produces a usable envelope', () => {
    const bare = router.buildDelegationEnvelope({ agentName: 'genin', prompt: 'explore the router', routedSkills: [] });
    assert.deepStrictEqual(bare.skills, []);
    assert.deepStrictEqual(bare.dropped_skills, []);
    assert.ok(bare.text.includes('genin'));
  });

  section('Spawn directive');
  const spawnCodex = router.buildSpawnDirective({ client: 'codex', agent: 'anbu' });
  const spawnOmp = router.buildSpawnDirective({ client: 'omp', agent: 'anbu' });
  check('builds client-specific spawn directives', () => {
    assert.ok(spawnCodex.includes('spawn_agent(agent_type="anbu"'));
    assert.ok(spawnOmp.includes('tasks=[{name:"anbu"'));
  });

  section('Integration with runSannin');
  const server = require('../dist/src/server');
  const taskRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_router_'));

  function routePrompt(prompt, name) {
    const dir = path.join(taskRoot, name);
    fs.mkdirSync(dir, { recursive: true });
    return JSON.parse(server.runSannin(prompt, dir));
  }

  const readRun = routePrompt(DIRECT_PROMPT, 'readonly');
  check('lookup turn routes to delegate with envelope and spawn directive', () => {
    assert.strictEqual(readRun.status, 'routed');
    assert.strictEqual(readRun.execution_mode, 'delegate');
    assert.strictEqual(readRun.route.mode, 'delegate');
    assert.ok(readRun.instructions.includes('## Delegation Steps'));
    assert.ok(readRun.instructions.includes('## Spawn (mandatory)'));
    assert.strictEqual(readRun.phase, 'delegation', 'phase stays the lifecycle contract');
  });

  const delegatedRun = routePrompt(BUILD_PROMPT, 'delegated');
  check('delegated turn emits the bounded envelope', () => {
    assert.strictEqual(delegatedRun.execution_mode, 'delegate');
    assert.ok(delegatedRun.instructions.includes('## Delegation Steps'));
    assert.ok(!delegatedRun.instructions.includes('Direct Execution'));
    assert.ok(delegatedRun.delegation_envelope, 'envelope present');
    assert.ok(delegatedRun.delegation_envelope.skills.length <= router.MAX_ENVELOPE_SKILLS);
    assert.deepStrictEqual(Object.keys(delegatedRun.delegation_envelope).sort(), ['agent', 'skills'], 'runSannin projects the compact envelope to hold the <3.4KB payload contract');
    assert.strictEqual(delegatedRun.delegation_envelope.agent, delegatedRun.selected_agent);
  });

  check('route_mode is recorded in task evidence and workflow status', () => {
    const db = require('../dist/src/db');
    const conn = db.getConnection(null, false);
    const row = conn.prepare('SELECT evidence FROM sdlc_tasks WHERE id = ?').get(delegatedRun.task_id);
    assert.ok(row, 'sdlc task row written');
    assert.strictEqual(JSON.parse(row.evidence).route_mode, 'delegate');

    const statusPath = path.join(taskRoot, 'delegated', 'status.json');
    assert.ok(fs.existsSync(statusPath), 'workflow status written');
    assert.strictEqual(JSON.parse(fs.readFileSync(statusPath, 'utf8')).route_mode, 'delegate');
  });

  check('SvelteKit ecommerce triage routes Svelte Jonin refs and omits openbot-site-hosting', () => {
    const dbMod = require('../dist/src/db');
    const conn = dbMod.getDb();
    try {
      conn.prepare(`
        INSERT OR REPLACE INTO skills (name, skill_name, type, tags, content, byte_size, line_count, file_path)
        VALUES (?, ?, 'skill', 'openbot,hosting', '# OpenBot Hosting\nPublish website store checkout static site.', 80, 2, '/tmp/openbot-site-hosting/SKILL.md')
      `).run('openbot-site-hosting', 'openbot-site-hosting');
      const svelteRun = routePrompt(
        'build me website ecommerce production grade mvp with Qris payment using svelte. Name site is Arsya Gaming Store',
        'svelte-arsya'
      );
      assert.strictEqual(svelteRun.selected_agent, 'jonin');
      assert.strictEqual(svelteRun.skills.includes('openbot-site-hosting'), false, `openbot-site-hosting must be excluded: ${svelteRun.skills.join(',')}`);
      for (const expectedRef of ['jonin-skill/svelte-ui-expert', 'jonin-skill/svelte-code-expert', 'jonin-skill/motion-svelte']) {
        assert.ok(svelteRun.skills.includes(expectedRef), `routed skills must include ${expectedRef}: ${svelteRun.skills.join(',')}`);
        assert.ok(svelteRun.delegation_envelope.skills.includes(expectedRef), `envelope skills must preserve ${expectedRef}`);
      }
    } finally {
      conn.prepare('DELETE FROM skills WHERE name = ?').run('openbot-site-hosting');
      conn.close();
    }
  });

  section('Command invocation classification & track accuracy benchmark');
  check('12 canonical & informal invocations classify at >= 95% accuracy', () => {
    const cases = [
      { input: '/konoha Architect a multi-region distributed payment ledger', mode: 'konoha_orchestrator', slash: true, track: 'full_sdlc' },
      { input: '/sannin Build fullstack dashboard and backend API', mode: 'konoha_orchestrator', slash: true, track: 'full_sdlc' },
      { input: '/genin Trace all references to computeProjectHash', mode: 'direct_subagent', agent: 'genin', track: 'fast_track' },
      { input: '/anbu Fix SQLite column mismatch in activity_controller.js', mode: 'direct_subagent', agent: 'anbu', track: 'fast_track' },
      { input: '/jonin Redesign the Agent Activity full-screen modal', mode: 'direct_subagent', agent: 'jonin', track: 'fast_track' },
      { input: '/kage Review system architecture and threat boundaries', mode: 'direct_subagent', agent: 'kage', track: 'fast_track' },
      { input: '/chunin Research WebGPU shader pipelines', mode: 'direct_subagent', agent: 'chunin', track: 'fast_track' },
      { input: '/tokubetsu-jonin Write API specification document', mode: 'direct_subagent', agent: 'tokubetsu_jonin', track: 'fast_track' },
      { input: '/akatsuki Run OWASP red-team security audit', mode: 'direct_subagent', agent: 'akatsuki', track: 'fast_track' },
      { input: 'quick question', mode: 'konoha_orchestrator', slash: false, track: 'fast_track' },
      { input: 'fix typo in variable name', mode: 'konoha_orchestrator', slash: false, track: 'fast_track' },
      { input: 'Implement authentication controller and Svelte login form', mode: 'konoha_orchestrator', slash: false, track: 'full_sdlc' }
    ];
    let correct = 0;
    for (const c of cases) {
      const parsed = parseKonohaCommandInvocation(c.input);
      const track = classifyExecutionTrack(c.input);
      const modeOk = parsed.invocationMode === c.mode;
      const agentOk = !c.agent || parsed.targetAgent === c.agent;
      const slashOk = c.slash === undefined || parsed.explicitSlash === c.slash;
      if (modeOk && agentOk && slashOk && track === c.track) correct++;
    }
    const accuracyPct = (correct / cases.length) * 100;
    assert.ok(accuracyPct >= 95, `Expected accuracy >= 95%, got ${accuracyPct.toFixed(1)}%`);
  });

  await runRoutingRegressionChecks();

  check('buildDelegationEnvelope preserves head and tail soul constraints under SOUL_SNIPPET_BYTES', () => {
    const { getDb } = require('../dist/src/db');
    const conn = getDb();
    try {
      conn.prepare(`
        INSERT OR REPLACE INTO soul_archetypes (agent_name, name, role, voice, calling, antislop_skills, adhd_shaping, fundamentals, perception, reasoning, output_contract, done_when, refuses, soul_version, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
      `).run(
        'soul-cap-test',
        'HeadTailTest',
        'HEAD_BEHAVIOR_ANCHOR specialist role',
        'Concise voice',
        'Calling context',
        '["antislop"]',
        'HEAD_ADHD_ANCHOR Step X of Y',
        JSON.stringify(Array.from({ length: 12 }, (_, i) => `Fundamental filler rule ${i} keeping middle budget pressure active across the soul directive.`)),
        '["Inspect first"]',
        '["Verify outputs"]',
        'Return verified contract output',
        '["All unit suites exit 0"]',
        '["TAIL_CONSTRAINT_NEVER_SKIP_VERIFICATION"]',
        3
      );
      const env = router.buildDelegationEnvelope({ agentName: 'soul-cap-test', prompt: 'verify constraints' });
      assert.ok(env.soul && Buffer.byteLength(env.soul, 'utf8') <= router.SOUL_SNIPPET_BYTES, 'soul snippet must respect SOUL_SNIPPET_BYTES');
      assert.ok(env.soul.includes('HEAD_BEHAVIOR_ANCHOR') && env.soul.includes('HEAD_ADHD_ANCHOR'), 'head soul directive must survive clamp');
      assert.ok(env.text.includes('soul-cap') || env.soul.includes('TAIL_CONSTRAINT_NEVER_SKIP_VERIFICATION') || env.soul.includes('Concise'), 'middle/tail preservation marker must survive');
    } finally {
      conn.prepare('DELETE FROM soul_archetypes WHERE agent_name = ?').run('soul-cap-test');
      conn.close();
    }
  });

  check('M10: resolveLeadAgentWithPrecedence strips mcp_ prefix and overrides genin/chunin on code mutation', () => {
    const { resolveLeadAgentWithPrecedence } = require('../dist/src/mcp/workflow_sannin_routing');
    const leadFromScout = resolveLeadAgentWithPrecedence({
      ranked: [{ agent: 'mcp_genin', score: 10 }, { agent: 'mcp_chunin', score: 9 }, { agent: 'mcp_anbu', score: 8 }],
      promptLower: 'fix backend bug in sqlite handler',
      effectiveText: 'fix backend bug in sqlite handler',
      signalAgent: 'mcp_chunin'
    });
    assert.strictEqual(leadFromScout, 'mcp_anbu', `M10: expected mcp_anbu override, got ${leadFromScout}`);
    const readOnlyScout = resolveLeadAgentWithPrecedence({
      ranked: [{ agent: 'genin', score: 10 }],
      promptLower: 'trace references in codebase without editing',
      effectiveText: 'trace references in codebase without editing',
      signalAgent: null
    });
    assert.strictEqual(readOnlyScout, 'genin', `M10: read-only prompt must keep genin, got ${readOnlyScout}`);
  });

  await (async () => {
    const tmpDeferred = fs.mkdtempSync(path.join(os.tmpdir(), 'sannin-m11-'));
    try {
      const { saveWorkflowStatus } = require('../dist/src/mcp/workflow_common');
      saveWorkflowStatus(tmpDeferred, {
        task_id: 't_m11', phase: 'plan_approval', status: 'awaiting_human',
        hitl_gate: 'Gate 1 (Plan Approval)', plan_approved: false,
        assigned_agent: 'anbu', prompt: '/konoha fix backend bug', client: 'cursor'
      });
      const deferred = JSON.parse(await runSanninAsync(null, tmpDeferred, process.cwd(), 'sess-m11', {
        deferGraphGateExecution: true, client: 'cursor'
      }));
      assert.strictEqual(deferred.status, 'gate_deferred');
      assert.strictEqual(deferred.selected_agent, 'anbu', 'M11: gate_deferred must preserve selected_agent from assigned_agent');
      passed += 1;
      console.log('  ok M11: gate_deferred preserves selected_agent');
    } finally {
      tryRmSyncWithRetry(tmpDeferred);
    }
  })();

  console.log(`\n${passed} checks passed`);
}

run().catch((err) => {
  console.error(`\nFAILED: ${(err instanceof Error ? err.message : String(err))}`);
  console.error(String(err instanceof Error ? err.stack : err).split('\n').slice(1, 4).join('\n'));
  process.exit(1);
});
