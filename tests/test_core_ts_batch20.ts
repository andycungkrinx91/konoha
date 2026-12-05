'use strict';

require('./helpers/isolate_db.ts');

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

function checkExportsMatch(mod, expectedKeys, label) {
  for (const key of expectedKeys) {
    assert.ok(key in mod, `${label} missing export "${key}"`);
  }
}

async function run() {
  console.log('Running test_core_ts_batch20...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha_batch20_'));
  const prevLabRoot = process.env.KONOHA_LAB_DB_ROOT;
  process.env.KONOHA_LAB_DB_ROOT = path.join(tmpDir, 'lab-root');

  try {
    const labDb = require('../dist/src/workflow/akatsuki/lab_db');
    const labAudit = require('../dist/src/workflow/akatsuki/lab_audit');
    const lab = require('../dist/src/workflow/akatsuki/lab');
    const toolReg = require('../dist/src/workflow/akatsuki/tool_registry');
    const initMod = require('../dist/src/workflow/akatsuki/init');
    const reportMod = require('../dist/src/workflow/akatsuki/report');
    const blueMod = require('../dist/src/workflow/akatsuki/blue_workflows');
    const workflows = require('../dist/src/workflow/akatsuki/workflows');
    const skillGuardian = require('../dist/src/workflow/kage-reviewer/skill_guardian');
    const advisorMonitor = require('../dist/src/workflow/kage-reviewer/advisor_monitor');

    checkExportsMatch(labDb, ['LAB_DB_ENV', 'getLabDbPath', 'openLabDb', 'openLabAuditConnection', 'closeLabDb', 'setupLabSchema', 'purgeLabDb', 'recordRedSkillAudit'], 'akatsuki/lab_db');
    checkExportsMatch(labAudit, ['auditRedSkill'], 'akatsuki/lab_audit');
    checkExportsMatch(lab, ['DEFAULT_LAB_NAME', 'getRequiredEngine', 'detectEngines', 'validateLabPrerequisites', 'executeInLab', 'teardownLab', 'provisionLab', 'stopLab'], 'akatsuki/lab');
    checkExportsMatch(toolReg, ['CURATED_TOOL_REGISTRY', 'VALID_CATEGORIES', 'VALID_SAFETY_CLASSES', 'validateCustomToolProfile', 'getToolProfile', 'listSupportedTools', 'planToolExecution', 'buildPhaseCommand'], 'akatsuki/tool_registry');
    checkExportsMatch(initMod, ['loadKaliToolsCatalog', 'listKaliTools', 'listCustomTools', 'addTool', 'removeTool', 'getToolStatus', 'installToolset', 'initLab'], 'akatsuki/init');
    checkExportsMatch(reportMod, ['buildRedTeamReportModel', 'generateRedTeamReportPdf'], 'akatsuki/report');
    checkExportsMatch(blueMod, ['runBlueTeamWorkflow'], 'akatsuki/blue_workflows');
    checkExportsMatch(workflows, ['validateAuthorization', 'runBlueTeamWorkflow', 'runRedTeamWorkflow', 'runAkatsukiFinalGate', 'dispatchAkatsuki', 'isSecurityApplicable'], 'akatsuki/workflows');
    checkExportsMatch(skillGuardian, ['GUARDIAN_THRESHOLD', 'DANGEROUS_PATTERNS', 'scanSkillDirectory', 'installSkillWithGuardian', 'validateSkillSourceTarget', 'buildSanitizedEnvironment'], 'kage-reviewer/skill_guardian');
    checkExportsMatch(advisorMonitor, ['MAX_ADVISOR_TURN_TOKENS', 'evaluateWorkerTurn', 'evaluateWorkerTurnAsync', 'buildAdvisorCoreCharter', 'superviseLifecycleStage'], 'kage-reviewer/advisor_monitor');

    // Catalog & template resolution from compiled dist/
    const catalog = initMod.loadKaliToolsCatalog();
    assert.ok(Array.isArray(catalog) && catalog.length >= 360, `Kali catalog must load from dist/ (got ${catalog.length})`);

    // Lab DB + red skill audit
    const conn = labDb.openLabDb();
    assert.strictEqual(labAudit.auditRedSkill({ skillName: 'akatsuki-skill', agentName: 'genin', decision: 'denied', code: 'DENIED', reason: 'test' }, { labConn: conn }), true);
    labDb.closeLabDb(conn);
    labDb.purgeLabDb();

    // Skill guardian scan + blue workflow
    const cleanDir = path.join(tmpDir, 'clean-skill');
    fs.mkdirSync(cleanDir, { recursive: true });
    fs.writeFileSync(path.join(cleanDir, 'SKILL.md'), '# Clean Skill\nSafe content.\n', 'utf8');
    const cleanScan = skillGuardian.scanSkillDirectory(cleanDir, 'clean-skill');
    assert.strictEqual(cleanScan.verdict, 'allow');
    const blue = blueMod.runBlueTeamWorkflow({ projectPath: tmpDir, target_skill_dir: cleanDir });
    assert.strictEqual(blue.gate_decision, 'passed');

    // Report generation model + minimal PDF fallback
    const pdfOut = path.join(tmpDir, 'test_report.pdf');
    const pdfRes = await reportMod.generateRedTeamReportPdf({ scope: 'local-repository', gate_decision: 'passed', cleanup_confirmed: true }, { output_path: pdfOut });
    assert.strictEqual(pdfRes.ok, true);
    assert.ok(fs.existsSync(pdfOut));

    // Red-team workflow fail-closed for non-akatsuki agent
    const blocked = workflows.runRedTeamWorkflow({ scope: 'localhost', authorized: true }, { agentName: 'genin' });
    assert.strictEqual(blocked.gate_decision, 'blocked');

    // Advisor monitor supervision + token cap
    const charter = advisorMonitor.buildAdvisorCoreCharter({ stage: 'execution' });
    assert.ok(charter.tokens_used > 0 && charter.tokens_used <= 8192);
    const stageRes = advisorMonitor.superviseLifecycleStage('review', {
      status: { prompt: 'Ship feature', tasks: [{ id: 't1', status: 'completed' }], ai_slop_findings: 0, ai_slop_clean: true }
    });
    assert.strictEqual(stageRes.approved, true);

    console.log('✓ All test_core_ts_batch20 checks passed cleanly!');
  } finally {
    if (prevLabRoot === undefined) delete process.env.KONOHA_LAB_DB_ROOT;
    else process.env.KONOHA_LAB_DB_ROOT = prevLabRoot;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
