import type {
  GateCompletedWork,
  GateEnvelope,
  GatePlanSection,
  GatePlanSource,
  GateValidationEvidence,
  GateVerdictRequest,
  TaskRecord
} from '#lib/shared/api/contracts.ts';

export type GateKind = 'gate_1' | 'gate_2';
export type VerdictMode = 'approve' | 'revise' | 'reject';

export interface NavigableSection {
  id: string;
  title: string;
  count?: number;
  tone?: 'default' | 'warning' | 'danger' | 'success';
}

export type InlineToken =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strong'; text: string };

export type MarkdownBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; ordered: boolean; items: Array<{ marker: string; text: string; level: number }> }
  | { kind: 'code'; lang: string; code: string }
  | { kind: 'quote'; text: string };

export interface Gate1ViewModel {
  plan: string;
  planPath: string | null;
  planSource: GatePlanSource;
  taskDir: string | null;
  sections: Array<GatePlanSection & { id: string }>;
  tasks: Array<{ id: string; agent: string; task: string; status: string }>;
  isPlanMissing: boolean;
  sourceNotice: string | null;
}

export interface Gate2ViewModel {
  confidence: number | null;
  reportPath: string | null;
  reportText: string;
  implemented: string;
  modifiedFiles: string[];
  completedWork: GateCompletedWork[];
  validationEvidence: GateValidationEvidence[];
  risks: string[];
  hasRecordedRisks: boolean;
  sections: NavigableSection[];
}

export function resolveGateKind(task: TaskRecord | null, gate: GateEnvelope | null): GateKind {
  const promptGate = gate?.interactive_prompt?.gate || gate?.gate;
  if (promptGate === 'gate_2' || gate?.status === 'pending_human_signoff' || gate?.phase === 'delivery_signoff') {
    return 'gate_2';
  }
  if (promptGate === 'gate_1' || gate?.status === 'pending_plan_approval' || gate?.phase === 'plan_approval') {
    return 'gate_1';
  }
  return task?.status === 'pending_human_signoff' ? 'gate_2' : 'gate_1';
}

export function slugifySectionId(title: string, index: number, prefix = 'gate-sec'): string {
  const slug = String(title || 'section')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'section';
  return `${prefix}-${index}-${slug}`;
}

export function parsePlanSections(planText?: string | null): GatePlanSection[] {
  const lines = String(planText || '').split(/\r?\n/);
  const sections: GatePlanSection[] = [];
  let title = '';
  let body: string[] = [];

  const flush = () => {
    const content = body.join('\n').trim();
    if (title || content) {
      sections.push({ title: title || 'Preamble', content });
    }
    body = [];
  };

  for (const line of lines) {
    const heading = /^#{1,6}\s+(.*\S)\s*$/.exec(line);
    if (heading) {
      flush();
      title = heading[1];
      continue;
    }
    body.push(line);
  }
  flush();
  return sections;
}

export function tokenizeInlineMarkdown(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const input = String(text || '');
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*)/g;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(input)) !== null) {
    if (match.index > cursor) {
      tokens.push({ kind: 'text', text: input.slice(cursor, match.index) });
    }
    const raw = match[0];
    if (raw.startsWith('`') && raw.endsWith('`')) {
      tokens.push({ kind: 'code', text: raw.slice(1, -1) });
    } else if (raw.startsWith('**') && raw.endsWith('**')) {
      tokens.push({ kind: 'strong', text: raw.slice(2, -2) });
    } else {
      tokens.push({ kind: 'text', text: raw });
    }
    cursor = match.index + raw.length;
  }

  if (cursor < input.length) {
    tokens.push({ kind: 'text', text: input.slice(cursor) });
  }
  return tokens.length > 0 ? tokens : [{ kind: 'text', text: '' }];
}

export function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = String(markdown || '').split(/\r?\n/);
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fenceStart = /^```([a-zA-Z0-9_-]*)\s*$/.exec(line.trim());
    if (fenceStart) {
      const lang = fenceStart[1] || '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ kind: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    const headingMatch = /^(#{1,6})\s+(.*\S)\s*$/.exec(line);
    if (headingMatch) {
      blocks.push({ kind: 'heading', level: headingMatch[1].length, text: headingMatch[2] });
      i += 1;
      continue;
    }

    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push({ kind: 'quote', text: quoteLines.join(' ').trim() });
      continue;
    }

    const listMatch = /^(\s*)(\d+\.|[-*+])\s+(.*)$/.exec(line);
    if (listMatch) {
      const ordered = /\d+\./.test(listMatch[2]);
      const items: Array<{ marker: string; text: string; level: number }> = [];
      while (i < lines.length) {
        const m = /^(\s*)(\d+\.|[-*+])\s+(.*)$/.exec(lines[i]);
        if (!m) break;
        const level = Math.min(3, Math.floor(m[1].length / 2));
        items.push({ marker: m[2], text: m[3], level });
        i += 1;
      }
      blocks.push({ kind: 'list', ordered, items });
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^#{1,6}\s+/.test(lines[i]) &&
      !lines[i].trim().startsWith('```') &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*(\d+\.|[-*+])\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ kind: 'paragraph', text: paraLines.join(' ') });
    }
  }

  return blocks;
}

export function normalizeGate1ViewModel(task: TaskRecord | null, gate: GateEnvelope | null): Gate1ViewModel {
  const ip = gate?.interactive_prompt;
  const plan = String(gate?.plan ?? ip?.plan ?? '').trim();
  const planPath = gate?.plan_path ?? ip?.plan_path ?? null;
  const planSource: GatePlanSource = (gate?.plan_source ?? ip?.plan_source ?? (plan ? 'status' : 'not_recorded')) as GatePlanSource;
  const rawSections = Array.isArray(gate?.plan_sections) && gate.plan_sections.length > 0
    ? gate.plan_sections
    : (Array.isArray(ip?.plan_sections) && ip.plan_sections.length > 0 ? ip.plan_sections : parsePlanSections(plan));

  const sections = (rawSections.length > 0 ? rawSections : [{ title: 'Plan Details', content: plan || 'No plan text recorded.' }])
    .map((sec, idx) => ({
      id: slugifySectionId(sec.title || 'section', idx, 'g1'),
      title: sec.title || `Section ${idx + 1}`,
      content: String(sec.content || '').trim()
    }));

  const rawTasks = Array.isArray(gate?.tasks) ? gate.tasks : [];
  const tasks = rawTasks
    .filter((t) => Boolean(t && (t.task || t.id)))
    .map((t, idx) => ({
      id: String(t.id || `task-${idx + 1}`),
      agent: String(t.agent || 'agent'),
      task: String(t.task || ''),
      status: String(t.status || 'pending')
    }));

  const isPlanMissing = !gate || planSource === 'not_recorded' || plan.length === 0;
  let sourceNotice: string | null = null;
  if (!gate) {
    sourceNotice = 'No live workflow gate directory (`status.json`) is attached to this task row. Showing recorded task metadata; fallback approval updates SQLite status only.';
  } else if (planSource === 'not_recorded') {
    sourceNotice = 'Plan text was not recorded for this task (`plan_source: not_recorded`). Regenerate or revise the plan before approving.';
  } else if (planSource === 'recorded_tasks') {
    sourceNotice = 'Full `PLAN.md` text was not persisted; showing plan lines reconstructed from recorded workflow subtasks (`plan_source: recorded_tasks`).';
  } else if (planPath === null) {
    sourceNotice = 'Plan content loaded from workflow state, but writing `plan.md` to disk was skipped (`plan_path: null`).';
  }

  return {
    plan,
    planPath,
    planSource,
    taskDir: gate?.task_dir || task?.project_path || null,
    sections,
    tasks,
    isPlanMissing,
    sourceNotice
  };
}

export function normalizeGate2ViewModel(task: TaskRecord | null, gate: GateEnvelope | null): Gate2ViewModel {
  const ip = gate?.interactive_prompt;
  const rawConfidence = gate?.confidence ?? (typeof task?.evidence?.confidence === 'number' ? task.evidence.confidence : null);
  const confidence = typeof rawConfidence === 'number' && Number.isFinite(rawConfidence) ? rawConfidence : null;
  const reportPath = gate?.report_path ?? ip?.report_path ?? (typeof gate?.report === 'string' && gate.report.startsWith('/') ? gate.report : null);
  const reportText = typeof gate?.report === 'string' ? gate.report : '';
  const implemented = String(gate?.implemented ?? ip?.implemented ?? '').trim();

  const modifiedFiles = Array.isArray(gate?.modified_files)
    ? gate.modified_files
    : (Array.isArray(ip?.modified_files) ? ip.modified_files : []);

  const completedWork = Array.isArray(gate?.completed_work)
    ? gate.completed_work
    : (Array.isArray(ip?.completed_work) ? ip.completed_work : []);

  const validationEvidence = Array.isArray(gate?.validation_evidence)
    ? gate.validation_evidence
    : (Array.isArray(ip?.validation_evidence) ? ip.validation_evidence : []);

  const risks = Array.isArray(gate?.risks)
    ? gate.risks
    : (Array.isArray(ip?.risks) ? ip.risks : []);

  const hasRecordedRisks = risks.some((r) => r && r !== 'No risks recorded in workflow state.');
  const unvalidatedCount = validationEvidence.filter((e) => !Array.isArray(e.checks) || e.checks.length === 0).length;

  const sections: NavigableSection[] = [
    {
      id: 'g2-0-summary',
      title: 'Summary & Confidence',
      tone: confidence !== null && confidence < 98 ? 'warning' : 'success'
    },
    {
      id: 'g2-1-completed-work',
      title: 'Completed Work',
      count: completedWork.length
    },
    {
      id: 'g2-2-changed-files',
      title: 'Changed Files',
      count: modifiedFiles.length
    },
    {
      id: 'g2-3-verification-evidence',
      title: 'Verification Evidence',
      count: validationEvidence.length,
      tone: unvalidatedCount > 0 ? 'warning' : 'default'
    },
    {
      id: 'g2-4-risks',
      title: 'Risks & Findings',
      count: hasRecordedRisks ? risks.length : 0,
      tone: hasRecordedRisks ? 'danger' : 'default'
    }
  ];

  if (reportPath || reportText) {
    sections.push({ id: 'g2-5-report', title: 'Report' });
  }

  return {
    confidence,
    reportPath,
    reportText,
    implemented,
    modifiedFiles,
    completedWork,
    validationEvidence,
    risks,
    hasRecordedRisks,
    sections
  };
}

const LIVE_VERDICT_SPECS: Record<
  GateKind,
  Record<Exclude<VerdictMode, 'approve'>, { action: GateVerdictRequest['action']; choice: string; defaultRefinement?: string }>
> = {
  gate_1: {
    revise: { action: 'refine', choice: 'Input Refine PLAN' },
    reject: { action: 'reject', choice: '2. Reject and Regenerate PLAN' }
  },
  gate_2: {
    revise: { action: 'remediation', choice: 'Input your own choice' },
    reject: {
      action: 'remediation',
      choice: '2. Remediation',
      defaultRefinement: 'Delivery rejected at Gate 2 sign-off; remediation required.'
    }
  }
};

export function buildGateVerdictPayload(
  gateKind: GateKind,
  mode: VerdictMode,
  refinementRaw: string,
  hasLiveGate: boolean
): { ok: true; body: GateVerdictRequest } | { ok: false; error: string } {
  const refinement = String(refinementRaw || '').trim();

  if (mode === 'revise' && !refinement) {
    return {
      ok: false,
      error: gateKind === 'gate_1'
        ? 'Enter revision guidance before submitting a Gate 1 plan refinement.'
        : 'Enter remediation instructions before requesting Gate 2 changes.'
    };
  }

  if (!hasLiveGate) {
    if (mode === 'approve') {
      return { ok: true, body: refinement ? { note: refinement } : {} };
    }
    const targetStatus = gateKind === 'gate_2' ? 'remediating' : 'pending_plan_approval';
    const fallbackNote = refinement || (gateKind === 'gate_2'
      ? 'Delivery rejected during Gate 2 sign-off; remediation requested.'
      : 'Plan rejected; regeneration requested.');
    return { ok: true, body: { status: targetStatus, note: fallbackNote } };
  }

  if (mode === 'approve') {
    return {
      ok: true,
      body: { action: 'approve', choice: '1. Compact and approve' }
    };
  }

  const spec = LIVE_VERDICT_SPECS[gateKind][mode];
  const resolvedRefinement = refinement || spec.defaultRefinement || '';
  return {
    ok: true,
    body: {
      action: spec.action,
      choice: spec.choice,
      ...(resolvedRefinement ? { refinement: resolvedRefinement } : {})
    }
  };
}
