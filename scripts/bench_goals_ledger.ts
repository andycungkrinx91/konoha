'use strict';

/**
 * Dynamic release version resolver, goal-ledger builder, and validator for
 * `scripts/bench_goals.ts` and `scripts/generate_benchmark.ts`.
 */

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { spawnSync } = require('node:child_process') as typeof import('node:child_process');

const DEFAULT_ROOT = path.resolve(__dirname, '..');
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const BRANCH_SEMVER_RE = /(?:^|\/)v?(\d+\.\d+\.\d+)$/;

export type EvidenceTier =
  | 'measured_deterministic'
  | 'measured_hybrid_rag'
  | 'measured_live_provider_dated'
  | 'verified_guardrail'
  | 'unproven_not_yet_measured';

const ALLOWED_EVIDENCE_TIERS = new Set<EvidenceTier>([
  'measured_deterministic',
  'measured_hybrid_rag',
  'measured_live_provider_dated',
  'verified_guardrail',
  'unproven_not_yet_measured'
]);

export interface GoalLedgerEntry {
  id: string;
  goal: string;
  evidence_tier: EvidenceTier;
  measured_result: string;
  reproduce_cmd: string;
  unproven_or_limits: string;
}

export interface GoalsPillarsSnapshot {
  token_saving: {
    tokenizer: string;
    surfaces: Array<{
      surface: string;
      raw_bytes: number;
      returned_bytes: number;
      byte_reduction_pct: number;
      raw_tokens: number;
      returned_tokens: number;
      token_reduction_pct: number;
    }>;
    combined_raw_bytes: number;
    combined_returned_bytes: number;
    combined_byte_reduction_pct: number;
    combined_raw_tokens: number;
    combined_returned_tokens: number;
    combined_token_reduction_pct: number;
  };
  accuracy: {
    paired_task_trust_pct: number;
    paired_task_ablation_aislop_pct: number;
    combined_tracks_accuracy: string;
    hybrid_rag_mrr_at_5: number;
    hybrid_rag_ndcg_at_5: number;
    skills_top3_recall_pct: number;
    memory_recall_pct: number;
    genin_ast_accuracy_pct: number;
  };
  lost_in_middle: {
    prompt_chars: number;
    budget_chars: number;
    naive_head_needles_preserved: number;
    naive_head_total_needles: number;
    naive_head_pct: number;
    konoha_needles_preserved: number;
    konoha_total_needles: number;
    konoha_pct: number;
    middle_anchor_present: boolean;
    tail_anchor_present: boolean;
    u_curve_ordering_ok: boolean;
    memory_tail_constraint_preserved: boolean;
  };
  discipline: {
    bytes: number;
    max_bytes: number;
    has_asd_ste100: boolean;
    has_adhd_step_x_of_y: boolean;
    has_list_cap_5: boolean;
    has_next_action: boolean;
    has_surgical_bugfix_rule: boolean;
    has_task_format_envelope: boolean;
    agents_yaml_adhd_count: number;
  };
  hybrid_rag: {
    semantic_active: boolean;
    synthetic_files: number;
    symbols: number;
    chunks: number;
    embedded_chunks: number;
    lexical_mrr_at_5: number;
    lexical_ndcg_at_5: number;
    hybrid_mrr_at_5: number;
    hybrid_ndcg_at_5: number;
    snippet_bytes: number;
    source_file_bytes: number;
    snippet_reduction_pct: number;
    snippet_tokens: number;
    source_file_tokens: number;
    token_reduction_pct: number;
    chunk_max_lines: number;
    chunk_max_chars: number;
    search_max_hits: number;
    search_snippet_max_chars: number;
  };
  memory: {
    project_context_persisted_across_reopen: boolean;
    recall_queries_passed: number;
    recall_queries_total: number;
    recall_accuracy_pct: number;
    zero_hallucination_miss_ok: boolean;
    persona_crud_lifecycle_ok: boolean;
    tail_constraint_preserved: boolean;
    bounded_recall_bytes: number;
    raw_transcript_bytes: number;
    payload_reduction_pct: number;
  };
  skills_retrieval: {
    indexed_skills_count: number;
    queries_tested: number;
    top1_hits: number;
    top3_hits: number;
    top1_recall_pct: number;
    top3_recall_pct: number;
    section_slice_bytes: number;
    full_corpus_bytes: number;
    byte_reduction_pct: number;
    section_slice_tokens: number;
    full_corpus_tokens: number;
    token_reduction_pct: number;
  };
  genin_ast: {
    files_indexed: number;
    symbol_lookup_passed: number;
    symbol_lookup_total: number;
    impact_callers_passed: number;
    impact_callers_total: number;
    related_passed: number;
    related_total: number;
    overall_accuracy_pct: number;
    ast_context_bytes: number;
    full_files_bytes: number;
    byte_reduction_pct: number;
    blocked_mutating_tools: number;
    total_mutating_tools: number;
    allowed_readonly_ast_tools: number;
    total_readonly_ast_tools: number;
  };
  router_latency: {
    runs: number;
    canonical_tools: number;
    cold_require_ms_median: number;
    cold_require_ms_samples: number[];
    dispatch_iterations: number;
    dispatch_total_ms: number;
    dispatch_per_call_ms: number;
    dispatch_ok: number;
    isolation: {
      domain_barrel_loaded_on_require: boolean;
      vector_pipeline_loaded_on_require: boolean;
      crypto_vault_loaded_on_require: boolean;
      sqlite_driver_loaded_on_require: boolean;
      domain_barrel_loaded_after_head: boolean;
      vector_pipeline_loaded_after_head: boolean;
      crypto_vault_loaded_after_head: boolean;
      sqlite_driver_loaded_after_head: boolean;
      all_isolated: boolean;
    };
    prepare_tool_call_genin_guard_enforced: boolean;
  };
  context_and_quota: {
    manifest_tools: number;
    manifest_bytes: number;
    manifest_wire_cap_bytes: number;
    core_profile_tools: number;
    core_profile_bytes: number;
    contract_head_worst_bytes: number;
    contract_head_cap_bytes: number;
    contract_clients_count: number;
    subagent_contract_bytes: number;
    skill_entry_bytes: number;
    skill_entry_cap_bytes: number;
    subagent_prompt_ceiling_bytes: number;
    q1_mirror_dedupe: {
      canonical_gemini_contract_count: number;
      canonical_agents_contract_count: number;
      legacy_config_gemini_cleaned: boolean;
      legacy_config_agents_cleaned: boolean;
      user_prose_preserved: boolean;
      codex_secondary_clean: boolean;
    };
    q3_gate1_compaction: {
      threshold_chars: number;
      cap_bytes: number;
      clients_tested: number;
      max_payload_bytes: number;
      all_omitted_inline_plan: boolean;
      all_within_budget: boolean;
    };
  };
  rtk_shell_filter: {
    rtk_available: boolean;
    plain_bytes: number;
    filtered_bytes: number;
    reduction_pct: number;
    plain_tokens: number;
    filtered_tokens: number;
    token_reduction_pct: number;
    exit_code_preserved: boolean;
  };
  quality_gates: {
    max_advisor_turn_tokens: number;
    docs_ai_detector_target: string;
    docs_ai_detector_score: number;
    docs_ai_detector_zerogpt_risk: number;
    docs_ai_detector_flagged_paragraphs: number;
    hidden_errors_scanned_files_findings: number;
  };
  orchestration_security_reliability: {
    clients_parity: {
      vault_clients_count: number;
      contract_clients_count: number;
      clients: string[];
    };
    fixed_timeouts: {
      embed_seconds: number;
      migrate_seconds: number;
      installer_seconds: number;
    };
    layer_boundaries: {
      packages: number;
      workspace_edges: number;
      cross_domain_edges: number;
      violating_edges: number;
      unclassified_edges: number;
    };
    sqlite_notadb_recovery: {
      detected_notadb: boolean;
      corrupt_file_preserved: boolean;
      vault_sidecar_preserved: boolean;
    };
    vault_perimeter: {
      allowed_actions_count: number;
      blocked_actions_count: number;
      dot_protected_filenames_count: number;
    };
  };
}

function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10));
  const pb = b.split('.').map((n) => Number.parseInt(n, 10));
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

function resolveReleaseVersion(rootDir: string = DEFAULT_ROOT): string {
  const envVer = String(process.env.KONOHA_RELEASE_VERSION || '').trim();
  if (SEMVER_RE.test(envVer)) return envVer;

  const pkgPath = path.join(rootDir, 'package.json');
  const pkgVer = String((JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { version?: string }).version || '0.0.0').trim();

  const branchRes = spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd: rootDir,
    encoding: 'utf8',
    timeout: 4000
  });
  if (branchRes.status === 0) {
    const m = BRANCH_SEMVER_RE.exec(String(branchRes.stdout || '').trim());
    if (m && SEMVER_RE.test(m[1]) && (!SEMVER_RE.test(pkgVer) || compareSemver(m[1], pkgVer) > 0)) {
      return m[1];
    }
  }

  const goalsPath = path.join(rootDir, 'docs', 'benchmarks', 'konoha-goals-benchmark.json');
  if (fs.existsSync(goalsPath)) {
    try {
      const saved = JSON.parse(fs.readFileSync(goalsPath, 'utf8')) as { release_version?: unknown };
      const relVer = typeof saved.release_version === 'string' ? saved.release_version.trim() : '';
      if (SEMVER_RE.test(relVer) && (!SEMVER_RE.test(pkgVer) || compareSemver(relVer, pkgVer) > 0)) {
        return relVer;
      }
    } catch (err) {
      process.stderr.write(`[resolveReleaseVersion] failed reading ${goalsPath}: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }
  return pkgVer;
}

const EXPECTED_GOAL_IDS = [
  'G01_token_saving',
  'G02_accuracy',
  'G03_zero_lost_in_middle',
  'G04_asd_ste100_adhd_pacing',
  'G05_hybrid_rag',
  'G06_project_longterm_episodic_memory',
  'G07_skills_retrieval',
  'G08_ast_in_genin_ability',
  'G09_mcp_schema_and_lazy_surface',
  'G10_rtk_shell_filtering',
  'G11_cold_start_contracts_q1_q2',
  'G12_subagent_orchestration_and_advisor',
  'G13_hitl_yolo_q3_compaction',
  'G14_zero_ai_slop_docs_kage',
  'G15_router_latency_isolation',
  'G16_vault_tier_a_layer_integrity',
  'G17_cross_client_os_pm_timeouts_recovery'
] as const;

function buildGoalsLedger(p: GoalsPillarsSnapshot): GoalLedgerEntry[] {
  const rtkDesc = p.rtk_shell_filter.rtk_available
    ? `${p.rtk_shell_filter.plain_bytes} -> ${p.rtk_shell_filter.filtered_bytes} B (-${p.rtk_shell_filter.reduction_pct}%, -${p.rtk_shell_filter.token_reduction_pct}% tok)`
    : `RTK absent (${p.rtk_shell_filter.plain_bytes} B fallback)`;

  return [
    {
      id: 'G01_token_saving',
      goal: 'Token Saving (60%–90% Context Reduction)',
      evidence_tier: 'measured_deterministic',
      measured_result: `${p.token_saving.combined_returned_bytes}/${p.token_saving.combined_raw_bytes} B (-${p.token_saving.combined_byte_reduction_pct}%); ${p.token_saving.combined_returned_tokens}/${p.token_saving.combined_raw_tokens} cl100k (-${p.token_saving.combined_token_reduction_pct}%)`,
      reproduce_cmd: 'rtk node scripts/bench_goals.ts --check',
      unproven_or_limits: 'Measures bounded context/payload shrinkage, not end-to-end provider billing on short prompts'
    },
    {
      id: 'G02_accuracy',
      goal: 'Accuracy (Task, RAG, Skills, Memory, AST)',
      evidence_tier: 'measured_deterministic',
      measured_result: `Tasks ${p.accuracy.paired_task_trust_pct}%/${p.accuracy.paired_task_ablation_aislop_pct}% (combo ${p.accuracy.combined_tracks_accuracy}); RAG MRR@5=${p.accuracy.hybrid_rag_mrr_at_5}; Skills=${p.accuracy.skills_top3_recall_pct}%; Memory=${p.accuracy.memory_recall_pct}%; AST=${p.accuracy.genin_ast_accuracy_pct}%`,
      reproduce_cmd: 'rtk node scripts/bench_goals.ts --check',
      unproven_or_limits: 'Short read-only lookups hit a ceiling; general multi-file refactor accuracy stays unmeasured'
    },
    {
      id: 'G03_zero_lost_in_middle',
      goal: 'Zero Lost-in-the-Middle (Head/Middle/Tail Anchors)',
      evidence_tier: 'measured_deterministic',
      measured_result: `Naive=${p.lost_in_middle.naive_head_needles_preserved}/${p.lost_in_middle.naive_head_total_needles} (${p.lost_in_middle.naive_head_pct}%) vs Konoha=${p.lost_in_middle.konoha_needles_preserved}/${p.lost_in_middle.konoha_total_needles} (${p.lost_in_middle.konoha_pct}%); U-curve=${p.lost_in_middle.u_curve_ordering_ok}; tail=${p.lost_in_middle.memory_tail_constraint_preserved}`,
      reproduce_cmd: 'rtk node tests/test_memory_retrieval_hardening.ts',
      unproven_or_limits: 'Verifies anchor survival in compacted prompts rather than LLM attention weights'
    },
    {
      id: 'G04_asd_ste100_adhd_pacing',
      goal: 'ASD-STE100 & ADHD Pacing (i-have-adhd)',
      evidence_tier: 'verified_guardrail',
      measured_result: `Discipline=${p.discipline.bytes}/${p.discipline.max_bytes} B (STE100=${p.discipline.has_asd_ste100}, Step=${p.discipline.has_adhd_step_x_of_y}, <=5=${p.discipline.has_list_cap_5}); ${p.discipline.agents_yaml_adhd_count} agents`,
      reproduce_cmd: 'rtk node tests/test_konoha_goals_guardrails.ts',
      unproven_or_limits: 'Static contract check only; stochastic model sentence length during generation stays probabilistic'
    },
    {
      id: 'G05_hybrid_rag',
      goal: 'Hybrid RAG (AST + FTS5 + Granite 97M + MiniLM Rerank)',
      evidence_tier: p.hybrid_rag.semantic_active ? 'measured_hybrid_rag' : 'measured_deterministic',
      measured_result: `semantic=${p.hybrid_rag.semantic_active}; lex MRR@5=${p.hybrid_rag.lexical_mrr_at_5} vs hybrid=${p.hybrid_rag.hybrid_mrr_at_5} (NDCG=${p.hybrid_rag.hybrid_ndcg_at_5}); -${p.hybrid_rag.snippet_reduction_pct}% bytes`,
      reproduce_cmd: 'rtk node scripts/bench_code_intel.ts',
      unproven_or_limits: '45-file semantic fixture; large multi-thousand-file ONNX indexing speed depends on host CPU/GPU'
    },
    {
      id: 'G06_project_longterm_episodic_memory',
      goal: 'Project / Long-Term / Episodic Memory',
      evidence_tier: 'measured_deterministic',
      measured_result: `Reopen=${p.memory.project_context_persisted_across_reopen}; recall=${p.memory.recall_queries_passed}/${p.memory.recall_queries_total} (${p.memory.recall_accuracy_pct}%); CRUD=${p.memory.persona_crud_lifecycle_ok}; -${p.memory.payload_reduction_pct}% vs transcript`,
      reproduce_cmd: 'rtk node tests/test_memory_retrieval_hardening.ts',
      unproven_or_limits: 'Verifies SQLite persistence, scoping, and zero-miss recall on synthetic project facts'
    },
    {
      id: 'G07_skills_retrieval',
      goal: 'Skills Retrieval (Progressive Disclosure & Section Slicing)',
      evidence_tier: 'measured_deterministic',
      measured_result: `${p.skills_retrieval.indexed_skills_count} entries; Top-1=${p.skills_retrieval.top1_recall_pct}% / Top-3=${p.skills_retrieval.top3_recall_pct}%; slice=${p.skills_retrieval.section_slice_bytes}/${p.skills_retrieval.full_corpus_bytes} B (-${p.skills_retrieval.byte_reduction_pct}%, -${p.skills_retrieval.token_reduction_pct}% tok)`,
      reproduce_cmd: 'rtk node tests/test_skill_retrieval.ts',
      unproven_or_limits: 'Tests shipped skill queries in isolated SQLite; custom external skill ranking varies by tags'
    },
    {
      id: 'G08_ast_in_genin_ability',
      goal: 'AST in Genin Ability (Symbols, Impact Graph & Read-Only Guard)',
      evidence_tier: 'measured_deterministic',
      measured_result: `AST=${p.genin_ast.overall_accuracy_pct}%; ctx -${p.genin_ast.byte_reduction_pct}%; blocked=${p.genin_ast.blocked_mutating_tools}/${p.genin_ast.total_mutating_tools}, allowed_ast=${p.genin_ast.allowed_readonly_ast_tools}/${p.genin_ast.total_readonly_ast_tools}`,
      reproduce_cmd: 'rtk node tests/test_konoha_goals_guardrails.ts',
      unproven_or_limits: 'Covers Tree-sitter WASM static AST edges; runtime LSP enrichment depends on external language servers'
    },
    {
      id: 'G09_mcp_schema_and_lazy_surface',
      goal: 'MCP Schema Overhead & Lazy Tool Surface',
      evidence_tier: 'measured_deterministic',
      measured_result: `${p.context_and_quota.manifest_tools} defs=${p.context_and_quota.manifest_bytes}/${p.context_and_quota.manifest_wire_cap_bytes} B; ${p.context_and_quota.core_profile_tools}-entry core=${p.context_and_quota.core_profile_bytes} B`,
      reproduce_cmd: 'rtk node scripts/measure_context_budget.ts --check',
      unproven_or_limits: 'Provider ablations span N=6 OpenCode pairs; billing across 7 sibling harnesses stays untested'
    },
    {
      id: 'G10_rtk_shell_filtering',
      goal: 'RTK Shell Output Filtering',
      evidence_tier: 'measured_deterministic',
      measured_result: `${rtkDesc}; exit_preserved=${p.rtk_shell_filter.exit_code_preserved}`,
      reproduce_cmd: 'rtk node tests/test_rtk_exec_policy.ts',
      unproven_or_limits: 'Ratio shifts by command family; local machine `rtk gain` excluded'
    },
    {
      id: 'G11_cold_start_contracts_q1_q2',
      goal: 'Cold-Start Contracts & Q1/Q2 Quota Hygiene',
      evidence_tier: 'measured_deterministic',
      measured_result: `Head ${p.context_and_quota.contract_head_worst_bytes}/${p.context_and_quota.contract_head_cap_bytes} B (${p.context_and_quota.contract_clients_count} targets); Q1 single mirror; Q2 ${p.context_and_quota.subagent_prompt_ceiling_bytes} B`,
      reproduce_cmd: 'rtk node scripts/measure_context_budget.ts --check',
      unproven_or_limits: 'Disk dedupe checked; external IDE prompt-cache retention stays host-dependent'
    },
    {
      id: 'G12_subagent_orchestration_and_advisor',
      goal: 'Subagent Orchestration, Prefix Cache & @advisor (<= 8,192)',
      evidence_tier: 'measured_live_provider_dated',
      measured_result: `8 delegates (eb185475); @advisor<=${p.quality_gates.max_advisor_turn_tokens} tok/turn`,
      reproduce_cmd: 'rtk node scripts/bench_trust.ts --check',
      unproven_or_limits: 'Dated eb185475 OpenCode counts; multi-file refactors and experimental Yamanaka (2.2.* withheld) absent'
    },
    {
      id: 'G13_hitl_yolo_q3_compaction',
      goal: 'HITL/YOLO Governance & Q3 Gate 1 Compaction',
      evidence_tier: 'measured_deterministic',
      measured_result: `>=${p.context_and_quota.q3_gate1_compaction.threshold_chars}c compacted; max=${p.context_and_quota.q3_gate1_compaction.max_payload_bytes}/${p.context_and_quota.q3_gate1_compaction.cap_bytes} B`,
      reproduce_cmd: 'rtk node tests/test_hitl_compaction_and_todos.ts',
      unproven_or_limits: 'Headless CLI skips browser clicks; workflow ablation parked 1/12 at Gate 1'
    },
    {
      id: 'G14_zero_ai_slop_docs_kage',
      goal: 'Zero-AI-Slop, docs_ai_detector, Zero Hidden Errors & Kage Gate',
      evidence_tier: 'measured_deterministic',
      measured_result: `BENCHMARK score=${p.quality_gates.docs_ai_detector_score}, risk=${p.quality_gates.docs_ai_detector_zerogpt_risk}, flagged=${p.quality_gates.docs_ai_detector_flagged_paragraphs}; catches=${p.quality_gates.hidden_errors_scanned_files_findings}`,
      reproduce_cmd: 'rtk npx aislop scan --changes',
      unproven_or_limits: 'Statistical scoring and >=98% gates complement human inspection'
    },
    {
      id: 'G15_router_latency_isolation',
      goal: 'Router Cold-Start Latency & Module Isolation',
      evidence_tier: 'measured_deterministic',
      measured_result: `Cold=${p.router_latency.cold_require_ms_median} ms (${p.router_latency.runs}x); dispatch=${p.router_latency.dispatch_per_call_ms} ms; isolated=${p.router_latency.isolation.all_isolated}`,
      reproduce_cmd: 'rtk node scripts/bench_migration.ts .',
      unproven_or_limits: 'Measured on one Linux x64 Node build; Windows/macOS need native runs'
    },
    {
      id: 'G16_vault_tier_a_layer_integrity',
      goal: 'Zero-Leakage Credential Vault, Tier A Perimeter & Layer Rules',
      evidence_tier: 'verified_guardrail',
      measured_result: `${p.orchestration_security_reliability.layer_boundaries.packages} pkgs, ${p.orchestration_security_reliability.layer_boundaries.workspace_edges}/${p.orchestration_security_reliability.layer_boundaries.cross_domain_edges} edges, ${p.orchestration_security_reliability.layer_boundaries.violating_edges} violations; ${p.orchestration_security_reliability.vault_perimeter.blocked_actions_count} Vault blocks`,
      reproduce_cmd: 'rtk node scripts/check_layers.ts --enforce',
      unproven_or_limits: 'Policy allowlists do not replace live red-team testing on new adapters'
    },
    {
      id: 'G17_cross_client_os_pm_timeouts_recovery',
      goal: '8-Client, 3-OS, 3-PM, Fixed Timeouts (1800s/3600s) & DB Recovery',
      evidence_tier: 'verified_guardrail',
      measured_result: `${p.orchestration_security_reliability.clients_parity.vault_clients_count} clients; ${p.orchestration_security_reliability.fixed_timeouts.embed_seconds}/${p.orchestration_security_reliability.fixed_timeouts.migrate_seconds}/${p.orchestration_security_reliability.fixed_timeouts.installer_seconds}s; SQLITE_NOTADB safe=${p.orchestration_security_reliability.sqlite_notadb_recovery.corrupt_file_preserved && p.orchestration_security_reliability.sqlite_notadb_recovery.vault_sidecar_preserved}`,
      reproduce_cmd: 'rtk node tests/test_fixed_operation_timeouts.ts',
      unproven_or_limits: 'Linux local; Windows VM and macOS container paths run on CI'
    }
  ];
}

function validateGoalsLedger(ledger: unknown): void {
  if (!Array.isArray(ledger) || ledger.length !== EXPECTED_GOAL_IDS.length) {
    throw new Error(`goals_ledger must contain exactly ${EXPECTED_GOAL_IDS.length} entries`);
  }
  const seen = new Set<string>();
  for (const entry of ledger) {
    if (!entry || typeof entry !== 'object') throw new Error('Invalid goals_ledger entry');
    const e = entry as Record<string, unknown>;
    if (typeof e.id !== 'string' || !e.id) throw new Error('goals_ledger entry missing id');
    seen.add(e.id);
    if (!ALLOWED_EVIDENCE_TIERS.has(e.evidence_tier as EvidenceTier)) {
      throw new Error(`Invalid evidence_tier "${String(e.evidence_tier)}" for ${e.id}`);
    }
    for (const key of ['goal', 'measured_result', 'reproduce_cmd', 'unproven_or_limits'] as const) {
      if (typeof e[key] !== 'string' || !String(e[key]).trim()) {
        throw new Error(`goals_ledger ${e.id} missing non-empty "${key}"`);
      }
    }
  }
  for (const expectedId of EXPECTED_GOAL_IDS) {
    if (!seen.has(expectedId)) {
      throw new Error(`goals_ledger missing required goal ${expectedId}`);
    }
  }
}

module.exports = {
  ALLOWED_EVIDENCE_TIERS,
  EXPECTED_GOAL_IDS,
  resolveReleaseVersion,
  buildGoalsLedger,
  validateGoalsLedger
};
