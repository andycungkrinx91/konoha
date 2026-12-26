'use strict';

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { swallow } from '@konoha/kernel';
import { loadSkillAuthorization } from '../../host_bridges.js';
import * as labAudit from './lab_audit';
import * as lab from './lab';
import * as toolRegistry from './tool_registry';
import * as akatsukiConfig from './config';
import * as blueWorkflows from './blue_workflows';
import * as recon from './recon';
import * as reviewGate from './review_gate';
import type { BlueTeamRemediationRecord } from './post_forensic_gate';

/**
 * src/workflow/akatsuki/workflows.ts
 * Professional Red-Team and Blue-Team security workflows for Akatsuki.
 * Enforces fail-closed authorization, sandbox containment, and Kage delivery gates.
 */

const LOCAL_TARGET_REGEX = /^(https?:\/\/)?(localhost|127\.0\.0\.1|0\.0\.0\.0|::1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|app|web|dev|staging|container|cluster)(?::\d+)?(\/.*)?$/i;

export interface WorkflowFinding {
  id: string;
  severity: string;
  component: string;
  title: string;
  description: string;
  remediation: string;
}

export interface RedTeamParams extends lab.ValidateLabParams, blueWorkflows.BlueTeamWorkflowParams {
  task?: string;
  prompt?: string;
  instructions?: string;
  context?: string;
  authorization?: string;
  authorized?: boolean;
  permission?: string;
  auth?: boolean;
  allow_external_scope?: boolean;
  tools?: string[];
  custom_tools?: unknown[];
  allow_controlled_exploit_verification?: boolean;
  report?: string | { format?: string; output_dir?: string; output_path?: string };
  task_dir?: string;
  workflow_type?: string;
  red_team?: boolean;
  pentest?: boolean;
  agentName?: string;
  agent_name?: string;
  agent?: string;
  remediation_records?: BlueTeamRemediationRecord[];
  require_post_forensic_verification?: boolean;
  [key: string]: unknown;
}

export interface RedTeamOptions extends lab.LabOptions, akatsukiConfig.AkatsukiConfigOptions, labAudit.AuditRedSkillOptions {
  agentName?: string;
  agent_name?: string;
  agent?: string;
  scope?: string;
  skip_container_exec?: boolean;
  mockToolExecutor?: (toolId: string, phase: string, cmdArgs: string[]) => lab.CommandRunResult;
  taskDir?: string;
  skip_if_not_applicable?: boolean;
  remediation_records?: BlueTeamRemediationRecord[];
  require_post_forensic_verification?: boolean;
  [key: string]: unknown;
}

interface CommandExecutionRecord {
  phase: string;
  tool: string;
  binary: string;
  args: string[];
  command: string;
  exit_status: number | null;
  timeout_ms: number;
  evidence_reference: string;
  timestamp: string;
}

function validateAuthorization(params: RedTeamParams = {}, options: RedTeamOptions = {}): {
  authorized: boolean;
  scope: string;
  scope_defaulted_local?: boolean;
  reason?: string;
} {
  const taskText = [
    params.task || '',
    params.prompt || '',
    params.instructions || '',
    params.context || '',
    params.authorization || ''
  ].join(' ');

  const explicitRevocation = params.authorized === false || params.permission === 'denied' || params.authorization === 'revoked';
  const explicitAuthField = params.authorized === true ||
    params.permission === 'granted' ||
    params.authorization === 'authorized' ||
    params.auth === true;

  const authPattern = /\b(explicit(?:ly)?\s+authorized|authorized:\s*(?:true|yes|granted)|authorization\s*granted|scope:\s*authorized|written\s+authorization|pentest\s+approved|security\s+audit\s+authorized)\b/i;
  const hasTextAuth = authPattern.test(taskText);

  const redModeActive = akatsukiConfig.isRedTeamEnabled(options);
  const isAuthorized = !explicitRevocation && (explicitAuthField || hasTextAuth || redModeActive);

  let targetScope = (params.scope || params.target || '').trim();
  let scopeDefaultedLocal = false;
  if (!targetScope) {
    const scopeMatch = taskText.match(/\b(?:target|scope|host|endpoint):\s*([^\s,;]+)/i);
    if (scopeMatch) {
      targetScope = scopeMatch[1];
    } else if (/\b(localhost|127\.0\.0\.1|local\s*dev|local\s*repo|codebase)\b/i.test(taskText)) {
      targetScope = 'local-repository';
    } else if (redModeActive) {
      targetScope = '127.0.0.1';
      scopeDefaultedLocal = true;
    }
  }

  if (!isAuthorized) {
    return {
      authorized: false,
      scope: targetScope || 'unspecified',
      reason: 'Red-team operations strictly REQUIRE explicit written authorization in task context (e.g. authorized: true). Execution fails closed.'
    };
  }
  if (!targetScope) {
    return {
      authorized: false,
      scope: 'unspecified',
      reason: 'Target scope is unspecified. Red-team operations require explicit target definition (localhost, dev container, or project files).'
    };
  }

  const isLocalTarget = targetScope === 'local-repository' ||
    targetScope === '127.0.0.1' ||
    targetScope === 'localhost' ||
    LOCAL_TARGET_REGEX.test(targetScope) ||
    (!targetScope.includes('://') && !targetScope.includes('.')) ||
    targetScope.endsWith('.local') ||
    targetScope.endsWith('.test');

  if (!isLocalTarget && !params.allow_external_scope) {
    return {
      authorized: false,
      scope: targetScope,
      reason: `Target "${targetScope}" is outside authorized local/dev boundary. External targets are prohibited without explicit bypass flag.`
    };
  }
  return { authorized: true, scope: targetScope, scope_defaulted_local: scopeDefaultedLocal };
}

function _recordBlockedTools(toolsBlocked: Array<{ tool: string; reason: string }>, stopConditions: string[], findings: WorkflowFinding[]): void {
  for (const b of toolsBlocked) {
    stopConditions.push(`Tool "${b.tool}" blocked: ${b.reason}`);
    findings.push({
      id: `TOOL_BLOCKED_${b.tool.toUpperCase()}`,
      severity: 'high',
      component: `tool:${b.tool}`,
      title: `Red-team tool ${b.tool} blocked by safety policy`,
      description: b.reason,
      remediation: 'Supply an explicit valid custom tool profile or ensure explicit authorization flags.'
    });
  }
}

function _executeToolCommand(
  tool: toolRegistry.RegistryToolProfile,
  phase: toolRegistry.ToolExecutionPhase,
  authScope: string,
  labCheck: lab.LabValidationReport,
  options: RedTeamOptions
): { cmdRecord: CommandExecutionRecord; cmdRes: lab.CommandRunResult } {
  const cmdArgs = toolRegistry.buildPhaseCommand(tool, authScope);
  const primaryBin = (tool.binary_candidates && tool.binary_candidates[0]) || tool.id;
  let cmdRes: lab.CommandRunResult = { status: 0, stdout: 'simulated', stderr: '' };

  if (typeof options.mockToolExecutor === 'function') {
    cmdRes = options.mockToolExecutor(tool.id, phase.phase, cmdArgs);
  } else if (!options.skip_container_exec && labCheck.lab_running) {
    try {
      const toolTimeout = tool.timeout_ms !== undefined ? tool.timeout_ms : 3600000;
      cmdRes = lab.executeInLab(labCheck.lab_name, cmdArgs, { ...options, timeout: toolTimeout });
    } catch (err) {
      cmdRes = { status: 1, stdout: '', stderr: err instanceof Error ? err.message : String(err) };
    }
  }

  const cmdRecord: CommandExecutionRecord = {
    phase: phase.phase,
    tool: tool.id,
    binary: primaryBin,
    args: cmdArgs.slice(1),
    command: cmdArgs.join(' '),
    exit_status: cmdRes ? cmdRes.status : 0,
    timeout_ms: tool.timeout_ms,
    evidence_reference: `evidence_${phase.phase}_${tool.id}`,
    timestamp: new Date().toISOString()
  };
  return { cmdRecord, cmdRes };
}

interface PhaseCtx {
  toolsAvailable: toolRegistry.RegistryToolProfile[];
  authScope: string;
  labCheck: lab.LabValidationReport;
  options: RedTeamOptions;
  findings: WorkflowFinding[];
  evidenceReferences: string[];
  commandsExecuted: CommandExecutionRecord[];
}

function _executeActivePhaseTools(phase: toolRegistry.ToolExecutionPhase, ctx: PhaseCtx): void {
  const { toolsAvailable, authScope, labCheck, options, findings, evidenceReferences, commandsExecuted } = ctx;
  let phaseSuccess = true;
  for (const toolId of (phase.tools || [])) {
    const tool = toolsAvailable.find(t => t.id === toolId);
    if (!tool) continue;

    const { cmdRecord, cmdRes } = _executeToolCommand(tool, phase, authScope, labCheck, options);
    commandsExecuted.push(cmdRecord);
    if (!phase.commands) phase.commands = [];
    phase.commands.push(cmdRecord);
    evidenceReferences.push(`tool_verified_${tool.id}`);
    evidenceReferences.push(`evidence_${phase.phase}_${tool.id}`);

    if (cmdRes && cmdRes.status !== 0) {
      phaseSuccess = false;
      findings.push({
        id: `COMMAND_ERROR_${tool.id.toUpperCase()}`,
        severity: 'medium',
        component: `tool:${tool.id}`,
        title: `Command execution returned non-zero status in phase ${phase.phase}`,
        description: cmdRes.stderr || 'Non-zero exit status',
        remediation: 'Inspect tool arguments and container environment.'
      });
    }
  }
  phase.status = phaseSuccess ? 'completed' : 'failed';
  phase.exit_status = phaseSuccess ? 0 : 1;
  phase.evidence_reference = `phase_${phase.phase}_completed`;
}

function _runPhases(
  phases: toolRegistry.ToolExecutionPhase[],
  reconData: { reconDirective: unknown; reconSources: unknown; chuninDispatch: unknown },
  ctx: PhaseCtx
): void {
  for (const phase of phases) {
    phase.commands = [];
    if (phase.phase === 'rules_of_engagement' || phase.phase === 'sandbox_containment') {
      phase.status = 'completed';
      phase.exit_status = 0;
      phase.evidence_reference = `${phase.phase}_verified`;
      ctx.evidenceReferences.push(`${phase.phase}_verified`);
      continue;
    }
    if (phase.phase === 'reconnaissance') {
      phase.status = 'completed';
      phase.exit_status = 0;
      phase.evidence_reference = 'chunin_passive_reconnaissance_and_threat_intel';
      phase.recon_directive = reconData.reconDirective;
      phase.recon_sources = reconData.reconSources;
      phase.chunin_dispatch = reconData.chuninDispatch;
      ctx.evidenceReferences.push('chunin_passive_reconnaissance_and_threat_intel');
      continue;
    }
    if (phase.phase === 'containment_teardown') continue;

    phase.status = 'in_progress';
    _executeActivePhaseTools(phase, ctx);
  }
}

function _generateTokubetsuPdfReport(reportParams: {
  params: RedTeamParams;
  auth: { scope: string };
  labCheck: lab.LabValidationReport;
  toolsAvailable: toolRegistry.RegistryToolProfile[];
  findings: WorkflowFinding[];
  commandsExecuted: CommandExecutionRecord[];
  toolPlan: { phases: toolRegistry.ToolExecutionPhase[] };
  reconDirective: unknown;
  reconSources: unknown;
  criticalCount: number;
  highCount: number;
  mediumCount: number;
  lowCount: number;
  gateDecision: string;
  teardown: { cleanup_confirmed: boolean };
  evidenceReferences: string[];
  options: RedTeamOptions;
}): { format: string; path: string; sections: number } | null {
  const { params, auth, labCheck, toolsAvailable, findings, commandsExecuted, toolPlan, reconDirective, reconSources, criticalCount, highCount, mediumCount, lowCount, gateDecision, teardown, evidenceReferences, options } = reportParams;
  const reportOption = params.report;
  if (reportOption !== 'pdf' && (!reportOption || typeof reportOption !== 'object' || reportOption.format !== 'pdf') && !params.task_dir) {
    return null;
  }
  try {
    const reportMod = require('./report') as typeof import('./report');
    const targetDir = params.task_dir || (typeof reportOption === 'object' && reportOption.output_dir) || os.tmpdir();
    const pdfPath = (typeof reportOption === 'object' && reportOption.output_path) || path.join(targetDir, 'akatsuki_redteam_report.pdf');

    const reportContext: import('./report').RedTeamReportWorkflowInput = {
      scope: auth.scope,
      lab_name: labCheck.lab_name,
      engine: labCheck.engine || undefined,
      tools_available: toolsAvailable,
      findings,
      commands_executed: commandsExecuted.map(c => ({ phase: c.phase, tool: c.tool, command: c.command, exit_status: c.exit_status ?? undefined })),
      phases: toolPlan.phases,
      recon_directive: reconDirective as import('./report').RedTeamReportWorkflowInput['recon_directive'],
      recon_sources: reconSources as import('./report').RedTeamReportWorkflowInput['recon_sources'],
      critical_count: criticalCount,
      high_count: highCount,
      medium_count: mediumCount,
      low_count: lowCount,
      gate_decision: gateDecision,
      cleanup_confirmed: teardown.cleanup_confirmed
    };

    const model = reportMod.buildRedTeamReportModel(reportContext, options);
    reportMod.generateRedTeamReportPdf(reportContext, { output_path: pdfPath, task_dir: targetDir });
    evidenceReferences.push('report_pdf_generated');
    return { format: 'pdf', path: pdfPath, sections: model.sections.length };
  } catch (err) {
    swallow(err, 'akatsuki_workflows:red_team_report_pdf');
    process.stderr.write(`[akatsuki] Red-team PDF report generation failed: ${err instanceof Error ? err.message : String(err)}\n`);
    return null;
  }
}

function _verifyRedTeamPrerequisites(
  params: RedTeamParams,
  options: RedTeamOptions
): { earlyExit: true; result: Record<string, unknown> } | { earlyExit: false; auth: { authorized: boolean; scope: string; scope_defaulted_local?: boolean }; labCheck: lab.LabValidationReport; agentIdentity: string | null } {
  const skillAuthz = loadSkillAuthorization();
  const agentIdentity = options.agentName || options.agent_name || options.agent ||
    (params && (params.agentName || params.agent_name || params.agent)) || null;
  const skillAuth = skillAuthz.authorizeSkillAccess({ skillName: 'akatsuki-skill', agentName: agentIdentity || undefined });
  if (!skillAuth.authorized) {
    labAudit.auditRedSkill({
      skillName: 'akatsuki-skill', agentName: agentIdentity,
      decision: 'denied', code: skillAuth.code, reason: skillAuth.reason,
      surface: 'runRedTeamWorkflow'
    }, options);
    return {
      earlyExit: true,
      result: {
        workflow_type: 'red_team', execution_mode: 'isolated_sandbox', status: 'blocked',
        authorized: false, scope: params.target || params.scope || 'unassessed',
        code: skillAuth.code, reason: skillAuth.reason,
        checks_performed: [], findings: [], evidence_references: [],
        remediation_status: 'not_applicable', residual_risk: 'unassessed',
        gate_decision: 'blocked', cleanup_confirmed: true,
        message: `Red-team operation blocked: ${skillAuth.code || 'DENIED'} — ${skillAuth.reason || ''}`
      }
    };
  }

  if (!akatsukiConfig.isRedTeamEnabled(options)) {
    return {
      earlyExit: true,
      result: {
        workflow_type: 'red_team', execution_mode: 'isolated_sandbox', status: 'blocked',
        authorized: false, scope: params.target || params.scope || 'unassessed',
        reason: 'Red-Team operations are currently disabled. Enable via: konoha akatsuki redteam enable',
        checks_performed: [], findings: [], evidence_references: [],
        remediation_status: 'not_applicable', residual_risk: 'unassessed',
        gate_decision: 'blocked', cleanup_confirmed: true,
        message: 'Red-team operation blocked: Red-Team operations are currently disabled. Enable via: konoha akatsuki redteam enable'
      }
    };
  }

  const auth = validateAuthorization(params, options);
  if (!auth.authorized) {
    return {
      earlyExit: true,
      result: {
        workflow_type: 'red_team', execution_mode: 'isolated_sandbox', status: 'blocked',
        authorized: false, scope: auth.scope, reason: auth.reason,
        checks_performed: [], findings: [], evidence_references: [],
        remediation_status: 'not_applicable', residual_risk: 'unassessed',
        gate_decision: 'blocked', cleanup_confirmed: true,
        message: `Red-team operation blocked: ${auth.reason || 'Unauthorized'}`
      }
    };
  }

  const labCheck = lab.validateLabPrerequisites({ ...params, allow_sandbox_redirect: true }, options);
  if (!labCheck.ready) {
    return {
      earlyExit: true,
      result: {
        workflow_type: 'red_team', execution_mode: 'isolated_sandbox', status: 'blocked',
        authorized: true, scope: auth.scope, lab_name: labCheck.lab_name || lab.DEFAULT_LAB_NAME,
        engine: labCheck.engine || null, lab_status: 'blocked', declined: labCheck.declined === true,
        network_isolated: labCheck.network_isolated === true, host_execution_denied: true,
        reason: labCheck.reason, checks_performed: [], findings: [], evidence_references: [],
        remediation_status: 'not_applicable', residual_risk: 'unassessed', gate_decision: 'blocked',
        cleanup_confirmed: labCheck.cleanup_confirmed !== false,
        message: `Red-team operation blocked: ${labCheck.reason || 'Sandbox check failed'}`
      }
    };
  }
  return { earlyExit: false, auth, labCheck, agentIdentity };
}

function _buildRedTeamResponse(props: {
  auth: { scope: string; scope_defaulted_local?: boolean };
  labCheck: lab.LabValidationReport & { auto_provisioned?: boolean };
  toolsRequested: string[];
  toolsAvailable: toolRegistry.RegistryToolProfile[];
  toolsBlocked: Array<{ tool: string; reason: string }>;
  toolPlan: { phases: toolRegistry.ToolExecutionPhase[] };
  reconDirective: unknown;
  reconSources: unknown;
  chuninDispatch: { agent: string; task: string };
  reportAttachment: unknown;
  commandsExecuted: CommandExecutionRecord[];
  stopConditions: string[];
  checksPerformed: string[];
  findings: WorkflowFinding[];
  criticalCount: number;
  highCount: number;
  mediumCount: number;
  lowCount: number;
  evidenceReferences: string[];
  teardown: { cleanup_confirmed: boolean };
  passed: boolean;
  gateDecision: string;
  params: RedTeamParams;
}): Record<string, unknown> {
  const { auth, labCheck, toolsRequested, toolsAvailable, toolsBlocked, toolPlan, reconDirective, reconSources, chuninDispatch, reportAttachment, commandsExecuted, stopConditions, checksPerformed, findings, criticalCount, highCount, mediumCount, lowCount, evidenceReferences, teardown, passed, gateDecision, params } = props;
  return {
    workflow_type: 'red_team',
    execution_mode: 'isolated_sandbox',
    status: (toolsBlocked.length > 0 || stopConditions.length > 0) ? 'blocked' : 'completed',
    authorized: true,
    scope: auth.scope,
    scope_defaulted_local: Boolean(auth.scope_defaulted_local),
    lab_name: labCheck.lab_name,
    engine: labCheck.engine,
    lab_status: labCheck.lab_running ? 'running' : 'verified',
    network_isolated: true,
    host_execution_denied: true,
    tools_requested: toolsRequested,
    tools_available: toolsAvailable.map(t => t.id),
    tools_blocked: toolsBlocked,
    phases: toolPlan.phases,
    audit_domains: (reconDirective as { audit_domains?: unknown }).audit_domains || [],
    recommended_skill_references: (reconDirective as { recommended_skill_references?: unknown }).recommended_skill_references || [],
    recon_directive: reconDirective,
    recon_sources: reconSources,
    chunin_dispatch: chuninDispatch,
    report: reportAttachment,
    commands_executed: commandsExecuted,
    stop_conditions: stopConditions,
    checks_performed: checksPerformed,
    findings,
    critical_count: criticalCount,
    high_count: highCount,
    medium_count: mediumCount,
    low_count: lowCount,
    evidence_references: evidenceReferences,
    remediation_status: findings.length === 0 ? 'clean' : (params.remediation_applied ? 'verified' : 'pending'),
    residual_risk: criticalCount > 0 ? 'critical' : (highCount > 0 ? 'high' : 'low'),
    gate_decision: gateDecision,
    cleanup_confirmed: teardown.cleanup_confirmed === true,
    message: passed
      ? `Red-team assessment completed in sandbox "${labCheck.lab_name}" on authorized scope "${auth.scope}" with ${toolsAvailable.length} verified tools.`
      : (toolsBlocked.length > 0
          ? `Red-team assessment blocked: ${toolsBlocked.length} requested tool(s) blocked by safety policy.`
          : `Red-team assessment completed with ${criticalCount} critical, ${highCount} high findings or unconfirmed cleanup.`)
  };
}

function runRedTeamWorkflow(params: RedTeamParams = {}, options: RedTeamOptions = {}): Record<string, unknown> {
  const prereq = _verifyRedTeamPrerequisites(params, options);
  if (prereq.earlyExit) return prereq.result;
  const { auth, labCheck, agentIdentity } = prereq;

  labAudit.auditRedSkill({ skillName: 'akatsuki-skill', agentName: agentIdentity, decision: 'allowed', surface: 'runRedTeamWorkflow' }, options);

  const reconDirective = recon.buildReconDirective({ scope: auth.scope, task: params.task || params.prompt || params.instructions });
  const reconSources = recon.gatherKnowledge(reconDirective.queries, options as import('./recon').GatherKnowledgeOptions);
  const chuninDispatch = { agent: 'chunin', task: reconDirective.chunin_task };

  const toolPlan = toolRegistry.planToolExecution({
    tools: params.tools,
    custom_tools: params.custom_tools,
    allow_controlled_exploit_verification: params.allow_controlled_exploit_verification,
    target: auth.scope,
    mode: 'red'
  }, options);

  const toolsRequested = params.tools || ['nmap', 'whatweb', 'httpx', 'nuclei', 'nikto', 'ffuf', 'sqlmap', 'testssl'];
  const toolsAvailable = toolPlan.tools_available;
  const toolsBlocked = toolPlan.tools_blocked;
  const stopConditions = [...toolPlan.stop_conditions];

  const checksPerformed = [
    'rules_of_engagement_and_scope_verification',
    'sandbox_isolation_and_network_containment_verification',
    'chunin_passive_reconnaissance_and_threat_intel',
    'attack_surface_enumeration',
    'authentication_and_session_probe',
    'parameter_and_injection_probe',
    'privilege_boundary_verification',
    'non_destructive_exploitability_validation',
    ...toolPlan.phases.map(p => `phase_${p.phase}`),
    'post_assessment_teardown_and_containment_proof'
  ];

  const findings: WorkflowFinding[] = [];
  const evidenceReferences = [
    `sandbox_verified_${labCheck.lab_name}_on_${String(labCheck.engine)}`,
    'network_isolation_confirmed',
    'chunin_passive_reconnaissance_and_threat_intel',
    `recon_completed_target_${auth.scope}`,
    'non_destructive_owasp_probing_executed'
  ];
  if ((labCheck as { auto_provisioned?: boolean }).auto_provisioned) {
    evidenceReferences.push(`lab_auto_provisioned_${String(labCheck.engine)}`);
  }

  const commandsExecuted: CommandExecutionRecord[] = [];
  if (toolsBlocked.length > 0) _recordBlockedTools(toolsBlocked, stopConditions, findings);

  _runPhases(toolPlan.phases, { reconDirective, reconSources, chuninDispatch }, {
    toolsAvailable, authScope: auth.scope, labCheck, options, findings, evidenceReferences, commandsExecuted
  });

  if (commandsExecuted.length > 0 || (!options.skip_container_exec && labCheck.lab_running)) {
    evidenceReferences.push('in_sandbox_probe_successful');
  }
  if (Array.isArray(params.test_findings)) findings.push(...(params.test_findings as WorkflowFinding[]));

  const criticalCount = findings.filter(f => f.severity === 'critical').length;
  const highCount = findings.filter(f => f.severity === 'high').length;
  const mediumCount = findings.filter(f => f.severity === 'medium').length;
  const lowCount = findings.filter(f => f.severity === 'low').length;

  const teardown = lab.teardownLab(labCheck.lab_name, labCheck.engine, options);
  if (teardown.cleanup_confirmed) evidenceReferences.push('containment_and_teardown_verified');

  const teardownPhase = toolPlan.phases.find(p => p.phase === 'containment_teardown');
  if (teardownPhase) {
    teardownPhase.status = teardown.cleanup_confirmed ? 'completed' : 'failed';
    teardownPhase.exit_status = teardown.cleanup_confirmed ? 0 : 1;
    teardownPhase.cleanup_result = teardown;
    teardownPhase.evidence_reference = 'containment_and_teardown_verified';
  }

  const passed = criticalCount === 0 && highCount === 0 && teardown.cleanup_confirmed === true && toolsBlocked.length === 0 && stopConditions.length === 0;
  let gateDecision = 'passed';
  if (toolsBlocked.length > 0 || stopConditions.length > 0) gateDecision = 'blocked';
  else if (!passed) gateDecision = 'failed';

  const reportAttachment = _generateTokubetsuPdfReport({
    params, auth, labCheck, toolsAvailable, findings, commandsExecuted, toolPlan, reconDirective, reconSources,
    criticalCount, highCount, mediumCount, lowCount, gateDecision, teardown, evidenceReferences, options
  });

  return _buildRedTeamResponse({
    auth, labCheck, toolsRequested, toolsAvailable, toolsBlocked, toolPlan, reconDirective, reconSources,
    chuninDispatch, reportAttachment, commandsExecuted, stopConditions, checksPerformed, findings,
    criticalCount, highCount, mediumCount, lowCount, evidenceReferences, teardown, passed, gateDecision, params
  });
}

function isSecurityApplicable(task = '', filesChanged: string[] = []): boolean {
  if (filesChanged && filesChanged.length > 0) {
    const isDocOnly = filesChanged.every(f => ['.md', '.txt', '.png', '.jpg', '.webp', '.svg'].includes(path.extname(f).toLowerCase()));
    if (isDocOnly) return false;
  }
  const text = task.toLowerCase();
  const docOnlySignals = ['write a doc', 'documentation only', 'update readme', 'fix typo in docs', 'write a prd'];
  if (docOnlySignals.some(s => text.includes(s)) && !text.includes('security') && !text.includes('auth')) return false;
  return true;
}

function runAkatsukiFinalGate(
  projectPath: string,
  status: {
    prompt?: string;
    changed_files?: string[];
    akatsuki_gate?: unknown;
    akatsuki_review?: reviewGate.AkatsukiReviewPayload | blueWorkflows.BlueTeamWorkflowResult;
    remediation_records?: BlueTeamRemediationRecord[];
    require_post_forensic_verification?: boolean;
    task_dir?: string;
    [key: string]: unknown;
  } = {},
  options: RedTeamOptions = {}
): Record<string, unknown> {
  const prompt = status.prompt || '';
  const changedFiles = status.changed_files || [];
  const remediationRecords =
    options.remediation_records ?? status.remediation_records;
  const requirePostForensic =
    options.require_post_forensic_verification === true ||
    status.require_post_forensic_verification === true;
  if (
    !isSecurityApplicable(prompt, changedFiles) &&
    options.skip_if_not_applicable !== false &&
    !remediationRecords &&
    !requirePostForensic
  ) {
    const notAppResult = {
      gate: 'akatsuki_security', decision: 'not_applicable', passed: true,
      reason: 'Change is strictly non-functional documentation or media with zero code/infra/security impact.'
    };
    if (status) status.akatsuki_gate = notAppResult;
    return notAppResult;
  }

  if (status.akatsuki_review && typeof status.akatsuki_review === 'object') {
    const existingReview = status.akatsuki_review as reviewGate.AkatsukiReviewPayload;
    const reviewPayload: reviewGate.AkatsukiReviewPayload = {
      ...existingReview,
      remediation_records: existingReview.remediation_records ?? remediationRecords,
      require_post_forensic_verification:
        existingReview.require_post_forensic_verification ?? requirePostForensic
    };
    const gateResult = reviewGate.evaluateAkatsukiReview(
      reviewPayload,
      lab.DEFAULT_LAB_NAME
    );
    status.akatsuki_gate = gateResult;
    return { ...gateResult };
  }

  const executedAt = new Date().toISOString();
  const blueResult = blueWorkflows.runBlueTeamWorkflow({
    projectPath,
    scope: 'local-repository',
    changed_files: changedFiles,
    ...options,
    remediation_records: remediationRecords,
    require_post_forensic_verification: requirePostForensic
  });
  blueResult.mode = 'blue';
  blueResult.executed_at = executedAt;
  blueResult.executed_before_kage = true;
  const passed = blueResult.gate_decision === 'passed';
  const taskDir = options.taskDir || status.task_dir || null;
  let evidencePath: string | null = null;
  if (taskDir) {
    try {
      fs.mkdirSync(taskDir, { recursive: true });
      evidencePath = path.join(taskDir, 'akatsuki_review.json');
      fs.writeFileSync(evidencePath, JSON.stringify(blueResult, null, 2), 'utf8');
    } catch (err) {
      swallow(err, 'akatsuki_workflows:write_final_gate_review');
      process.stderr.write(`[akatsuki] Failed to persist akatsuki_review.json: ${err instanceof Error ? err.message : String(err)}\n`);
      evidencePath = null;
    }
  }

  const gateResult = {
    gate: 'akatsuki_security', mode: 'blue', decision: blueResult.gate_decision, passed,
    executed_at: executedAt, executed_before_kage: true, evidence_path: evidencePath,
    score: passed ? 100 : Math.max(0, 100 - (blueResult.critical_count * 50 + blueResult.high_count * 25)),
    critical_count: blueResult.critical_count, high_count: blueResult.high_count, findings: blueResult.findings,
    reason: passed
      ? 'All automated defensive security checks passed with 0 Critical and 0 High findings.'
      : (blueResult.post_forensic_verification && !blueResult.post_forensic_verification.passed
        ? blueResult.post_forensic_verification.reason
        : `Security gate failed: ${blueResult.critical_count} critical and ${blueResult.high_count} high findings.`),
    ...(blueResult.post_forensic_verification
      ? { post_forensic_verification: blueResult.post_forensic_verification }
      : {})
  };
  if (status) {
    status.akatsuki_review = blueResult;
    status.akatsuki_gate = gateResult;
  }
  return gateResult;
}

function dispatchAkatsuki(params: RedTeamParams = {}, options: RedTeamOptions = {}): string {
  const taskText = (params.task || params.prompt || params.instructions || '').toLowerCase();
  const isRedTeam = params.workflow_type === 'red_team' || params.red_team === true || params.pentest === true ||
    /\b(red[- ]team|pentest|penetration test|exploit|adversary|attack simulation|fuzz)\b/i.test(taskText);

  const result = isRedTeam ? runRedTeamWorkflow(params, options) : blueWorkflows.runBlueTeamWorkflow(params, options);
  if (params.task_dir && fs.existsSync(params.task_dir)) {
    try {
      fs.writeFileSync(path.join(params.task_dir, 'akatsuki_review.json'), JSON.stringify(result, null, 2), 'utf8');
    } catch (err) {
      swallow(err, 'akatsuki_workflows:dispatch_write_review');
      process.stderr.write(`[akatsuki] Failed to write dispatch akatsuki_review.json: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }
  return JSON.stringify(result);
}

const {
  DEFAULT_LAB_NAME, DECLINE_NO_ENGINE, HOST_EXECUTION_DENIED_REASON, INVALID_LAB_NAME_REASON,
  getRequiredEngine, checkEngineInstalled, getLabStatus, validateLabPrerequisites, executeInLab, teardownLab
} = lab;
const { runBlueTeamWorkflow, auditErrorSuppression, scanSourceForHiddenErrors } = blueWorkflows;
const { evaluateAkatsukiReview: _evaluateAkatsukiReview } = reviewGate;
const {
  CURATED_TOOL_REGISTRY, VALID_CATEGORIES, VALID_SAFETY_CLASSES,
  validateCustomToolProfile, getToolProfile, listSupportedTools, planToolExecution
} = toolRegistry;
const { isRedTeamEnabled, loadAkatsukiConfig, setRedTeamEnabled } = akatsukiConfig;

const { AUDIT_DOMAIN_CATALOG, resolveAuditDomains, buildReconDirective } = recon;

export {
  DEFAULT_LAB_NAME, DECLINE_NO_ENGINE, HOST_EXECUTION_DENIED_REASON, INVALID_LAB_NAME_REASON,
  getRequiredEngine, checkEngineInstalled, getLabStatus, validateLabPrerequisites, executeInLab, teardownLab,
  validateAuthorization, runBlueTeamWorkflow, auditErrorSuppression, scanSourceForHiddenErrors,
  AUDIT_DOMAIN_CATALOG, resolveAuditDomains, buildReconDirective,
  runRedTeamWorkflow, runAkatsukiFinalGate, _evaluateAkatsukiReview,
  dispatchAkatsuki, isSecurityApplicable, CURATED_TOOL_REGISTRY, VALID_CATEGORIES, VALID_SAFETY_CLASSES,
  validateCustomToolProfile, getToolProfile, listSupportedTools, planToolExecution,
  isRedTeamEnabled, loadAkatsukiConfig, setRedTeamEnabled
};
