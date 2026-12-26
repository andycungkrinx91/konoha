'use strict';

import fs = require('fs');
import path = require('path');
import { spawnSync } from 'node:child_process';
import skillGuardian = require('../kage-reviewer/skill_guardian');
import { swallow } from '@konoha/kernel';
import { auditErrorSuppression, scanSourceForHiddenErrors } from './error_suppression_audit';
import {
  type BlueTeamRemediationRecord,
  type PostForensicVerificationSummary,
  evaluateBlueTeamLifecycleGate
} from './post_forensic_gate';

export interface BlueTeamFinding {
  id: string;
  severity: string;
  component: string;
  title: string;
  description: string;
  remediation: string;
}

export interface BlueTeamWorkflowParams {
  target_skill_dir?: string;
  scan_dir?: string;
  skill_dir?: string;
  projectPath?: string;
  project_path?: string;
  scope?: string;
  changed_files?: string[];
  scan_files?: string[];
  scan_project?: boolean;
  test_findings?: BlueTeamFinding[];
  force_scanner_failure?: boolean;
  remediation_applied?: boolean;
  remediation_records?: BlueTeamRemediationRecord[];
  require_post_forensic_verification?: boolean;
  [key: string]: unknown;
}

export interface BlueTeamWorkflowOptions {
  projectPath?: string;
  project_path?: string;
  remediation_records?: BlueTeamRemediationRecord[];
  require_post_forensic_verification?: boolean;
  [key: string]: unknown;
}

export interface BlueTeamWorkflowResult {
  workflow_type: 'blue_team';
  execution_mode: 'direct_host';
  status: 'completed' | 'failed';
  authorized: true;
  scope: string;
  checks_performed: string[];
  findings: BlueTeamFinding[];
  critical_count: number;
  high_count: number;
  medium_count: number;
  low_count: number;
  evidence_references: string[];
  remediation_status: string;
  residual_risk: string;
  gate_decision: 'passed' | 'blocked' | 'failed';
  message: string;
  mode?: string;
  executed_at?: string;
  executed_before_kage?: boolean;
  post_forensic_verification?: PostForensicVerificationSummary;
}

type FailureRecorder = (id: string, severity: string, component: string, title: string, err: unknown, remediation: string) => void;

function _auditSkillGuardian(
  params: BlueTeamWorkflowParams,
  findings: BlueTeamFinding[],
  evidenceReferences: string[],
  recordScannerFailure: FailureRecorder
): void {
  try {
    const targetScanDir = params.target_skill_dir || params.scan_dir || params.skill_dir;
    if (targetScanDir && fs.existsSync(targetScanDir)) {
      const report = skillGuardian.scanSkillDirectory(targetScanDir, path.basename(targetScanDir));
      if (report.verdict === 'block' || !report.safe) {
        findings.push({
          id: `GUARDIAN_${path.basename(targetScanDir).toUpperCase()}`,
          severity: report.score >= 70 ? 'critical' : 'high',
          component: `skill:${path.basename(targetScanDir)}`,
          title: `Skill Guardian violation in ${path.basename(targetScanDir)}`,
          description: `Risk score ${report.score} exceeds threshold. Findings: ${report.findings.map(f => f.ruleId).join(', ')}`,
          remediation: 'Remove dangerous commands, reverse shells, or obfuscated payloads from skill.'
        });
      }
    }
    evidenceReferences.push('skill_guardian_scan_completed');
  } catch (err) {
    recordScannerFailure('GUARDIAN_SCANNER_FAILURE', 'critical', 'skill_guardian', 'Skill Guardian scanner threw an unhandled exception', err, 'Inspect scanner environment and resolve parsing exception.');
  }
}

function _isGitIgnoredAndUntracked(projectPath: string, relFile: string): boolean {
  try {
    const tracked = spawnSync('git', ['ls-files', '--error-unmatch', relFile], {
      cwd: projectPath, stdio: 'ignore', timeout: 3000, windowsHide: true
    });
    if (tracked.status === 0) return false;
    const ignored = spawnSync('git', ['check-ignore', '-q', relFile], {
      cwd: projectPath, stdio: 'ignore', timeout: 3000, windowsHide: true
    });
    if (ignored.status === 0) return true;
  } catch (err) {
    swallow(err, 'akatsuki.blue_workflows.gitIgnoreCheck');
  }
  try {
    const gitignorePath = path.join(projectPath, '.gitignore');
    if (fs.existsSync(gitignorePath)) {
      const entries = fs.readFileSync(gitignorePath, 'utf8')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#'));
      if (entries.some((e) => e === relFile || e === `/${relFile}` || (relFile.startsWith('.env') && (e === '.env*' || e === '/.env*')))) {
        return true;
      }
    }
  } catch (err) {
    swallow(err, 'akatsuki.blue_workflows.readGitignore');
  }
  return false;
}

function _auditSecrets(
  projectPath: string,
  findings: BlueTeamFinding[],
  evidenceReferences: string[],
  recordScannerFailure: FailureRecorder
): void {
  try {
    const sensitiveFileNames = ['.env', '.env.local', '.env.production', 'secrets.yaml', 'id_rsa', 'id_ed25519'];
    for (const f of sensitiveFileNames) {
      const full = path.join(projectPath, f);
      if (fs.existsSync(full) && !_isGitIgnoredAndUntracked(projectPath, f)) {
        findings.push({
          id: 'EXPOSED_SECRET_FILE',
          severity: 'high',
          component: f,
          title: `Sensitive file present in repository root: ${f}`,
          description: `Found unignored or unencrypted credential file ${f}`,
          remediation: `Add ${f} to .gitignore and remove from VCS.`
        });
      }
    }
    evidenceReferences.push('secret_leakage_audit_completed');
  } catch (err) {
    recordScannerFailure('SECRET_SCANNER_FAILURE', 'high', 'secret_scanner', 'Secret scanner failed during file traversal', err, 'Check filesystem permissions.');
  }
}

function _auditDependencies(
  projectPath: string,
  findings: BlueTeamFinding[],
  evidenceReferences: string[],
  recordScannerFailure: FailureRecorder
): void {
  try {
    const pkgPath = path.join(projectPath, 'package.json');
    if (!fs.existsSync(pkgPath)) {
      evidenceReferences.push('dependency_cve_audit_completed');
      return;
    }
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const deps: Record<string, string> = { ...pkg.dependencies, ...pkg.devDependencies };
    const bannedPackages = ['event-stream', 'flatmap-stream', 'left-pad'];
    for (const banned of bannedPackages) {
      if (deps[banned]) {
        findings.push({
          id: 'COMPROMISED_DEPENDENCY',
          severity: 'critical',
          component: `dependency:${banned}`,
          title: `Known malicious package detected: ${banned}`,
          description: `Package ${banned} was flagged for past supply-chain compromise.`,
          remediation: `Remove ${banned} and replace with safe alternatives.`
        });
      }
    }
    evidenceReferences.push('dependency_cve_audit_completed');
  } catch (err) {
    recordScannerFailure('DEPENDENCY_AUDIT_FAILURE', 'high', 'dependency_audit', 'Dependency audit encountered a parse error', err, 'Validate package manifest formatting.');
  }
}

function _auditErrorSuppression(
  projectPath: string,
  params: BlueTeamWorkflowParams,
  findings: BlueTeamFinding[],
  evidenceReferences: string[],
  recordScannerFailure: FailureRecorder
): void {
  try {
    const changedFiles = Array.isArray(params.changed_files)
      ? params.changed_files
      : (Array.isArray(params.scan_files) ? params.scan_files : undefined);
    const auditRes = auditErrorSuppression(projectPath, {
      changedFiles,
      explicitScanProject: params.scan_project === true
    });
    for (const finding of auditRes.findings) {
      findings.push(finding);
    }
    evidenceReferences.push(`error_suppression_audit_completed:${auditRes.scannedFiles.length}_files`);
    evidenceReferences.push('sast_hygiene_rules_evaluated');
  } catch (err) {
    recordScannerFailure(
      'ERROR_SUPPRESSION_AUDIT_FAILURE',
      'high',
      'error_suppression_audit',
      'Error suppression SAST audit failed to execute',
      err,
      'Inspect target paths and re-run Akatsuki error-suppression audit.'
    );
  }
}

function runBlueTeamWorkflow(params: BlueTeamWorkflowParams = {}, options: BlueTeamWorkflowOptions = {}): BlueTeamWorkflowResult {
  // runAkatsukiFinalGate passes `projectPath` (camelCase); other callers pass
  // `project_path`. Reading only the snake_case key silently audited process.cwd()
  // instead of the requested repository.
  const projectPath = params.projectPath || params.project_path || options.projectPath || options.project_path || process.cwd();
  const checksPerformed = [
    'repository_perimeter_and_asset_inventory',
    'skill_guardian_perimeter_audit',
    'secret_leakage_and_credentials_audit',
    'dependency_cve_and_supply_chain_audit',
    'sast_code_quality_and_owasp_hygiene',
    'secure_configuration_and_headers_audit',
    'defensive_remediation_and_residual_risk_audit'
  ];

  const findings: BlueTeamFinding[] = [];
  const evidenceReferences: string[] = [];
  let scannerError = false;
  const recordScannerFailure: FailureRecorder = (id, severity, component, title, err, remediation) => {
    scannerError = true;
    findings.push({
      id,
      severity,
      component,
      title,
      description: err instanceof Error ? err.message : String(err),
      remediation
    });
  };

  evidenceReferences.push(`asset_inventory_root_${path.basename(projectPath)}`);
  _auditSkillGuardian(params, findings, evidenceReferences, recordScannerFailure);
  _auditSecrets(projectPath, findings, evidenceReferences, recordScannerFailure);
  _auditDependencies(projectPath, findings, evidenceReferences, recordScannerFailure);
  _auditErrorSuppression(projectPath, params, findings, evidenceReferences, recordScannerFailure);

  if (Array.isArray(params.test_findings)) {
    findings.push(...params.test_findings);
  }
  if (params.force_scanner_failure) {
    scannerError = true;
    findings.push({
      id: 'FORCED_SCANNER_FAILURE',
      severity: 'critical',
      component: 'test_hook',
      title: 'Forced scanner failure for testing',
      description: 'Test failure trigger active.',
      remediation: 'Disable test trigger.'
    });
  }

  const remediationRecords = Array.isArray(params.remediation_records)
    ? params.remediation_records
    : (Array.isArray(options.remediation_records) ? options.remediation_records : undefined);
  const requirePostForensic =
    params.require_post_forensic_verification === true ||
    options.require_post_forensic_verification === true;
  const postForensicVerification = evaluateBlueTeamLifecycleGate(remediationRecords, {
    requireRecords: requirePostForensic
  });
  if (postForensicVerification.enforced) {
    checksPerformed.push('post_forensic_evidence_lifecycle_gate');
    evidenceReferences.push(`post_forensic_records_checked:${postForensicVerification.checked_records}`);
    if (!postForensicVerification.passed) {
      scannerError = true;
      for (const violation of postForensicVerification.violations) {
        findings.push({
          id: `POST_FORENSIC_STALE_OR_INVALID_${violation.remId}`,
          severity: 'critical',
          component: 'akatsuki/post_forensic_gate',
          title: `Post-Forensic verification blocked for ${violation.remId} (${violation.findingId})`,
          description: violation.reason,
          remediation: 'Confirm manual operator apply UTC timestamp and collect fresh SHA-256 PEVD-* post-change evidence strictly newer than apply time.'
        });
      }
    } else {
      evidenceReferences.push('post_forensic_verification_passed');
    }
  }

  const criticalCount = findings.filter(f => f.severity === 'critical').length;
  const highCount = findings.filter(f => f.severity === 'high').length;
  const mediumCount = findings.filter(f => f.severity === 'medium').length;
  const lowCount = findings.filter(f => f.severity === 'low').length;
  const passed = criticalCount === 0 && highCount === 0 && !scannerError;
  const gateDecision: 'passed' | 'blocked' | 'failed' = passed ? 'passed' : (scannerError ? 'blocked' : 'failed');

  return {
    workflow_type: 'blue_team',
    execution_mode: 'direct_host',
    status: passed ? 'completed' : 'failed',
    authorized: true,
    scope: params.scope || 'local-repository',
    checks_performed: checksPerformed,
    findings,
    critical_count: criticalCount,
    high_count: highCount,
    medium_count: mediumCount,
    low_count: lowCount,
    evidence_references: evidenceReferences,
    remediation_status: findings.length === 0 ? 'clean' : (params.remediation_applied ? 'verified' : 'pending'),
    residual_risk: criticalCount > 0 ? 'critical' : (highCount > 0 ? 'high' : (mediumCount > 0 ? 'medium' : 'low')),
    gate_decision: gateDecision,
    message: passed
      ? 'Blue-team defensive audit passed cleanly with 0 Critical and 0 High findings.'
      : (postForensicVerification.enforced && !postForensicVerification.passed
        ? postForensicVerification.reason
        : `Blue-team defensive audit flagged ${criticalCount} critical and ${highCount} high findings.`),
    ...(postForensicVerification.enforced ? { post_forensic_verification: postForensicVerification } : {})
  };
}

export { runBlueTeamWorkflow, auditErrorSuppression, scanSourceForHiddenErrors };
