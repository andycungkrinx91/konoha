#!/usr/bin/env node
'use strict';

/**
 * tests/test_akatsuki_claude_bughunter_integration.js
 *
 * Verifies integration of elementalsouls/Claude-BugHunter (MIT) red-team audit
 * capabilities into Akatsuki:
 * 1. Canonical red-team references + Skill Guardian safety (score === 0).
 * 2. Fail-closed authorization across all 7 new akatsuki-skill/red-team/* routes.
 * 3. Domain routing, OWASP/MITRE recon methods, and probe library completeness.
 * 4. Red-team workflow execution (blocked unauthorized/external vs passed sandbox).
 * 5. Cross-harness agent deployment + Zero-Hidden-Errors self-audit.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TMP_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-cbh-integration-'));
process.env.HOME = TMP_HOME;
process.env.USERPROFILE = TMP_HOME;
process.env.KONOHA_HOME = path.join(TMP_HOME, '.konoha');
process.env.KONOHA_DB_PATH = path.join(TMP_HOME, 'konoha.db');
process.env.KONOHA_LAB_DB_ROOT = path.join(TMP_HOME, 'akatsuki-lab');
process.env.KONOHA_AKATSUKI_REDTEAM = '1';

const ROOT = path.resolve(__dirname, '..');
const AKATSUKI_SKILL_DIR = path.join(ROOT, 'src', 'templates', 'skills', 'akatsuki-skill');

const skillGuardian = require('../dist/src/workflow/kage-reviewer/skill_guardian');
const { getSkill } = require('../dist/src/mcp/skills_retrieval');
const { syncAllGlobalClientSkills, getGlobalHarnessSkillTargets } = require('../dist/src/global_skill_sync');
const ompManager = require('../dist/src/omp_manager');
const piManager = require('../dist/src/pi_manager');
const {
  AUDIT_DOMAIN_CATALOG,
  STANDARD_ATTACK_METHODS,
  STANDARD_PAYLOAD_LIBRARY,
  resolveAuditDomains,
  buildReconDirective
} = require('../dist/src/workflow/akatsuki/recon');
const {
  runRedTeamWorkflow,
  auditErrorSuppression
} = require('../dist/src/workflow/akatsuki/workflows');

const EXPECTED_DOMAINS = [
  'xss-audit',
  'sqli-audit',
  'ssrf-audit',
  'idor-audit',
  'api-security-audit',
  'cloud-iam-audit',
  'bug-hunting-methodology'
];

const MOCK_LAB_OPTS = {
  engine: 'docker',
  runner: () => ({ status: 0, stdout: '/usr/bin/docker', stderr: '' }),
  mockLabStatus: { exists: true, running: false, network_isolated: true, details: 'mocked lab' },
  mockCleanupResult: { cleanup_confirmed: true, engine: 'docker', message: 'mocked cleanup' }
};

function runTests() {
  try {
    console.log('Running test_akatsuki_claude_bughunter_integration.js...\n');

    // Guardian safety & MIT attribution across adapted reference docs
    const guardianRes = skillGuardian.scanSkillDirectory(AKATSUKI_SKILL_DIR, 'akatsuki-skill');
    assert.strictEqual(guardianRes.verdict, 'allow', `akatsuki-skill must pass Skill Guardian: ${JSON.stringify(guardianRes.findings)}`);
    assert.strictEqual(guardianRes.safe, true);
    assert.strictEqual(guardianRes.score, 0, `Expected score 0 for safe skill docs, got ${guardianRes.score}`);

    for (const slug of EXPECTED_DOMAINS) {
      const refPath = path.join(AKATSUKI_SKILL_DIR, 'references', 'red-team', `${slug}.md`);
      assert.ok(fs.existsSync(refPath), `Missing red-team reference: ${refPath}`);
      const body = fs.readFileSync(refPath, 'utf8');
      assert.match(body, /Claude-BugHunter/i, `${slug}.md must attribute Claude-BugHunter`);
      assert.match(body, /MIT/i, `${slug}.md must note MIT license provenance`);
    }
    console.log('  ✓ All 7 Claude-BugHunter red-team references exist and pass Skill Guardian (score 0)');

    // Sync across all 8 harnesses & enforce @akatsuki-only authorization
    const syncRes = syncAllGlobalClientSkills({ homeDir: TMP_HOME });
    assert.strictEqual(syncRes.ok, true, 'Global skill sync across harnesses must succeed');
    for (const target of getGlobalHarnessSkillTargets(TMP_HOME)) {
      for (const slug of EXPECTED_DOMAINS) {
        const dest = path.join(target.skillsDir, 'akatsuki-skill', 'references', 'red-team', `${slug}.md`);
        assert.ok(fs.existsSync(dest), `Synced harness ${target.client} missing ${slug}.md`);
      }
    }

    for (const slug of EXPECTED_DOMAINS) {
      const route = `akatsuki-skill/red-team/${slug}`;
      for (const nonAkatsuki of ['genin', 'anbu', 'jonin', 'kage', 'sannin']) {
        const denied = JSON.parse(getSkill(route, nonAkatsuki));
        assert.strictEqual(
          denied.code,
          'SKILL_AUTHORIZATION_DENIED',
          `Non-akatsuki agent ${nonAkatsuki} must be denied ${route}`
        );
      }
      const allowed = JSON.parse(getSkill(route, 'akatsuki'));
      assert.ok(
        allowed.content && allowed.content.includes('Claude-BugHunter'),
        `@akatsuki must be able to retrieve ${route}`
      );
    }
    console.log('  ✓ Synced across all 8 client harnesses and access-controlled strictly to @akatsuki');

    // Domain resolution, OWASP/MITRE methods, and probe library checks
    assert.strictEqual(AUDIT_DOMAIN_CATALOG.length, 7);
    for (const domainId of ['xss', 'sqli', 'ssrf', 'idor', 'api_security', 'cloud_iam', 'methodology']) {
      assert.ok(AUDIT_DOMAIN_CATALOG.some(d => d.id === domainId), `AUDIT_DOMAIN_CATALOG missing ${domainId}`);
    }
    assert.ok(Array.isArray(STANDARD_PAYLOAD_LIBRARY.xss) && STANDARD_PAYLOAD_LIBRARY.xss.length > 0);
    assert.ok(Array.isArray(STANDARD_PAYLOAD_LIBRARY.sqli) && STANDARD_PAYLOAD_LIBRARY.sqli.length > 0);
    assert.ok(Array.isArray(STANDARD_PAYLOAD_LIBRARY.api_audit) && STANDARD_PAYLOAD_LIBRARY.api_audit.length > 0);
    assert.ok(Array.isArray(STANDARD_PAYLOAD_LIBRARY.cloud_iam_indicators) && STANDARD_PAYLOAD_LIBRARY.cloud_iam_indicators.length > 0);
    assert.ok(STANDARD_ATTACK_METHODS.some(m => /XSS/i.test(m.name)));
    assert.ok(STANDARD_ATTACK_METHODS.some(m => /IDOR/i.test(m.name)));
    assert.ok(STANDARD_ATTACK_METHODS.some(m => /API Misconfiguration/i.test(m.name)));
    assert.ok(STANDARD_ATTACK_METHODS.some(m => /Cloud IAM/i.test(m.name)));

    const cloudDirective = buildReconDirective({
      target: 'localhost:4566',
      task: 'Audit SSRF metadata, IDOR BOLA endpoints, and AWS Cognito RUM IAM role permissions'
    });
    const resolvedIds = resolveAuditDomains(cloudDirective.chunin_task).map(d => d.id);
    assert.ok(resolvedIds.includes('ssrf'));
    assert.ok(resolvedIds.includes('idor'));
    assert.ok(resolvedIds.includes('cloud_iam'));
    assert.ok(cloudDirective.recommended_skill_references.includes('akatsuki-skill/red-team/cloud-iam-audit'));
    console.log('  ✓ Domain routing, OWASP/MITRE recon methods, and probe library verified');

    // Red-Team workflow execution: fail-closed cases + authorized mocked sandbox pass
    const unauthBlocked = runRedTeamWorkflow({
      agentName: 'akatsuki',
      task: 'Audit XSS and SQLi routes',
      target: 'localhost:3000',
      authorized: false
    });
    assert.strictEqual(unauthBlocked.status, 'blocked');

    const externalBlocked = runRedTeamWorkflow({
      agentName: 'akatsuki',
      task: 'Audit Cloud IAM and SSRF',
      target: 'https://external-prod.example.com',
      authorized: true
    });
    assert.strictEqual(externalBlocked.status, 'blocked');

    const authorizedRun = runRedTeamWorkflow({
      agentName: 'akatsuki',
      task: 'Authorized red-team audit covering XSS, SQLi, SSRF, IDOR, mass assignment, and Cloud IAM',
      target: 'localhost:3000',
      authorized: true
    }, MOCK_LAB_OPTS);
    assert.strictEqual(authorizedRun.status, 'completed');
    assert.strictEqual(authorizedRun.gate_decision, 'passed');
    assert.strictEqual(authorizedRun.cleanup_confirmed, true);
    assert.strictEqual(authorizedRun.recommended_skill_references.length, 7);
    console.log('  ✓ Fail-closed blocking and authorized sandbox recon directives verified');

    // Cross-client Akatsuki profile deployment + Zero-Hidden-Errors self-audit
    const ompRes = ompManager.deployOmpAgents({ home: TMP_HOME, silent: true });
    assert.ok(ompRes.ok);
    const ompAkatsuki = fs.readFileSync(path.join(TMP_HOME, '.omp', 'agent', 'agents', 'akatsuki.md'), 'utf8');
    assert.match(ompAkatsuki, /akatsuki-skill\/red-team\/xss-audit/);

    const piAgentsDir = path.join(TMP_HOME, '.pi', 'agent', 'agents');
    const piWritten = piManager.deployPiAgentProfiles(piAgentsDir, { silent: true });
    assert.ok(Array.isArray(piWritten) && piWritten.includes('akatsuki'));
    const piAkatsuki = fs.readFileSync(path.join(piAgentsDir, 'akatsuki.md'), 'utf8');
    assert.match(piAkatsuki, /akatsuki-skill\/red-team\/cloud-iam-audit/);

    const selfAudit = auditErrorSuppression(ROOT, {
      changedFiles: ['src/workflow/akatsuki/recon.ts', 'src/workflow/akatsuki/tool_registry.ts']
    });
    assert.deepStrictEqual(
      selfAudit.findings,
      [],
      `Akatsuki recon/registry modules must pass Zero-Hidden-Errors audit: ${JSON.stringify(selfAudit.findings)}`
    );
    console.log('  ✓ Cross-harness agent profiles & Zero-Hidden-Errors audit verified');

    console.log('\n✅ ALL CLAUDE-BUGHUNTER AKATSUKI INTEGRATION TESTS PASSED!');
  } finally {
    try {
      fs.rmSync(TMP_HOME, { recursive: true, force: true });
    } catch (cleanupErr) {
      console.error('Failed to clean temp home:', cleanupErr);
    }
  }
}

runTests();
