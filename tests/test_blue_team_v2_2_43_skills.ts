/**
 * Deterministic Regression & Fixture Suite for Blue-Team v2.2.43 Skills (Issues #93 & #94).
 *
 * Group A: Five-project dossiers + shared skill provenance, prose hygiene, MCP tools, attribution/epistemic limits
 * Group B: Six-stage Blue-Team lifecycle, strictly manual Heal invariants, change state-transition guard
 * Group C: PQC infrastructure readiness skill contract (#94 vs #90, 8 layers, FIPS 203/204/205, zero-secret)
 * Group D: Six deterministic PQC assessment fixtures reusing classifyTlsKeyExchange from @konoha/kernel
 */

'use strict';

interface EphemeralKeyInfoLike { type?: string; name?: string; size?: number; }
interface TlsKeyExchangeClassification {
  classification: 'hybrid_pq' | 'classical_fallback' | 'unknown';
  isPostQuantumProtected: boolean;
  group: string | null;
  keyType: string | null;
}

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { describe, it } = require('node:test') as typeof import('node:test');

interface DocsAiReport {
  score: number; label: string; flagged_paragraph_ratio: number; watermark_detected: boolean;
  findings: Array<{ rule: string; message?: string }>; error?: string;
}
interface DocsAiModule { detectDocsAi(filePath: string): DocsAiReport; }
interface KernelTlsModule {
  classifyTlsKeyExchange(ephemeralKeyInfo: EphemeralKeyInfoLike | Record<string, never> | null | undefined): TlsKeyExchangeClassification;
}
interface UpstreamManifestEntry {
  id: string; repo: string; pinned_sha: string; adoption_mode: string; license: string; target_paths: string[];
}
interface ProjectDossierSpec {
  readonly manifestId: string; readonly repo: string; readonly slug: string; readonly file: string;
  readonly pinnedSha: string; readonly licenseToken: string; readonly isCopyleft: boolean;
}

const { detectDocsAi } = require('../dist/src/workflow/kage-reviewer/docs_ai_detector.js') as DocsAiModule;
const { classifyTlsKeyExchange } = require('@konoha/kernel') as KernelTlsModule;
const {
  advanceChangeState,
  evaluateFindingClosure,
  evaluateBlueTeamLifecycleGate
} = require('../packages/domain/dist/workflow/akatsuki/post_forensic_gate.js') as PostForensicGateModule;
const {
  runBlueTeamWorkflow,
  runAkatsukiFinalGate
} = require('../dist/src/workflow/akatsuki/workflows.js') as AkatsukiWorkflowsRuntimeModule;

const REPO_ROOT = path.resolve(__dirname, '..');
const BLUE_TEAM_DIR = path.join(REPO_ROOT, 'src', 'templates', 'skills', 'akatsuki-skill', 'references', 'blue-team');
const AKATSUKI_SKILL_PATH = path.join(REPO_ROOT, 'src', 'templates', 'skills', 'akatsuki-skill', 'SKILL.md');
const MCP_MANIFEST_PATH = path.join(REPO_ROOT, 'src', 'mcp_tool_manifest.json');
const UPSTREAM_MANIFEST_PATH = path.join(REPO_ROOT, 'scripts', 'upstream_skills_manifest.json');

const ISSUE_93_PROJECTS: readonly ProjectDossierSpec[] = [
  { manifestId: 'strix-autonomous-pentester', repo: 'usestrix/strix', slug: 'strix-defense', file: 'strix-defense.md', pinnedSha: '1435efc26a73d0fcf7f8f2e572c610980716d71d', licenseToken: 'Apache-2.0', isCopyleft: false },
  { manifestId: 'artex-autonomous-pentester', repo: 'BaaRai/ARTEX', slug: 'artex-defense', file: 'artex-defense.md', pinnedSha: '389ee96bd42d27d3b9ce2ace51028809eb23c1e0', licenseToken: 'AGPL-3.0', isCopyleft: true },
  { manifestId: 'shannon-autonomous-pentester', repo: 'KeygraphHQ/shannon', slug: 'shannon-defense', file: 'shannon-defense.md', pinnedSha: '3bee258345c4cb22fab4f74dab96a68a84b04847', licenseToken: 'AGPL-3.0', isCopyleft: true },
  { manifestId: 'pentestgpt-autonomous-pentester', repo: 'GreyDGL/PentestGPT', slug: 'pentestgpt-defense', file: 'pentestgpt-defense.md', pinnedSha: 'd3174834b526c8a94d1bf8517380cc3daa9a45bf', licenseToken: 'MIT', isCopyleft: false },
  { manifestId: 'pentagi-autonomous-pentester', repo: 'vxcontrol/pentagi', slug: 'pentagi-defense', file: 'pentagi-defense.md', pinnedSha: 'bfe9bf15a5748c71d265cad6c1ef8eab293ce98b', licenseToken: 'MIT', isCopyleft: false }
];

const ISSUE_93_CORE_SLUGS = [
  { slug: 'autonomous-pentester-defense', file: 'autonomous-pentester-defense.md' },
  { slug: 'six-stage-blue-team-lifecycle', file: 'six-stage-blue-team-lifecycle.md' },
  ...ISSUE_93_PROJECTS.map((p) => ({ slug: p.slug, file: p.file }))
] as const;

const ALL_EIGHT_BLUE_TEAM_SLUGS = [
  ...ISSUE_93_CORE_SLUGS,
  { slug: 'pqc-infrastructure-readiness', file: 'pqc-infrastructure-readiness.md' }
] as const;

function readUtf8(filePath: string): string {
  return fs.readFileSync(filePath, 'utf8');
}

function loadManifestToolNames(): Set<string> {
  const manifest = JSON.parse(readUtf8(MCP_MANIFEST_PATH)) as { tools: Array<{ name: string }> };
  return new Set(manifest.tools.map((t) => t.name));
}

function splitMarkdownRow(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

/** Extract backticked snake_case identifiers from every Konoha MCP capability table column. */
function extractCapabilityTableMcpTools(markdown: string): string[] {
  const lines = markdown.split(/\r?\n/);
  const found = new Set<string>();
  const mcpHeaderRe = /(?:real|verified|konoha)[^|]*mcp\s+tool/i;
  const separatorRe = /^\|(?:\s*:?-{2,}:?\s*\|)+$/;
  const backtickToolRe = /`([a-z][a-z0-9_]+)`/g;

  for (let i = 0; i < lines.length - 1; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('|') || !separatorRe.test(lines[i + 1].trim())) continue;
    const mcpCols = splitMarkdownRow(line)
      .map((header, idx) => (mcpHeaderRe.test(header) ? idx : -1))
      .filter((idx) => idx >= 0);
    if (mcpCols.length === 0) continue;

    let rowIdx = i + 2;
    while (rowIdx < lines.length && lines[rowIdx].trim().startsWith('|')) {
      const cells = splitMarkdownRow(lines[rowIdx]);
      for (const colIdx of mcpCols) {
        for (const match of (cells[colIdx] ?? '').matchAll(backtickToolRe)) found.add(match[1]);
      }
      rowIdx++;
    }
    i = rowIdx - 1;
  }
  return Array.from(found);
}

function assertOnlyManifestMcpTools(markdown: string, manifestTools: Set<string>, label: string): void {
  const cited = extractCapabilityTableMcpTools(markdown);
  assert.ok(cited.length > 0, `${label}: expected >= 1 Konoha MCP tool cited in capability tables`);
  const unknown = cited.filter((tool) => !manifestTools.has(tool));
  assert.deepStrictEqual(unknown, [], `${label}: invented MCP tool(s): ${unknown.join(', ')}`);
}

function assertSkillProseHygiene(filePath: string, slug: string, skillMd: string): string {
  assert.ok(fs.existsSync(filePath), `Expected Blue-Team skill file to exist: ${filePath}`);
  assert.ok(skillMd.includes(`akatsuki-skill/blue-team/${slug}`), `SKILL.md must wire akatsuki-skill/blue-team/${slug}`);
  const content = readUtf8(filePath);
  const lineCount = content.split(/\r?\n/).length;
  assert.ok(lineCount <= 500, `${slug}.md exceeds 500-line ceiling (${lineCount} lines)`);
  assert.strictEqual(content.includes('\u2014'), false, `${slug}.md must contain zero em-dashes`);
  assert.strictEqual(content.includes('\u2013'), false, `${slug}.md must contain zero en-dashes`);

  const report = detectDocsAi(filePath);
  assert.strictEqual(report.error, undefined, `${slug}.md detectDocsAi error: ${report.error ?? ''}`);
  assert.strictEqual(report.label, 'NO_PATTERN_FLAGS', `${slug}.md must score NO_PATTERN_FLAGS (got ${report.label})`);
  assert.ok(report.flagged_paragraph_ratio <= 3.0, `${slug}.md flagged_paragraph_ratio must be <= 3.0 (got ${report.flagged_paragraph_ratio})`);
  assert.strictEqual(report.watermark_detected, false, `${slug}.md must have zero AI watermarks`);
  return content;
}

// Group B production runtime lifecycle guard (packages/domain/src/workflow/akatsuki/post_forensic_gate.ts)

type ChangeLifecycleState = 'proposed' | 'prepared' | 'operator_applied' | 'independently_verified';

interface ChangeRecord {
  readonly remId: string; readonly findingId: string; readonly state: ChangeLifecycleState;
  readonly preChangeSha256: string; readonly preparedArtifactSha256?: string;
  readonly operatorConfirmedBy?: string; readonly appliedAtUtc?: string; readonly targetEnvironment?: string;
  readonly pevdId?: string; readonly postForensicSha256?: string; readonly postForensicCollectedAtUtc?: string;
}

type ChangeTransition =
  | { readonly targetState: 'prepared'; readonly preparedArtifactSha256: string }
  | { readonly targetState: 'operator_applied'; readonly operatorConfirmedBy: string; readonly appliedAtUtc: string; readonly targetEnvironment: string }
  | { readonly targetState: 'independently_verified'; readonly pevdId: string; readonly postForensicSha256: string; readonly collectedAtUtc: string };

interface PostForensicGateModule {
  advanceChangeState(record: ChangeRecord, transition: ChangeTransition): ChangeRecord;
  evaluateFindingClosure(record: ChangeRecord): { readonly canClose: boolean; readonly reason: string };
  evaluateBlueTeamLifecycleGate(
    records: readonly ChangeRecord[] | null | undefined, options?: { requireRecords?: boolean }
  ): {
    readonly enforced: boolean; readonly passed: boolean; readonly checked_records: number;
    readonly violations: Array<{ remId: string; findingId: string; state: string; reason: string }>;
    readonly reason: string;
  };
}

interface AkatsukiWorkflowsRuntimeModule {
  runBlueTeamWorkflow(params?: Record<string, unknown>, options?: Record<string, unknown>): {
    gate_decision: string; critical_count: number;
    findings: Array<{ id: string; severity: string; description?: string }>;
    post_forensic_verification?: { enforced: boolean; passed: boolean; checked_records: number };
  };
  runAkatsukiFinalGate(projectPath: string, status?: Record<string, unknown>, options?: Record<string, unknown>): {
    gate: string; decision: string; passed: boolean; critical_count: number; reason: string;
    post_forensic_verification?: { enforced: boolean; passed: boolean; checked_records: number };
  };
}

// Group D deterministic PQC assessment classifier and migration guardrails

type PqcClassificationState =
  | 'quantum_vulnerable_kex'
  | 'quantum_vulnerable_signature'
  | 'verified_pq'
  | 'verified_hybrid_pq'
  | 'classical_only_fallback'
  | 'symmetric_or_hash_separate_analysis'
  | 'unknown_unobservable';

type PqcRiskDomain = 'key_establishment' | 'signature_authentication' | 'symmetric_encryption' | 'hash_mac';
type HndlPriority = 'P0' | 'P1' | 'P2';

interface RuntimeHandshakeEvidence {
  readonly protocol: string;
  readonly ephemeralKeyInfo: EphemeralKeyInfoLike;
  readonly capturedAtBoundary: 'external_edge' | 'direct_service';
}

interface PqcAssetInput {
  readonly assetId: string;
  readonly layer: string;
  readonly riskDomain: PqcRiskDomain;
  readonly externallyReachable: boolean;
  readonly confidentialityYears: number;
  readonly dataSensitivity: 'high' | 'moderate' | 'low';
  readonly configuredPreference?: string;
  readonly originConfiguredPreference?: string;
  readonly terminationPoint: string;
  readonly runtimeHandshake?: RuntimeHandshakeEvidence | null;
  readonly originHopObserved?: boolean;
  readonly signatureAlgorithm?: string;
  readonly symmetricOrHashAlgorithm?: string;
  readonly rawMetadataSnippet?: string;
}

interface PqcAssessmentResult {
  readonly assetId: string;
  readonly riskDomain: PqcRiskDomain;
  readonly classification: PqcClassificationState;
  readonly runtimeVerified: boolean;
  readonly isPostQuantumProtected: boolean;
  readonly certificateSignatureStatus?: PqcClassificationState;
  readonly hndlPriority: HndlPriority;
  readonly coverageGaps: readonly string[];
}

interface MigrationPlanProposal {
  readonly assetId: string;
  readonly unsupportedPeers: readonly string[];
  readonly preservesClassicalFallback: boolean;
  readonly proposedTlsMinVersion: 'TLSv1.3' | 'TLSv1.2' | 'TLSv1.1';
  readonly baselineTlsMinVersion: 'TLSv1.3' | 'TLSv1.2';
  readonly weakensClassicalCipherOrKey: boolean;
  readonly forcesPqOnUnsupportedPeers: boolean;
  readonly peerUpgradePrerequisite?: string;
  readonly residualRiskDocumented?: string;
  readonly autonomousExecution?: boolean;
}

const PRIVATE_KEY_PEM_RE = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/i;
const HYBRID_PREF_RE = /mlkem|kyber|sntrup/i;
const PURE_PQ_SIG_RE = /^(?:ml-dsa|slh-dsa|dilithium|sphincs)/i;
const CLASSICAL_SIG_RE = /^(?:rsa|ecdsa|ed25519|ed448|dsa)/i;

function computeHndlPriority(input: PqcAssetInput, classification: PqcClassificationState): HndlPriority {
  if (input.riskDomain === 'symmetric_encryption' || input.riskDomain === 'hash_mac') return 'P2';
  if (classification === 'verified_hybrid_pq' || classification === 'verified_pq') return 'P2';
  if (input.riskDomain === 'key_establishment' && input.externallyReachable && (input.confidentialityYears >= 5 || input.dataSensitivity === 'high')) return 'P0';
  if (input.riskDomain === 'signature_authentication' && input.confidentialityYears >= 5) return 'P1';
  return input.externallyReachable || input.confidentialityYears >= 5 ? 'P1' : 'P2';
}

function classifySignatureStatus(algorithm: string | undefined, runtimeObserved: boolean): PqcClassificationState {
  if (!algorithm) return 'unknown_unobservable';
  if (PURE_PQ_SIG_RE.test(algorithm)) return runtimeObserved ? 'verified_pq' : 'unknown_unobservable';
  return CLASSICAL_SIG_RE.test(algorithm) ? 'quantum_vulnerable_signature' : 'unknown_unobservable';
}

function classifyPqcAsset(input: PqcAssetInput): PqcAssessmentResult {
  if (input.rawMetadataSnippet && PRIVATE_KEY_PEM_RE.test(input.rawMetadataSnippet)) {
    throw new Error('Fail-closed secret guardrail: private-key material is strictly forbidden in PQC assessment inputs');
  }
  const coverageGaps: string[] = [];

  if (input.riskDomain === 'symmetric_encryption' || input.riskDomain === 'hash_mac') {
    const known = Boolean(input.symmetricOrHashAlgorithm);
    if (!known) coverageGaps.push(`GAP-${input.assetId}: missing symmetric/hash metadata`);
    return { assetId: input.assetId, riskDomain: input.riskDomain, classification: known ? 'symmetric_or_hash_separate_analysis' : 'unknown_unobservable', runtimeVerified: known, isPostQuantumProtected: false, hndlPriority: 'P2', coverageGaps };
  }

  if (input.riskDomain === 'signature_authentication') {
    const sigState = classifySignatureStatus(input.signatureAlgorithm, Boolean(input.runtimeHandshake));
    if (sigState === 'unknown_unobservable') coverageGaps.push(`GAP-${input.assetId}: signature algorithm unobservable`);
    return { assetId: input.assetId, riskDomain: input.riskDomain, classification: sigState, runtimeVerified: sigState !== 'unknown_unobservable', isPostQuantumProtected: sigState === 'verified_pq', hndlPriority: computeHndlPriority(input, sigState), coverageGaps };
  }

  const certSigStatus = input.signatureAlgorithm ? classifySignatureStatus(input.signatureAlgorithm, Boolean(input.runtimeHandshake)) : undefined;
  if (input.originConfiguredPreference && input.originHopObserved === false) {
    coverageGaps.push(`GAP-${input.assetId}-origin-hop: edge-to-origin TLS hop not observed at runtime`);
  }
  if (!input.runtimeHandshake) {
    coverageGaps.push(`GAP-${input.assetId}-runtime: no live handshake capture at ${input.terminationPoint}`);
    return { assetId: input.assetId, riskDomain: input.riskDomain, classification: 'unknown_unobservable', runtimeVerified: false, isPostQuantumProtected: false, certificateSignatureStatus: certSigStatus, hndlPriority: computeHndlPriority(input, 'unknown_unobservable'), coverageGaps };
  }

  const kex = classifyTlsKeyExchange(input.runtimeHandshake.ephemeralKeyInfo);
  if (kex.classification === 'hybrid_pq' && input.runtimeHandshake.protocol === 'TLSv1.3' && kex.isPostQuantumProtected) {
    return { assetId: input.assetId, riskDomain: input.riskDomain, classification: 'verified_hybrid_pq', runtimeVerified: true, isPostQuantumProtected: true, certificateSignatureStatus: certSigStatus, hndlPriority: computeHndlPriority(input, 'verified_hybrid_pq'), coverageGaps };
  }

  const prefersHybrid = HYBRID_PREF_RE.test(input.configuredPreference ?? '') || HYBRID_PREF_RE.test(input.originConfiguredPreference ?? '');
  if (kex.classification === 'classical_fallback') {
    const state: PqcClassificationState = prefersHybrid ? 'classical_only_fallback' : 'quantum_vulnerable_kex';
    return { assetId: input.assetId, riskDomain: input.riskDomain, classification: state, runtimeVerified: true, isPostQuantumProtected: false, certificateSignatureStatus: certSigStatus, hndlPriority: computeHndlPriority(input, state), coverageGaps };
  }

  coverageGaps.push(`GAP-${input.assetId}-kex: unclassified key exchange group`);
  return { assetId: input.assetId, riskDomain: input.riskDomain, classification: 'unknown_unobservable', runtimeVerified: false, isPostQuantumProtected: false, certificateSignatureStatus: certSigStatus, hndlPriority: computeHndlPriority(input, 'unknown_unobservable'), coverageGaps };
}

function validateMigrationPlan(proposal: MigrationPlanProposal): { readonly allowed: boolean; readonly violations: readonly string[] } {
  const violations: string[] = [];
  if (proposal.autonomousExecution) violations.push('Autonomous execution is prohibited; Heal must remain operator-led');
  if (proposal.weakensClassicalCipherOrKey) violations.push('Cannot weaken classical cipher or key strength');
  if (proposal.proposedTlsMinVersion === 'TLSv1.1' || (proposal.baselineTlsMinVersion === 'TLSv1.3' && proposal.proposedTlsMinVersion === 'TLSv1.2')) {
    violations.push('Cannot lower TLS minimum version floor below baseline');
  }
  if (proposal.unsupportedPeers.length > 0) {
    if (proposal.forcesPqOnUnsupportedPeers) violations.push('Cannot force ML-KEM/ML-DSA onto unsupported peers');
    if (!proposal.preservesClassicalFallback) violations.push('Must preserve classical fallback for unsupported peers');
    if (!proposal.peerUpgradePrerequisite?.trim()) violations.push('Must document peer upgrade prerequisite');
    if (!proposal.residualRiskDocumented?.trim()) violations.push('Must document residual classical risk');
  }
  return { allowed: violations.length === 0, violations };
}

function makeTlsHandshake(group: string, boundary: 'external_edge' | 'direct_service' = 'external_edge'): RuntimeHandshakeEvidence {
  return { protocol: 'TLSv1.3', ephemeralKeyInfo: { type: 'ECDH', name: group }, capturedAtBoundary: boundary };
}

describe('Group A: Issue #93 Five-Project Dossiers & Shared Skill Contract', () => {
  const skillMd = readUtf8(AKATSUKI_SKILL_PATH);
  const manifestTools = loadManifestToolNames();
  const upstreamManifest = JSON.parse(readUtf8(UPSTREAM_MANIFEST_PATH)) as { skills: UpstreamManifestEntry[] };

  it('all 5 dossiers + shared skill + 6-stage lifecycle exist, are wired in SKILL.md, <= 500 lines, dash-free, and HUMAN_WRITTEN <= 3.0%', () => {
    for (const item of ISSUE_93_CORE_SLUGS) {
      assertSkillProseHygiene(path.join(BLUE_TEAM_DIR, item.file), item.slug, skillMd);
    }
  });

  it('each dossier and shared skill pin exact 40-char HEAD SHAs matching upstream_skills_manifest.json with reference-only legal boundaries', () => {
    const sharedContent = readUtf8(path.join(BLUE_TEAM_DIR, 'autonomous-pentester-defense.md'));
    for (const spec of ISSUE_93_PROJECTS) {
      assert.match(spec.pinnedSha, /^[0-9a-f]{40}$/);
      const entry = upstreamManifest.skills.find((s) => s.id === spec.manifestId);
      assert.ok(entry, `Missing upstream_skills_manifest.json entry: ${spec.manifestId}`);
      assert.strictEqual(entry.repo, spec.repo);
      assert.strictEqual(entry.pinned_sha, spec.pinnedSha);
      assert.strictEqual(entry.adoption_mode, 'reference-only');
      assert.ok(entry.license.includes(spec.licenseToken));
      assert.ok(entry.target_paths.includes('src/templates/skills/akatsuki-skill/references/blue-team/autonomous-pentester-defense.md'));
      assert.ok(entry.target_paths.includes(`src/templates/skills/akatsuki-skill/references/blue-team/${spec.file}`));
      assert.ok(sharedContent.includes(spec.pinnedSha), `Shared skill must pin ${spec.repo} SHA`);

      const dossier = readUtf8(path.join(BLUE_TEAM_DIR, spec.file));
      assert.ok(dossier.includes(spec.pinnedSha), `${spec.file} must pin exact SHA ${spec.pinnedSha}`);
      assert.match(dossier, /reference-only/i);
      assert.match(dossier, /zero[^.\n]*copied|copy zero upstream|copies zero upstream/i);
      if (spec.isCopyleft) assert.ok(dossier.includes('AGPL-3.0'));
    }
    for (const rootFile of ['README.md', 'LICENSE', 'NOTICE', 'package.json']) {
      assert.strictEqual(/\bAGPL\b/i.test(readUtf8(path.join(REPO_ROOT, rootFile))), false, `${rootFile} must not carry bare AGPL token`);
    }
  });

  it('every backticked Konoha MCP tool in capability tables exists in src/mcp_tool_manifest.json and invented tools fail closed', () => {
    for (const item of ISSUE_93_CORE_SLUGS) {
      assertOnlyManifestMcpTools(readUtf8(path.join(BLUE_TEAM_DIR, item.file)), manifestTools, item.file);
    }
    const fakeTable = '| Task | Real Konoha MCP Tool(s) |\n|---|---|\n| SIEM | `read_file_head`, `invented_siem_query` |';
    assert.throws(() => assertOnlyManifestMcpTools(fakeTable, manifestTools, 'negative-fixture'), /invented_siem_query/);
  });

  it('attribution limits and five-bucket epistemic separation appear in shared skill and all 5 dossiers', () => {
    for (const file of ['autonomous-pentester-defense.md', ...ISSUE_93_PROJECTS.map((p) => p.file)]) {
      const text = readUtf8(path.join(BLUE_TEAM_DIR, file));
      assert.match(text, /never attribute|attribution from a single|single-indicator|single user-agent/i, `${file}: attribution limit`);
      assert.match(text, /source-verified behavior/i, `${file}: bucket 1`);
      assert.match(text, /documentation claims/i, `${file}: bucket 2`);
      assert.match(text, /evidence-backed inference/i, `${file}: bucket 3`);
      assert.match(text, /confirmed target-side impact/i, `${file}: bucket 4`);
      assert.match(text, /unknown\s*(?:\/|or)\s*unavailable evidence/i, `${file}: bucket 5`);
    }
  });
});

describe('Group B: Six-Stage Blue-Team Lifecycle & Strictly Manual Heal Invariants (#93 & #94)', () => {
  const lifecycleText = readUtf8(path.join(BLUE_TEAM_DIR, 'six-stage-blue-team-lifecycle.md'));

  it('defines exact sequence Forensic -> Reporting -> Plan -> Heal -> Post-Forensic -> Post-Reporting in order', () => {
    assert.ok(lifecycleText.includes('Forensic -> Reporting -> Plan -> Heal -> Post-Forensic -> Post-Reporting'));
    let lastPos = -1;
    for (const heading of ['Stage 1: Forensic', 'Stage 2: Reporting', 'Stage 3: Plan', 'Stage 4: Heal', 'Stage 5: Post-Forensic', 'Stage 6: Post-Reporting']) {
      const idx = lifecycleText.indexOf(heading);
      assert.ok(idx > lastPos, `Expected "${heading}" in exact order`);
      lastPos = idx;
    }
  });

  it('prohibits autonomous Heal across all 8 Blue-Team skills and defines four distinct change lifecycle states', () => {
    assert.match(lifecycleText, /remote remediation executor/i);
    assert.match(lifecycleText, /agent-run production commands/i);
    assert.match(lifecycleText, /unattended autoheal/i);
    assert.match(lifecycleText, /autonomous production mutation/i);
    assert.match(lifecycleText, /Proposed changes/i);
    assert.match(lifecycleText, /Prepared patches or configuration artifacts/i);
    assert.match(lifecycleText, /Changes the operator confirms were applied/i);
    assert.match(lifecycleText, /Changes independently verified afterward/i);

    for (const item of ALL_EIGHT_BLUE_TEAM_SLUGS) {
      const text = readUtf8(path.join(BLUE_TEAM_DIR, item.file));
      assert.match(text, /unattended autoheal/i, `${item.file}: unattended autoheal ban`);
      assert.match(text, /(?:(?:autonomous|automatic|live) production mutation|never mutates live production state)/i, `${item.file}: production mutation ban`);
      assert.match(text, /remote (?:remediation )?executor/i, `${item.file}: remote executor ban`);
    }
  });

  it('change state-transition guard blocks Prepared -> Independently Verified bypass, stale hashes, and premature closure', () => {
    const preHash = 'aaaa1111bbbb2222cccc3333dddd4444eeee5555ffff66667777888899990000';
    const freshHash = '9999888877776666555544443333222211110000ffffeeddccbbaa9988776655';
    const proposed: ChangeRecord = { remId: 'REM-001', findingId: 'FND-001', state: 'proposed', preChangeSha256: preHash };
    const prepared = advanceChangeState(proposed, { targetState: 'prepared', preparedArtifactSha256: 'diff-sha256-001' });

    assert.strictEqual(evaluateFindingClosure(prepared).canClose, false);
    assert.throws(
      () => advanceChangeState(prepared, { targetState: 'independently_verified', pevdId: 'PEVD-001', postForensicSha256: freshHash, collectedAtUtc: '2026-12-26T12:15:00Z' }),
      /operator confirmation is mandatory/i
    );

    const applied = advanceChangeState(prepared, { targetState: 'operator_applied', operatorConfirmedBy: 'alice.secops', appliedAtUtc: '2026-12-26T12:00:00Z', targetEnvironment: 'staging-edge-eu1' });
    assert.strictEqual(evaluateFindingClosure(applied).canClose, false);
    assert.throws(
      () => advanceChangeState(applied, { targetState: 'independently_verified', pevdId: 'PEVD-001', postForensicSha256: preHash, collectedAtUtc: '2026-12-26T12:15:00Z' }),
      /must differ from Stage 1 pre-change hash/i
    );
    assert.throws(
      () => advanceChangeState(applied, { targetState: 'independently_verified', pevdId: 'PEVD-001', postForensicSha256: freshHash, collectedAtUtc: '2026-12-26T11:59:59Z' }),
      /strictly after operator apply timestamp/i
    );

    const verified = advanceChangeState(applied, { targetState: 'independently_verified', pevdId: 'PEVD-001', postForensicSha256: freshHash, collectedAtUtc: '2026-12-26T12:15:00Z' });
    assert.strictEqual(verified.state, 'independently_verified');
    assert.strictEqual(evaluateFindingClosure(verified).canClose, true);
  });

  it('production runBlueTeamWorkflow and runAkatsukiFinalGate reject stale PEVD timestamps and bypassed transitions fail-closed', () => {
    const preHash = '1111222233334444555566667777888899990000aaaabbbbccccddddeeeeffff';
    const postHash = 'ffffeeeeddddccccbbbbaaaa0000999988887777666655554444333322221111';
    const staleRecord: ChangeRecord = {
      remId: 'REM-901', findingId: 'FND-901', state: 'independently_verified', preChangeSha256: preHash,
      preparedArtifactSha256: 'prep-sha256-901', operatorConfirmedBy: 'alice.secops',
      appliedAtUtc: '2026-12-26T12:00:00Z', targetEnvironment: 'prod-edge',
      pevdId: 'PEVD-901', postForensicSha256: postHash, postForensicCollectedAtUtc: '2026-12-26T11:59:00Z'
    };

    const gateCheck = evaluateBlueTeamLifecycleGate([staleRecord]);
    assert.strictEqual(gateCheck.enforced, true);
    assert.strictEqual(gateCheck.passed, false);
    assert.strictEqual(gateCheck.violations.length, 1);

    const blueBlocked = runBlueTeamWorkflow({ scope: 'local-repository', remediation_records: [staleRecord] });
    assert.strictEqual(blueBlocked.gate_decision, 'blocked');
    assert.ok(blueBlocked.critical_count >= 1);
    assert.strictEqual(blueBlocked.post_forensic_verification?.passed, false);

    const forgedFinalGate = runAkatsukiFinalGate(REPO_ROOT, {
      changed_files: ['src/auth.ts'],
      akatsuki_review: { gate_decision: 'passed', critical_count: 0, high_count: 0, findings: [], remediation_records: [staleRecord] }
    });
    assert.strictEqual(forgedFinalGate.passed, false);
    assert.strictEqual(forgedFinalGate.decision, 'blocked');
    assert.ok(forgedFinalGate.critical_count >= 1);

    const validRecord = advanceChangeState(
      advanceChangeState(
        advanceChangeState(
          { remId: 'REM-902', findingId: 'FND-902', state: 'proposed', preChangeSha256: preHash },
          { targetState: 'prepared', preparedArtifactSha256: 'prep-sha256-902' }
        ),
        { targetState: 'operator_applied', operatorConfirmedBy: 'bob.infra', appliedAtUtc: '2026-12-26T12:00:00Z', targetEnvironment: 'staging-api' }
      ),
      { targetState: 'independently_verified', pevdId: 'PEVD-902', postForensicSha256: postHash, collectedAtUtc: '2026-12-26T12:05:00Z' }
    );
    const validGate = runAkatsukiFinalGate(REPO_ROOT, {
      changed_files: ['src/auth.ts'],
      akatsuki_review: { gate_decision: 'passed', critical_count: 0, high_count: 0, findings: [], remediation_records: [validRecord] }
    });
    assert.strictEqual(validGate.passed, true);
    assert.strictEqual(validGate.decision, 'passed');
  });
});

describe('Group C: Issue #94 PQC Infrastructure Readiness Skill Contract', () => {
  const skillMd = readUtf8(AKATSUKI_SKILL_PATH);
  const manifestTools = loadManifestToolNames();
  const pqcPath = path.join(BLUE_TEAM_DIR, 'pqc-infrastructure-readiness.md');

  it('passes prose hygiene, SKILL.md wiring, line cap, zero dashes, HUMAN_WRITTEN <= 3.0%, and manifest MCP tools', () => {
    const content = assertSkillProseHygiene(pqcPath, 'pqc-infrastructure-readiness', skillMd);
    assertOnlyManifestMcpTools(content, manifestTools, 'pqc-infrastructure-readiness.md');
  });

  it('separates Issue #90 from #94, covers all 8 layers, FIPS 203/204/205, 4 risk domains, zero-secret, and manual Heal', () => {
    const content = readUtf8(pqcPath);
    const patterns = [
      /Issue #90 \(Konoha platform scope\)/i,
      /Issue #94 \(User infrastructure scope\)/i,
      /Passing Issue #90 NEVER proves/i,
      /Layer A: TLS and Network Infrastructure/i,
      /Layer B: SSH/i,
      /Layer C: VPN and Network Security/i,
      /Layer D: PKI and Certificates/i,
      /Layer E: Application and API Cryptography/i,
      /Layer F: Databases and Message Brokers/i,
      /Layer G: Code Signing and Artifact Integrity/i,
      /Layer H: Storage, Backups, and Key Management/i,
      /KMS,\s*HSM,\s*and\s*TPM/i,
      /ML-KEM\s*\(FIPS 203\)/i,
      /ML-DSA\s*\(FIPS 204\)/i,
      /SLH-DSA\s*\(FIPS 205\)/i,
      /Key-establishment risk/i,
      /Signature and authentication risk/i,
      /Symmetric encryption risk/i,
      /Hash and MAC considerations/i,
      /NEVER collect private keys/i,
      /safe metadata interfaces/i,
      /100% manual human execution|operator-led manual remediation/i
    ];
    for (const re of patterns) assert.match(content, re);
  });
});

describe('Group D: Issue #94 Deterministic PQC Assessment Fixtures (6 Mandatory Scenarios)', () => {
  it('Scenario 1 (Hybrid negotiation): TLS 1.3 X25519MLKEM768 verifies hybrid KEX while separating certificate signature risk', () => {
    const kernelCheck = classifyTlsKeyExchange({ type: 'ECDH', name: 'X25519MLKEM768' });
    assert.strictEqual(kernelCheck.classification, 'hybrid_pq');
    assert.strictEqual(kernelCheck.isPostQuantumProtected, true);

    const res = classifyPqcAsset({
      assetId: 'api-edge-hybrid', layer: 'Layer A: TLS', riskDomain: 'key_establishment', externallyReachable: true,
      confidentialityYears: 10, dataSensitivity: 'high', configuredPreference: 'X25519MLKEM768:X25519',
      terminationPoint: 'public-ingress-envoy', runtimeHandshake: makeTlsHandshake('X25519MLKEM768'), signatureAlgorithm: 'ECDSA-P256'
    });
    assert.strictEqual(res.classification, 'verified_hybrid_pq');
    assert.strictEqual(res.runtimeVerified, true);
    assert.strictEqual(res.isPostQuantumProtected, true);
    assert.strictEqual(res.certificateSignatureStatus, 'quantum_vulnerable_signature');
    assert.deepStrictEqual(res.coverageGaps, []);
  });

  it('Scenario 2 (Classical fallback): config prefers hybrid PQ but runtime negotiated X25519 -> classical_only_fallback', () => {
    assert.strictEqual(classifyTlsKeyExchange({ type: 'ECDH', name: 'X25519' }).classification, 'classical_fallback');

    const fallback = classifyPqcAsset({
      assetId: 'api-fallback', layer: 'Layer A: TLS', riskDomain: 'key_establishment', externallyReachable: true,
      confidentialityYears: 7, dataSensitivity: 'high', configuredPreference: 'X25519MLKEM768:X25519:prime256v1',
      terminationPoint: 'public-nginx', runtimeHandshake: makeTlsHandshake('X25519')
    });
    assert.strictEqual(fallback.classification, 'classical_only_fallback');
    assert.strictEqual(fallback.isPostQuantumProtected, false);
    assert.strictEqual(fallback.hndlPriority, 'P0');

    const configOnly = classifyPqcAsset({
      assetId: 'api-config-only', layer: 'Layer A: TLS', riskDomain: 'key_establishment', externallyReachable: true,
      confidentialityYears: 7, dataSensitivity: 'high', configuredPreference: 'X25519MLKEM768:X25519',
      terminationPoint: 'public-nginx', runtimeHandshake: null
    });
    assert.strictEqual(configOnly.classification, 'unknown_unobservable');
    assert.strictEqual(configOnly.isPostQuantumProtected, false);
    assert.ok(configOnly.coverageGaps.length > 0);
  });

  it('Scenario 3 (Unsupported peers): rejects weakening classical security or forcing PQ onto legacy HSM/clients', () => {
    const unsafe = validateMigrationPlan({
      assetId: 'payment-hsm-gateway', unsupportedPeers: ['legacy-pkcs11-hsm-v2', 'partner-java8-client'],
      preservesClassicalFallback: false, proposedTlsMinVersion: 'TLSv1.2', baselineTlsMinVersion: 'TLSv1.3',
      weakensClassicalCipherOrKey: true, forcesPqOnUnsupportedPeers: true, autonomousExecution: true
    });
    assert.strictEqual(unsafe.allowed, false);
    assert.ok(unsafe.violations.length >= 4);

    const safe = validateMigrationPlan({
      assetId: 'payment-hsm-gateway', unsupportedPeers: ['legacy-pkcs11-hsm-v2'],
      preservesClassicalFallback: true, proposedTlsMinVersion: 'TLSv1.3', baselineTlsMinVersion: 'TLSv1.3',
      weakensClassicalCipherOrKey: false, forcesPqOnUnsupportedPeers: false,
      peerUpgradePrerequisite: 'Vendor HSM firmware 4.8+ with FIPS 203/204 scheduled Q3',
      residualRiskDocumented: 'Classical ECDHE X25519 fallback retained for HSM cohort; reviewed quarterly'
    });
    assert.strictEqual(safe.allowed, true);
    assert.deepStrictEqual(safe.violations, []);
  });

  it('Scenario 4 (External TLS termination): edge CDN/ALB P-256 overrides origin hybrid config and logs uncaptured origin hop', () => {
    assert.strictEqual(classifyTlsKeyExchange({ type: 'ECDH', name: 'P-256' }).classification, 'classical_fallback');

    const res = classifyPqcAsset({
      assetId: 'public-cdn-api', layer: 'Layer A: TLS', riskDomain: 'key_establishment', externallyReachable: true,
      confidentialityYears: 10, dataSensitivity: 'high', originConfiguredPreference: 'X25519MLKEM768:X25519',
      terminationPoint: 'external-cdn-alb', originHopObserved: false, runtimeHandshake: makeTlsHandshake('P-256')
    });
    assert.strictEqual(res.classification, 'classical_only_fallback');
    assert.strictEqual(res.isPostQuantumProtected, false);
    assert.strictEqual(res.hndlPriority, 'P0');
    assert.ok(res.coverageGaps.some((g) => g.includes('origin-hop')));
  });

  it('Scenario 5 (Missing evidence / unobservable layer): records coverageGaps and rejects private-key material fail-closed', () => {
    const unobservable = classifyPqcAsset({
      assetId: 'prod-kms-hsm-cluster', layer: 'Layer H: KMS/HSM', riskDomain: 'key_establishment', externallyReachable: false,
      confidentialityYears: 10, dataSensitivity: 'high', terminationPoint: 'hardware-hsm-partition',
      runtimeHandshake: null, rawMetadataSnippet: 'keyAlias=prod-kek-01 algorithm=RSA-4096 firmware=3.4.1'
    });
    assert.strictEqual(unobservable.classification, 'unknown_unobservable');
    assert.strictEqual(unobservable.runtimeVerified, false);
    assert.strictEqual(unobservable.isPostQuantumProtected, false);
    assert.strictEqual(unobservable.coverageGaps.length, 1);

    const forbiddenPem = ['-----BEGIN ' + 'PRIVATE KEY-----', 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw', '-----END ' + 'PRIVATE KEY-----'].join('\n');
    assert.throws(
      () => classifyPqcAsset({
        assetId: 'leaked-key-attempt', layer: 'Layer H: KMS/HSM', riskDomain: 'key_establishment', externallyReachable: false,
        confidentialityYears: 10, dataSensitivity: 'high', terminationPoint: 'hsm-export', rawMetadataSnippet: forbiddenPem
      }),
      /private-key material is strictly forbidden/i
    );
  });

  it('Scenario 6 (Mixed fleets): prioritizes HNDL P0 external KEX, separates 4 risk domains, and tracks all 4 change states', () => {
    const externalHealthcareKex = classifyPqcAsset({
      assetId: 'ehr-public-api-kex', layer: 'Layer A: TLS', riskDomain: 'key_establishment', externallyReachable: true,
      confidentialityYears: 10, dataSensitivity: 'high', terminationPoint: 'public-alb',
      runtimeHandshake: makeTlsHandshake('X25519'), signatureAlgorithm: 'ECDSA-P256'
    });
    const internalTelemetryKex = classifyPqcAsset({
      assetId: 'internal-metrics-collector', layer: 'Layer F: Broker', riskDomain: 'key_establishment', externallyReachable: false,
      confidentialityYears: 0.1, dataSensitivity: 'low', terminationPoint: 'private-mesh-sidecar',
      runtimeHandshake: makeTlsHandshake('X25519', 'direct_service')
    });
    const firmwareSigning = classifyPqcAsset({
      assetId: 'offline-firmware-signer', layer: 'Layer G: Code Signing', riskDomain: 'signature_authentication', externallyReachable: false,
      confidentialityYears: 15, dataSensitivity: 'high', terminationPoint: 'offline-signing-hsm', signatureAlgorithm: 'RSA-4096'
    });
    const atRestAes = classifyPqcAsset({
      assetId: 'backup-archive-aes256', layer: 'Layer H: Storage', riskDomain: 'symmetric_encryption', externallyReachable: false,
      confidentialityYears: 10, dataSensitivity: 'high', terminationPoint: 'object-storage-sse', symmetricOrHashAlgorithm: 'AES-256-GCM'
    });
    const tokenHmac = classifyPqcAsset({
      assetId: 'webhook-hmac-sha256', layer: 'Layer E: App Crypto', riskDomain: 'hash_mac', externallyReachable: true,
      confidentialityYears: 1, dataSensitivity: 'moderate', terminationPoint: 'api-gateway', symmetricOrHashAlgorithm: 'HMAC-SHA256'
    });

    assert.strictEqual(externalHealthcareKex.hndlPriority, 'P0');
    assert.strictEqual(externalHealthcareKex.classification, 'quantum_vulnerable_kex');
    assert.strictEqual(externalHealthcareKex.certificateSignatureStatus, 'quantum_vulnerable_signature');
    assert.strictEqual(firmwareSigning.hndlPriority, 'P1');
    assert.strictEqual(firmwareSigning.classification, 'quantum_vulnerable_signature');
    assert.strictEqual(internalTelemetryKex.hndlPriority, 'P2');
    assert.strictEqual(atRestAes.classification, 'symmetric_or_hash_separate_analysis');
    assert.strictEqual(tokenHmac.classification, 'symmetric_or_hash_separate_analysis');

    const base = (id: string): ChangeRecord => ({ remId: `REM-${id}`, findingId: `FND-${id}`, state: 'proposed', preChangeSha256: `pre-${id}-sha256` });
    const prep = (r: ChangeRecord, id: string) => advanceChangeState(r, { targetState: 'prepared', preparedArtifactSha256: `diff-${id}` });
    const apply = (r: ChangeRecord, env: string) => advanceChangeState(r, { targetState: 'operator_applied', operatorConfirmedBy: 'bob.infra', appliedAtUtc: '2026-12-26T13:00:00Z', targetEnvironment: env });
    const verify = (r: ChangeRecord, id: string) => advanceChangeState(r, { targetState: 'independently_verified', pevdId: `PEVD-${id}`, postForensicSha256: `post-${id}-sha256`, collectedAtUtc: '2026-12-26T13:20:00Z' });

    const fleet = [
      base('101'),
      prep(base('102'), '102'),
      apply(prep(base('103'), '103'), 'prod-alb-us1'),
      verify(apply(prep(base('104'), '104'), 'prod-alb-eu1'), '104')
    ];
    assert.deepStrictEqual(fleet.map((r) => r.state), ['proposed', 'prepared', 'operator_applied', 'independently_verified']);
    assert.deepStrictEqual(fleet.map((r) => evaluateFindingClosure(r).canClose), [false, false, false, true]);
  });
});
