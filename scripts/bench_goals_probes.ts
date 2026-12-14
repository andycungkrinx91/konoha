'use strict';

/**
 * Isolated `os.tmpdir()` benchmark probes for Konoha goals:
 *   - Lost-in-the-Middle anchor preservation
 *   - ASD-STE100 + i-have-adhd discipline checks
 *   - Hybrid RAG (Tree-sitter WASM AST + SQLite FTS5 + Granite 97M + MiniLM rerank)
 *   - Project / Long-Term / Episodic Memory persistence & recall
 *   - Skills Retrieval (progressive disclosure + section slicing)
 *   - Genin AST ability (code_symbol, code_context, code_impact, code_related + genin_guard)
 */

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function measureLostInMiddlePillar(rootDir: string) {
  const { slicePreservingHeadMiddleTail } = require(path.join(rootDir, 'packages', 'kernel', 'dist', 'index.js'));
  const { personaMemory } = require(path.join(rootDir, 'packages', 'domain', 'dist', 'index.js'));

  const headNeedle = 'HEAD_NEEDLE_ALPHA_01';
  const middleNeedle = 'MIDDLE_NEEDLE_BETA_02';
  const tailNeedle = 'TAIL_NEEDLE_OMEGA_03';
  const padBlock = 'Context paragraph preserving prompt length across multi-turn execution.\n'.repeat(62);
  const longPrompt = [
    `${headNeedle}: Keep schema pinned.`,
    padBlock,
    `CRITICAL: ${middleNeedle}: ALWAYS enforce read-only guard.`,
    padBlock,
    `${tailNeedle}: Validate exit code 0.`
  ].join('\n');
  const budget = 600;

  const naiveSlice = longPrompt.slice(0, budget);
  const konohaSlice = slicePreservingHeadMiddleTail(longPrompt, budget, { markerLabel: 'plan-ref' }) as string;
  const needles = [headNeedle, middleNeedle, tailNeedle];
  const naiveHits = needles.filter((n) => naiveSlice.includes(n)).length;
  const konohaHits = needles.filter((n) => konohaSlice.includes(n)).length;

  const ordered = personaMemory.orderForZeroLostInTheMiddle([1, 2, 3, 4, 5]) as number[];
  const formatted = personaMemory.formatMemoriesForPrompt(
    [
      { memory_type: 'rule', content: 'Verified invariant with critical tail rule_tail_anchor_v2233', verification_status: 'confirmed' },
      { memory_type: 'fact', content: 'Speculative guessed item', verification_status: 'inferred' },
      { memory_type: 'fact', content: 'Disputed false claim excluded from prompt', verification_status: 'disputed' }
    ],
    4
  ) as string;

  return {
    prompt_chars: longPrompt.length,
    budget_chars: budget,
    naive_head_needles_preserved: naiveHits,
    naive_head_total_needles: needles.length,
    naive_head_pct: round2((naiveHits / needles.length) * 100),
    konoha_needles_preserved: konohaHits,
    konoha_total_needles: needles.length,
    konoha_pct: round2((konohaHits / needles.length) * 100),
    middle_anchor_present: konohaSlice.includes('[plan-ref:middle-anchor]'),
    tail_anchor_present: konohaSlice.includes('[plan-ref:tail-anchor]'),
    u_curve_ordering_ok: JSON.stringify(ordered) === JSON.stringify([1, 3, 5, 4, 2]),
    memory_tail_constraint_preserved: formatted.includes('rule_tail_anchor_v2233') && !formatted.includes('Disputed false claim')
  };
}

function measureDisciplinePillar(rootDir: string) {
  const { buildDisciplineContract, MAX_CONTRACT_BYTES } = require(path.join(rootDir, 'dist', 'src', 'mcp', 'discipline_contract'));
  const contractText = buildDisciplineContract() as string;
  const taskFormatPath = path.join(rootDir, 'src', 'templates', 'skills', 'konoha', 'references', 'task-format.md');
  const taskFormatText = fs.existsSync(taskFormatPath) ? fs.readFileSync(taskFormatPath, 'utf8') : '';
  const agentsYaml = fs.readFileSync(path.join(rootDir, 'src', 'templates', 'agents.yaml'), 'utf8');
  const adhdMatches = agentsYaml.match(/-\s*i-have-adhd\b/g) || [];

  return {
    bytes: Buffer.byteLength(contractText, 'utf8'),
    max_bytes: Number(MAX_CONTRACT_BYTES),
    has_asd_ste100: contractText.includes('ASD-STE100'),
    has_adhd_step_x_of_y: contractText.includes('Step X of Y'),
    has_list_cap_5: contractText.includes('Cap lists at 5'),
    has_next_action: contractText.includes('Lead with next runnable action'),
    has_surgical_bugfix_rule: contractText.includes('Surgical Bugfix Rule'),
    has_task_format_envelope:
      taskFormatText.includes('**Feedback') &&
      taskFormatText.includes('**Result') &&
      taskFormatText.includes('**Evidence'),
    agents_yaml_adhd_count: adhdMatches.length
  };
}

function mrrAndNdcg(hits: Array<{ relPath?: string }>, targetRelPath: string, k = 5) {
  const idx = hits.slice(0, k).findIndex((h) => h.relPath === targetRelPath);
  if (idx === -1) return { rr: 0, ndcg: 0 };
  const rank = idx + 1;
  return { rr: 1 / rank, ndcg: 1 / Math.log2(rank + 1) };
}

async function measureHybridRagPillar(tmpDir: string, rootDir: string) {
  const repoDir = path.join(tmpDir, 'hybrid_rag_repo');
  const scenarios: Array<[string, string]> = [
    ['src/security/hmac_signature_verifier.js', [
      "'use strict';",
      "const crypto = require('node:crypto');",
      'function validateWebhookDigest(secretKey, rawPayload, incomingTag) {',
      "  const mac = crypto.createHmac('sha256', secretKey).update(rawPayload).digest('hex');",
      '  return crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(incomingTag));',
      '}',
      'function verifyHeaderWindow(tsSeconds, skewLimit = 300) {',
      '  return Math.abs(Math.floor(Date.now() / 1000) - tsSeconds) <= skewLimit;',
      '}',
      'module.exports = { validateWebhookDigest, verifyHeaderWindow };'
    ].join('\n')],
    ['src/storage/wal_checkpoint_flusher.js', [
      "'use strict';",
      'function flushSqliteJournalFrames(conn) {',
      "  return conn.exec('PRAGMA wal_checkpoint(TRUNCATE);');",
      '}',
      'function ensureJournalPragma(conn) {',
      "  return conn.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');",
      '}',
      'module.exports = { flushSqliteJournalFrames, ensureJournalPragma };'
    ].join('\n')],
    ['src/auth/jwt_key_rotator.py', [
      'def cycle_asymmetric_signing_keys(keyring, active_kid):',
      '    """Publish next public JWKS key and retire expired certificates."""',
      '    return [k for k in keyring if k.id != active_kid]',
      '',
      'def verify_key_expiry(entry, now_epoch):',
      '    return entry.get("exp", 0) > now_epoch'
    ].join('\n')]
  ];
  for (const [rel, code] of scenarios) {
    const dest = path.join(repoDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, code, 'utf8');
  }
  for (let i = scenarios.length; i < 45; i += 1) {
    const isPy = i % 4 === 0;
    const dest = path.join(repoDir, `src/pkg_${i % 6}/module_${i}.${isPy ? 'py' : 'js'}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const body = isPy
      ? `def process_record_${i}(item_id: int) -> dict:\n    return {"id": item_id, "idx": ${i}}\n`
      : `function processTask${i}(payload) {\n  return { ok: true, id: payload && payload.id, idx: ${i} };\n}\nmodule.exports = { processTask${i} };\n`;
    fs.writeFileSync(dest, body, 'utf8');
  }

  const db = require(path.join(rootDir, 'dist', 'src', 'db'));
  const { swallow } = require(path.join(rootDir, 'packages', 'kernel', 'dist', 'swallowed_error.js'));
  const vectorPipeline = require(path.join(rootDir, 'packages', 'kernel', 'dist', 'index.js'));
  const codeIntelConfig = require(path.join(rootDir, 'dist', 'src', 'code_intel', 'config'));
  const { indexRepositoryAsync } = require(path.join(rootDir, 'dist', 'src', 'code_intel', 'indexer'));
  const query = require(path.join(rootDir, 'dist', 'src', 'code_intel', 'query'));
  const { countTiktoken } = require(path.join(rootDir, 'dist', 'src', 'token_sampler'));

  const conn = db.getConnection(path.join(tmpDir, 'hybrid_rag.db'));
  try {
    db.setupSchema(conn);
    let semanticActive = Boolean(vectorPipeline.getRuntimeStatus().available);
    let idxRes;
    try {
      idxRes = await indexRepositoryAsync({ rootPath: repoDir, conn, verify: 'strict', embed: semanticActive });
    } catch (err) {
      swallow(err, 'bench_goals_probes:hybrid_embed_fallback');
      semanticActive = false;
      idxRes = await indexRepositoryAsync({ rootPath: repoDir, conn, verify: 'strict', embed: false });
    }

    const evalQueries = [
      { q: 'cryptographic message authentication digest verification', target: 'src/security/hmac_signature_verifier.js' },
      { q: 'persist sqlite write ahead journal pages cleanly', target: 'src/storage/wal_checkpoint_flusher.js' },
      { q: 'rotate public jwks asymmetric credentials', target: 'src/auth/jwt_key_rotator.py' }
    ];
    let lexRr = 0;
    let lexNdcg = 0;
    let hybRr = 0;
    let hybNdcg = 0;
    let snippetBytes = 0;
    let snippetTokens = 0;
    const matchedFiles = new Set<string>();

    for (const item of evalQueries) {
      const lex = query.search({ query: item.q, conn, rootPath: repoDir, limit: 5, semantic: false, rerank: false }) as {
        hits: Array<{ relPath: string }>;
      };
      const lm = mrrAndNdcg(lex.hits, item.target, 5);
      lexRr += lm.rr;
      lexNdcg += lm.ndcg;

      const hyb = await query.searchAsync({
        query: item.q,
        conn,
        rootPath: repoDir,
        limit: 5,
        semantic: semanticActive,
        rerank: semanticActive
      }) as { hits: Array<{ relPath: string; snippet?: string }> };
      const hm = mrrAndNdcg(hyb.hits, item.target, 5);
      hybRr += hm.rr;
      hybNdcg += hm.ndcg;

      for (const h of hyb.hits.slice(0, 1)) {
        const s = String(h.snippet || '');
        snippetBytes += Buffer.byteLength(s, 'utf8');
        snippetTokens += countTiktoken(s, { pureJsOnly: true });
        if (h.relPath) matchedFiles.add(h.relPath);
      }
    }

    let sourceBytes = 0;
    let sourceTokens = 0;
    for (const rel of matchedFiles) {
      const raw = fs.readFileSync(path.join(repoDir, rel), 'utf8');
      sourceBytes += Buffer.byteLength(raw, 'utf8');
      sourceTokens += countTiktoken(raw, { pureJsOnly: true });
    }
    if (sourceBytes === 0) {
      for (const [rel] of scenarios) {
        const raw = fs.readFileSync(path.join(repoDir, rel), 'utf8');
        sourceBytes += Buffer.byteLength(raw, 'utf8');
        sourceTokens += countTiktoken(raw, { pureJsOnly: true });
      }
    }

    return {
      semantic_active: semanticActive,
      synthetic_files: Number(idxRes.files || 45),
      symbols: Number(idxRes.symbols || 0),
      chunks: Number(idxRes.chunks || 0),
      embedded_chunks: Number(idxRes.embeddedChunks || 0),
      lexical_mrr_at_5: round3(lexRr / evalQueries.length),
      lexical_ndcg_at_5: round3(lexNdcg / evalQueries.length),
      hybrid_mrr_at_5: round3(hybRr / evalQueries.length),
      hybrid_ndcg_at_5: round3(hybNdcg / evalQueries.length),
      snippet_bytes: snippetBytes,
      source_file_bytes: sourceBytes,
      snippet_reduction_pct: sourceBytes > 0 ? round2((1 - snippetBytes / sourceBytes) * 100) : 0,
      snippet_tokens: snippetTokens,
      source_file_tokens: sourceTokens,
      token_reduction_pct: sourceTokens > 0 ? round2((1 - snippetTokens / sourceTokens) * 100) : 0,
      chunk_max_lines: Number(codeIntelConfig.CHUNK_MAX_LINES),
      chunk_max_chars: Number(codeIntelConfig.CHUNK_MAX_CHARS),
      search_max_hits: Number(codeIntelConfig.SEARCH_MAX_HITS),
      search_snippet_max_chars: Number(codeIntelConfig.SEARCH_SNIPPET_MAX_CHARS)
    };
  } finally {
    try {
      conn.close();
    } catch (err) {
      swallow(err, 'bench_goals_probes:close_hybrid_rag_db');
    }
  }
}

function measureMemoryPillar(tmpDir: string, rootDir: string) {
  const db = require(path.join(rootDir, 'dist', 'src', 'db'));
  const { personaMemory } = require(path.join(rootDir, 'packages', 'domain', 'dist', 'index.js'));
  const { setupSchema } = require(path.join(rootDir, 'packages', 'kernel', 'dist', 'index.js')).dbSchemaFacade;
  const runtimeState = require(path.join(rootDir, 'dist', 'src', 'mcp', 'runtime_state'));
  const { getProjectContext, saveProjectContext, queryProjectMemory } = require(path.join(rootDir, 'dist', 'src', 'mcp', 'memory_project_store'));
  const { dispatchPersonaMemory } = require(path.join(rootDir, 'dist', 'src', 'mcp', 'persona_memory_dispatch'));

  const memDbPath = path.join(tmpDir, 'memory_probe.db');
  const projA = path.join(tmpDir, 'mem_proj_a');
  const projB = path.join(tmpDir, 'mem_proj_b');
  fs.mkdirSync(projA, { recursive: true });
  fs.mkdirSync(projB, { recursive: true });
  fs.writeFileSync(path.join(projA, 'package.json'), JSON.stringify({ name: 'konoha-mem-probe' }), 'utf8');

  const prevDb = db.DB_PATH;
  const prevPMDb = personaMemory.DB_PATH;
  const prevWs = typeof runtimeState.getWorkspaceRoot === 'function' ? runtimeState.getWorkspaceRoot() : null;
  db.DB_PATH = memDbPath;
  personaMemory.DB_PATH = memDbPath;
  runtimeState.setWorkspaceRoot(projA);

  try {
    const connInit = db.getDb(memDbPath);
    setupSchema(connInit);
    connInit.close();

    const summary = 'Konoha v2.2.33 enforces SQLite WAL mode and bounded recall. CRITICAL_MEMORY_SUMMARY_TAIL';
    saveProjectContext(projA, summary, { runtime: 'Node24', db: 'sqlite' }, 'sess_mem_1');

    const saveRule = JSON.parse(dispatchPersonaMemory('save_persona_memory', {
      agent_name: 'anbu',
      memory_type: 'rule',
      title: 'PgBouncer Transaction Pooling',
      content: 'Use pgbouncer transaction pooling with max_client_conn=500 and tail anchor MEM_TAIL_2233.',
      project_path: projA,
      session_id: 'sess_mem_1',
      verification_status: 'confirmed'
    }, 'anbu') || '{}') as { status?: string; id?: string };

    const saveEp = JSON.parse(dispatchPersonaMemory('save_persona_memory', {
      agent_name: 'anbu',
      memory_type: 'episodic',
      title: 'Rollback Lesson',
      content: 'Always verify backup integrity before sqlite restore dry run.',
      project_path: projA,
      session_id: 'sess_mem_1'
    }, 'anbu') || '{}') as { status?: string; id?: string };

    dispatchPersonaMemory('save_persona_memory', {
      agent_name: 'jonin',
      memory_type: 'rule',
      title: 'Other Project Isolation',
      content: 'Ruby crimson palette reserved strictly for isolated project B.',
      project_path: projB,
      session_id: 'sess_mem_b'
    }, 'jonin');

    // Reopen check via fresh getProjectContext / queryProjectMemory across sessions
    const ctxOut = JSON.parse(getProjectContext(projA, 'sess_mem_1')) as { profile?: { context_summary?: string } };
    const persistedOk = Boolean(ctxOut.profile?.context_summary?.includes('SQLite WAL mode'));

    const qRuleRaw = queryProjectMemory('pgbouncer transaction pooling', projA, 'anbu', 'rule', 5, 'sess_mem_1') as string;
    const qRule = JSON.parse(qRuleRaw) as { memories?: Array<{ id?: string; content?: string }> };
    const hit1 = Boolean(qRule.memories?.some((m) => m.id === saveRule.id));

    const qEpRaw = dispatchPersonaMemory('query_persona_memory', {
      agent_name: 'anbu',
      query: 'backup integrity sqlite restore',
      project_path: projA,
      all_sessions: true
    }, 'anbu') || '{}';
    const qEp = JSON.parse(qEpRaw) as { memories?: Array<{ id?: string }> };
    const hit2 = Boolean(qEp.memories?.some((m) => m.id === saveEp.id));

    const qCrossRaw = queryProjectMemory('Ruby crimson palette', projA, 'anbu', null, 5, 'sess_mem_1') as string;
    const qCross = JSON.parse(qCrossRaw) as { memories?: unknown[] };
    const zeroCrossHit = (qCross.memories || []).length === 0;

    const listed = JSON.parse(dispatchPersonaMemory('list_persona_memories', {
      agent_name: 'anbu',
      project_path: projA,
      all_sessions: true
    }, 'anbu') || '{}') as { count?: number };
    const deleted = JSON.parse(dispatchPersonaMemory('delete_persona_memory', { id: saveEp.id }, 'anbu') || '{}') as { status?: string };
    const crudOk = saveRule.status === 'saved' && saveEp.status === 'saved' && (listed.count || 0) >= 2 && deleted.status === 'deleted';

    const formattedTail = personaMemory.formatMemoriesForPrompt(qRule.memories || [], 3) as string;
    const tailOk = formattedTail.includes('MEM_TAIL_2233');

    const rawTranscript = 'Historical session log entry discussing PgBouncer, WAL checkpoints, and restore tests. '.repeat(140);
    const boundedBytes = Buffer.byteLength(qRuleRaw, 'utf8');
    const rawBytes = Buffer.byteLength(rawTranscript, 'utf8');
    const queriesPassed = (hit1 ? 1 : 0) + (hit2 ? 1 : 0);

    return {
      project_context_persisted_across_reopen: persistedOk,
      recall_queries_passed: queriesPassed,
      recall_queries_total: 2,
      recall_accuracy_pct: round2((queriesPassed / 2) * 100),
      zero_hallucination_miss_ok: zeroCrossHit,
      persona_crud_lifecycle_ok: crudOk,
      tail_constraint_preserved: tailOk,
      bounded_recall_bytes: boundedBytes,
      raw_transcript_bytes: rawBytes,
      payload_reduction_pct: round2((1 - boundedBytes / rawBytes) * 100)
    };
  } finally {
    db.DB_PATH = prevDb;
    personaMemory.DB_PATH = prevPMDb;
    if (prevWs) runtimeState.setWorkspaceRoot(prevWs);
  }
}

function measureSkillsRetrievalPillar(tmpDir: string, rootDir: string) {
  const db = require(path.join(rootDir, 'dist', 'src', 'db'));
  const { setupSchema } = require(path.join(rootDir, 'packages', 'kernel', 'dist', 'index.js')).dbSchemaFacade;
  const runtimeState = require(path.join(rootDir, 'dist', 'src', 'mcp', 'runtime_state'));
  const { getSkill, findSkill, clearSkillQueryCache } = require(path.join(rootDir, 'dist', 'src', 'mcp', 'skills'));
  const { countTiktoken } = require(path.join(rootDir, 'dist', 'src', 'token_sampler'));

  const skillsDbPath = path.join(tmpDir, 'skills_probe.db');
  const prevDb = db.DB_PATH;
  const prevWs = typeof runtimeState.getWorkspaceRoot === 'function' ? runtimeState.getWorkspaceRoot() : null;
  db.DB_PATH = skillsDbPath;
  runtimeState.setWorkspaceRoot(tmpDir);
  if (typeof clearSkillQueryCache === 'function') clearSkillQueryCache();

  const skillFiles: Array<{ name: string; skillName: string; type: string; tags: string; relPath: string }> = [
    { name: 'konoha', skillName: 'konoha', type: 'skill', tags: 'konoha,orchestrator,mcp', relPath: 'src/templates/skills/konoha/SKILL.md' },
    { name: 'konoha/contract', skillName: 'konoha', type: 'reference', tags: 'contract,rules,canonical,repository', relPath: 'src/templates/skills/konoha/references/contract.md' },
    { name: 'konoha/task-format', skillName: 'konoha', type: 'reference', tags: 'task-format,feedback,result,envelope', relPath: 'src/templates/skills/konoha/references/task-format.md' },
    { name: 'tokubetsu-jonin-skill', skillName: 'tokubetsu-jonin-skill', type: 'skill', tags: 'docs,docx,pdf,xlsx,pptx,technical-writing', relPath: 'src/templates/skills/tokubetsu-jonin-skill/SKILL.md' },
    { name: 'akatsuki-skill', skillName: 'akatsuki-skill', type: 'skill', tags: 'security,red-team,blue-team,audit,pentest', relPath: 'src/templates/skills/akatsuki-skill/SKILL.md' },
    { name: 'anbu-skill', skillName: 'anbu-skill', type: 'skill', tags: 'backend,devops,bugfix,hardening', relPath: 'src/templates/skills/anbu-skill/SKILL.md' },
    { name: 'antislop', skillName: 'antislop', type: 'skill', tags: 'anti-slop,slop,filler,clean-code', relPath: 'src/templates/skills/antislop/SKILL.md' },
    { name: 'i-have-adhd', skillName: 'i-have-adhd', type: 'skill', tags: 'adhd,pacing,ste100,steps', relPath: 'src/templates/skills/i-have-adhd/SKILL.md' },
    { name: 'genin-skill', skillName: 'genin-skill', type: 'skill', tags: 'exploration,codebase,read-only', relPath: 'src/templates/skills/genin-skill/SKILL.md' },
    { name: 'kage-skill', skillName: 'kage-skill', type: 'skill', tags: 'architecture,review,gate,confidence', relPath: 'src/templates/skills/kage-skill/SKILL.md' },
    { name: 'chunin-skill', skillName: 'chunin-skill', type: 'skill', tags: 'research,intel,citations', relPath: 'src/templates/skills/chunin-skill/SKILL.md' },
    { name: 'jonin-skill', skillName: 'jonin-skill', type: 'skill', tags: 'frontend,ui,design', relPath: 'src/templates/skills/jonin-skill/SKILL.md' },
    { name: 'sannin-skill', skillName: 'sannin-skill', type: 'skill', tags: 'routing,orchestration,triage', relPath: 'src/templates/skills/sannin-skill/SKILL.md' }
  ];

  try {
    const conn = db.getDb(skillsDbPath);
    let fullCorpusBytes = 0;
    let fullCorpusText = '';
    try {
      setupSchema(conn);
      const ins = conn.prepare(`
        INSERT INTO skills (name, skill_name, type, tags, content, byte_size, line_count, file_path)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const s of skillFiles) {
        const abs = path.join(rootDir, s.relPath);
        const content = fs.readFileSync(abs, 'utf8');
        const byteSize = Buffer.byteLength(content, 'utf8');
        fullCorpusBytes += byteSize;
        fullCorpusText += `${content}\n`;
        ins.run(s.name, s.skillName, s.type, s.tags, content, byteSize, content.split('\n').length, abs);
      }
    } finally {
      conn.close();
    }

    const queries = [
      { q: 'canonical repository rules contract', expected: 'konoha/contract' },
      { q: 'docx pdf xlsx technical writing', expected: 'tokubetsu-jonin-skill' },
      { q: 'red-team blue-team security audit', expected: 'akatsuki-skill' },
      { q: 'backend devops bug fixing', expected: 'anbu-skill' },
      { q: 'anti slop filler clean code', expected: 'antislop' }
    ];
    let top1 = 0;
    let top3 = 0;
    for (const item of queries) {
      const res = JSON.parse(findSkill(item.q, 3)) as { results?: Array<{ name?: string }> };
      const names = (res.results || []).map((r) => String(r.name || ''));
      if (names[0] === item.expected) top1 += 1;
      if (names.includes(item.expected)) top3 += 1;
    }

    const sliceRaw = getSkill('konoha/contract', { section: 'Message Format' }) as string;
    const sliceObj = JSON.parse(sliceRaw) as { content?: string };
    const sliceContent = String(sliceObj.content || sliceRaw);
    const sliceBytes = Buffer.byteLength(sliceContent, 'utf8');
    const sliceTokens = countTiktoken(sliceContent, { pureJsOnly: true });
    const fullTokens = countTiktoken(fullCorpusText, { pureJsOnly: true });

    return {
      indexed_skills_count: skillFiles.length,
      queries_tested: queries.length,
      top1_hits: top1,
      top3_hits: top3,
      top1_recall_pct: round2((top1 / queries.length) * 100),
      top3_recall_pct: round2((top3 / queries.length) * 100),
      section_slice_bytes: sliceBytes,
      full_corpus_bytes: fullCorpusBytes,
      byte_reduction_pct: round2((1 - sliceBytes / fullCorpusBytes) * 100),
      section_slice_tokens: sliceTokens,
      full_corpus_tokens: fullTokens,
      token_reduction_pct: round2((1 - sliceTokens / fullTokens) * 100)
    };
  } finally {
    if (typeof clearSkillQueryCache === 'function') clearSkillQueryCache();
    db.DB_PATH = prevDb;
    if (prevWs) runtimeState.setWorkspaceRoot(prevWs);
  }
}

function measureGeninAstPillar(tmpDir: string, rootDir: string) {
  const db = require(path.join(rootDir, 'dist', 'src', 'db'));
  const { setupSchema } = require(path.join(rootDir, 'packages', 'kernel', 'dist', 'index.js')).dbSchemaFacade;
  const codeIntelTools = require(path.join(rootDir, 'dist', 'src', 'code_intel', 'tools'));
  const router = require(path.join(rootDir, 'dist', 'src', 'file_tools_router'));
  const geninGuard = require(path.join(rootDir, 'dist', 'src', 'mcp', 'genin_guard'));

  const astRepo = path.join(tmpDir, 'genin_ast_repo');
  const files: Array<[string, string]> = [
    ['src/crypto/signer.ts', [
      "import * as crypto from 'node:crypto';",
      'export function computeTokenDigest(secret: string, body: string): string {',
      "  return crypto.createHmac('sha256', secret).update(body).digest('hex');",
      '}',
      'export function verifyConstantTime(a: string, b: string): boolean {',
      '  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));',
      '}'
    ].join('\n')],
    ['src/api/webhook.ts', [
      "import { computeTokenDigest, verifyConstantTime } from '../crypto/signer';",
      'export function handleWebhook(secret: string, payload: string, sig: string): boolean {',
      '  const expected = computeTokenDigest(secret, payload);',
      '  return verifyConstantTime(expected, sig);',
      '}'
    ].join('\n')],
    ['src/jobs/audit.ts', [
      "import { handleWebhook } from '../api/webhook';",
      'export function runAuditJob(items: Array<{ secret: string; body: string; sig: string }>): number {',
      '  return items.filter((i) => handleWebhook(i.secret, i.body, i.sig)).length;',
      '}'
    ].join('\n')],
    ['src/utils/format.ts', 'export function formatSummaryLine(id: string, ok: boolean): string { return `${id}:${ok}`; }\n'],
    ['src/worker/queue.py', 'def enqueue_job(job_id: str) -> dict:\n    return {"job_id": job_id, "queued": True}\n']
  ];
  let fullFilesBytes = 0;
  for (const [rel, code] of files) {
    const dest = path.join(astRepo, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, code, 'utf8');
    fullFilesBytes += Buffer.byteLength(code, 'utf8');
  }

  const astDbPath = path.join(tmpDir, 'genin_ast.db');
  const prevDb = db.DB_PATH;
  const prevWs = typeof router.getWorkspaceRoot === 'function' ? router.getWorkspaceRoot() : rootDir;
  db.DB_PATH = astDbPath;
  router.setWorkspaceRoot(astRepo);

  try {
    const conn = db.getDb(astDbPath);
    setupSchema(conn);
    conn.close();

    codeIntelTools.code_index({ root: astRepo, embed: false });
    const sym1 = codeIntelTools.code_symbol({ name: 'computeTokenDigest', root: astRepo }) as {
      symbols?: Array<{ path?: string; name?: string }>;
    };
    const sym2 = codeIntelTools.code_symbol({ name: 'handleWebhook', root: astRepo }) as {
      symbols?: Array<{ path?: string; name?: string }>;
    };
    const symPassed =
      (sym1.symbols?.some((s) => s.path === 'src/crypto/signer.ts') ? 1 : 0) +
      (sym2.symbols?.some((s) => s.path === 'src/api/webhook.ts') ? 1 : 0);

    const imp = codeIntelTools.code_impact({ name: 'computeTokenDigest', root: astRepo }) as {
      dependents?: Array<{ path?: string }>;
    };
    const impactPassed = imp.dependents?.some((d) => d.path === 'src/api/webhook.ts') ? 1 : 0;

    const rel = codeIntelTools.code_related({ file: 'src/api/webhook.ts', root: astRepo, semantic: false, rerank: false }) as {
      related?: Array<{ path?: string }>;
    };
    const relatedPassed = rel.related?.some((r) => r.path === 'src/crypto/signer.ts' || r.path === 'src/jobs/audit.ts') ? 1 : 0;

    const ctx = codeIntelTools.code_context({ file: 'src/crypto/signer.ts', start_line: 1, end_line: 4, root: astRepo }) as {
      content?: string;
    };
    const astCtxBytes = Buffer.byteLength(String(ctx.content || ''), 'utf8');

    const mutatingTools = (geninGuard.GENIN_BLOCKED_TOOLS as string[]).filter(
      (t) => t !== 'aislop_fix' && t !== 'aislop_baseline'
    );
    let blockedOk = 0;
    for (const tool of mutatingTools) {
      const prep = router.prepareToolCall(tool, { agent: 'genin' }) as { error?: string | null };
      if (prep.error) blockedOk += 1;
    }
    const astReadOnlyCalls: Array<[string, Record<string, unknown>]> = [
      ['code_search', { query: 'computeTokenDigest', root: astRepo }],
      ['code_symbol', { name: 'computeTokenDigest', root: astRepo }],
      ['code_context', { file: 'src/crypto/signer.ts', root: astRepo }],
      ['code_impact', { name: 'computeTokenDigest', root: astRepo }],
      ['code_related', { file: 'src/api/webhook.ts', root: astRepo }],
      ['read_file_head', { path: 'src/crypto/signer.ts', max_lines: 4 }]
    ];
    let allowedOk = 0;
    for (const [tool, args] of astReadOnlyCalls) {
      const prep = router.prepareToolCall(tool, { ...args, agent: 'genin' }) as { error?: string | null };
      if (prep.error === null) allowedOk += 1;
    }

    const totalChecks = 4;
    const passedChecks = symPassed + impactPassed + relatedPassed;
    return {
      files_indexed: files.length,
      symbol_lookup_passed: symPassed,
      symbol_lookup_total: 2,
      impact_callers_passed: impactPassed,
      impact_callers_total: 1,
      related_passed: relatedPassed,
      related_total: 1,
      overall_accuracy_pct: round2((passedChecks / totalChecks) * 100),
      ast_context_bytes: astCtxBytes,
      full_files_bytes: fullFilesBytes,
      byte_reduction_pct: round2((1 - astCtxBytes / fullFilesBytes) * 100),
      blocked_mutating_tools: blockedOk,
      total_mutating_tools: mutatingTools.length,
      allowed_readonly_ast_tools: allowedOk,
      total_readonly_ast_tools: astReadOnlyCalls.length
    };
  } finally {
    db.DB_PATH = prevDb;
    router.setWorkspaceRoot(prevWs || rootDir);
  }
}

module.exports = {
  measureLostInMiddlePillar,
  measureDisciplinePillar,
  measureHybridRagPillar,
  measureMemoryPillar,
  measureSkillsRetrievalPillar,
  measureGeninAstPillar
};
