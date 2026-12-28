#!/usr/bin/env node
/**
 * Regression test for GitHub Issue #101:
 * Verifies pqc-infrastructure-readiness.md stays strictly read-only assessment
 * and phased remediation planning only, while six-stage-blue-team-lifecycle.md
 * preserves the global six-stage lifecycle untouched.
 */
'use strict';

const assert: typeof import('node:assert/strict') = require('node:assert/strict');
const fs: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');
const { describe, it } = require('node:test') as typeof import('node:test');

const REPO_ROOT = path.resolve(__dirname, '..');
const BLUE_TEAM_DIR = path.join(REPO_ROOT, 'src', 'templates', 'skills', 'akatsuki-skill', 'references', 'blue-team');
const PQC_PATH = path.join(BLUE_TEAM_DIR, 'pqc-infrastructure-readiness.md');
const LIFECYCLE_PATH = path.join(BLUE_TEAM_DIR, 'six-stage-blue-team-lifecycle.md');
const { detectDocsAi } = require(path.join(REPO_ROOT, 'dist', 'src', 'workflow', 'kage-reviewer', 'docs_ai_detector.js'));

describe('Issue #101: PQC infrastructure readiness skill is strictly plan-only', () => {
  const pqc = fs.readFileSync(PQC_PATH, 'utf8');
  const lifecycle = fs.readFileSync(LIFECYCLE_PATH, 'utf8');

  it('frontmatter and prose enforce plan-only scope with zero dashes and <= 500 lines', () => {
    const lines = pqc.split(/\r?\n/);
    assert.ok(lines.length <= 500, `Expected <= 500 lines, got ${lines.length}`);
    assert.strictEqual(pqc.includes('\u2014'), false, 'Must contain zero em-dashes');
    assert.strictEqual(pqc.includes('\u2013'), false, 'Must contain zero en-dashes');

    const frontmatter = pqc.match(/^---\n([\s\S]*?)\n---/)?.[1] || '';
    assert.match(frontmatter, /Strictly plan-only/i);
    assert.doesNotMatch(frontmatter, /operator-led remediation inside the six-stage/i);

    const scan = detectDocsAi(PQC_PATH);
    assert.strictEqual(scan.error, undefined);
    assert.strictEqual(scan.label, 'NO_PATTERN_FLAGS', `Expected NO_PATTERN_FLAGS, got ${scan.label} (score=${scan.score})`);
    assert.strictEqual(scan.score, 0, `Expected score 0, got ${scan.score}`);
    assert.strictEqual(scan.flagged_paragraph_ratio, 0, `Expected flagged_paragraph_ratio 0, got ${scan.flagged_paragraph_ratio}`);
  });

  it('covers required assessment scope, observation fields, risk separation, conditional NIST guidance, and report sections', () => {
    const required = [
      /Issue #90 \(Konoha platform scope\)/i,
      /Issue #94 \(User infrastructure scope\)/i,
      /Layer A: TLS and Network Infrastructure/i,
      /Layer B: SSH/i,
      /Layer C: VPN and Network Security/i,
      /Layer D: PKI and Certificates/i,
      /Layer E: Application and API Cryptography/i,
      /Layer F: Databases and Message Brokers/i,
      /Layer G: Code Signing and Artifact Integrity/i,
      /Layer H: Storage, Backups, and Key Management/i,
      /service-to-service negotiation/i,
      /Timestamp and source reference/i,
      /Coverage limitations/i,
      /Confidence/i,
      /Configured preference alone/i,
      /Key-establishment risk/i,
      /Signature and authentication risk/i,
      /Symmetric encryption risk/i,
      /Hash and MAC considerations/i,
      /ML-KEM \(FIPS 203\)/i,
      /ML-DSA \(FIPS 204\)/i,
      /SLH-DSA \(FIPS 205\)/i,
      /ONLY where the target protocol, library build, vendor product, hardware module, and peer cohort actually support them/i,
      /Executive summary and scope/i,
      /Cryptographic inventory and evidence references/i,
      /Separated findings, risks, unknowns, and coverage gaps/i,
      /HNDL and data-lifetime risk ranking/i,
      /Target capability recommendations/i,
      /Phased remediation roadmap/i,
      /Vendor and product support questions/i,
      /Residual risk and owner decisions/i,
      /Proposed validation criteria/i,
      /Proposed rollback criteria/i,
      /outside this workflow/i
    ];
    for (const re of required) assert.match(pqc, re);
  });

  it('forbids PQC Heal execution, State 2->3 handoff, operator execution records, and mandatory Stage 5 Post-Forensic checks', () => {
    const forbidden = [
      /Run every PQC assessment strictly through `akatsuki-skill\/blue-team\/six-stage-blue-team-lifecycle`/i,
      /Seven Fresh Stage 5 Post-Forensic Verification Checks/i,
      /Operator Confirmation Record \(State 2 to State 3 Handoff\)/i,
      /\bapplied_by:\s*"<named-human-operator>"/i,
      /\bapplied_at_utc:\s*"\d{4}-/i,
      /\bfresh_exports_path:/i,
      /Before Stage 5 begins, the human operator records explicit execution proof/i,
      /Verify all seven checks on fresh `PEVD-\*` evidence before promoting any item to State 4/i,
      /6\. \*\*Prepared changes\*\*:/i,
      /7\. \*\*Operator-confirmed applied changes\*\*:/i,
      /8\. \*\*Independently verified results\*\*:/i
    ];
    for (const re of forbidden) assert.doesNotMatch(pqc, re, `Forbidden execution-lifecycle directive found: ${re}`);
  });

  it('preserves the global six-stage lifecycle untouched in six-stage-blue-team-lifecycle.md', () => {
    assert.match(lifecycle, /`Forensic -> Reporting -> Plan -> Heal -> Post-Forensic -> Post-Reporting`/);
  });
});
