'use strict';

export const WORKFLOW_PHASES = Object.freeze([
  'route',
  'explore',
  'plan',
  'research',
  'execute',
  'document',
  'review',
  'synthesize',
  'done'
]);

export const HITL_GATES = Object.freeze(['plan_approval', 'delivery_signoff']);

export const VALIDATION_EVIDENCE_PATTERN = new RegExp(
  '(exit(?:ed)?(?:\\s+with)?(?:\\s+code)?\\s*[:=]?\\s*0\\b' +
  '|0\\s+errors?(?:\\s+and\\s+0\\s+warnings?)?' +
  '|\\bpassed\\b' +
  '|\\bpassthrough\\b' +
  '|✓' +
  '|\\bOK\\b' +
  '|\\bsucceeded\\b' +
  '|\\bcompleted successfully\\b' +
  '|\\bpentest(?:ing)?\\s+completed\\b' +
  '|\\bscan(?:ning)?\\s+completed\\b' +
  '|\\bsecurity\\s+audit\\s+completed\\b' +
  '|\\bvulnerability\\s+assessment\\s+completed\\b' +
  '|\\b0\\s+critical\\s+vulnerabilities\\b' +
  '|\\b0\\s+unhandled\\s+exploits\\b)',
  'i'
);
