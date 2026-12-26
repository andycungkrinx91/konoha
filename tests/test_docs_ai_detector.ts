#!/usr/bin/env node
'use strict';

/**
 * tests/test_docs_ai_detector.ts — Verifies local document structure and
 * writing-pattern heuristic scanner (docs_ai_detector) and MCP integration.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const { detectDocsAi } = require('../dist/src/workflow/kage-reviewer/docs_ai_detector');
const { runDocsAiDetectorSync } = require('../dist/src/mcp/docs_ai_detector');
const { executeToolSync } = require('../dist/src/mcp/tool_dispatch');

let passed = 0;
let failed = 0;

function check(name: string, cond: unknown, detail?: string) {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

console.log('\n📄 Testing Local Document Heuristic Scanner (docs_ai_detector)...');

// Production DOCX deliverable audit
const docxPath = path.resolve(__dirname, '..', 'docs', 'KONOHA-OVERVIEW.docx');
if (fs.existsSync(docxPath)) {
  const resDocx = detectDocsAi(docxPath);
  check('DOCX deliverable achieves score 0', resDocx.score === 0, `score=${resDocx.score}`);
  check('DOCX deliverable has cleanliness_score 100', resDocx.cleanliness_score === 100, `cleanliness=${resDocx.cleanliness_score}`);
  check('DOCX deliverable has label NO_PATTERN_FLAGS', resDocx.label === 'NO_PATTERN_FLAGS', resDocx.label);
  check('DOCX deliverable has zero watermarks', resDocx.watermark_detected === false);
  check('DOCX deliverable has 0 findings', resDocx.findings.length === 0, JSON.stringify(resDocx.findings));
}

// Production PDF deliverable audit
const pdfPath = path.resolve(__dirname, '..', 'docs', 'KONOHA-OVERVIEW.pdf');
if (fs.existsSync(pdfPath)) {
  const resPdf = detectDocsAi(pdfPath);
  check('PDF deliverable achieves score 0', resPdf.score === 0, `score=${resPdf.score}`);
  check('PDF deliverable has label NO_PATTERN_FLAGS', resPdf.label === 'NO_PATTERN_FLAGS', resPdf.label);
  check('PDF deliverable has zero watermarks', resPdf.watermark_detected === false);
  check('PDF deliverable has 0 findings', resPdf.findings.length === 0, JSON.stringify(resPdf.findings));
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'konoha-docs-test-'));

// Representative 5-category fixture corpus (honest FP/FN measurement; heuristics do not prove authorship).
interface CorpusFixture {
  id: string;
  category: 'technical' | 'repetitive_human' | 'bilingual' | 'edited_ai_assisted' | 'generated';
  expectedFlagged: boolean;
  filename: string;
  text: string;
}

const CORPUS: CorpusFixture[] = [
  {
    id: 'technical_prose',
    category: 'technical',
    expectedFlagged: false,
    filename: 'technical.md',
    text: [
      '# Replication Lag Investigation',
      '',
      'On Tuesday at 04:12 UTC, replica db-eu-2 fell 18 seconds behind primary. Disk I/O spiked first.',
      'WAL replay stalled because checkpoint buffers overflowed while the nightly pg_dump job streamed 42 GB over the same NVMe queue.',
      'We moved backups to replica db-eu-3 and capped dump bandwidth at 80 MB/s. Lag cleared in under two minutes.'
    ].join('\n')
  },
  {
    id: 'repetitive_human',
    category: 'repetitive_human',
    expectedFlagged: false,
    filename: 'repetitive_human.md',
    text: [
      'Check the valve pressure before each shift starts and log every gauge value inside the binder. Check the pump seals for minor leaks near the flange and wipe oil drips off the tray. Check the relief vent outside the boiler room and confirm the handle moves without sticking. Check the backup tank level on the upper catwalk and note the reading on the board.'
    ].join('\n')
  },
  {
    id: 'bilingual_en_id',
    category: 'bilingual',
    expectedFlagged: false,
    filename: 'bilingual_en_id.md',
    text: [
      '# Deployment Checklist (EN/ID)',
      '',
      'Run the migration script during maintenance hours only. Jalankan backup database sebelum migrasi dimulai agar rollback tetap aman.',
      'Verify HTTP 200 on `/healthz` from two nodes. Jika worker antrean berhenti, cek log systemd dan pastikan Redis merespons PING dalam 50ms.'
    ].join('\n')
  },
  {
    id: 'edited_ai_assisted',
    category: 'edited_ai_assisted',
    expectedFlagged: false,
    filename: 'edited_ai_assisted.md',
    text: [
      'Our retry wrapper backs off exponentially after HTTP 429 responses. First wait 250ms, then double up to four seconds with random jitter.',
      'If three attempts fail, the caller receives the upstream status code and request ID so support teams can trace the timeout directly in logs.'
    ].join('\n')
  },
  {
    id: 'generated_formulaic',
    category: 'generated',
    expectedFlagged: true,
    filename: 'generated_formulaic.txt',
    text: [
      'In conclusion, we must delve into the dynamic landscape of modern engineering to leverage seamless holistic solutions and foster innovation across the realm. Furthermore, it is important to note that this comprehensive suite plays a pivotal role as a testament to excellence and remains paramount.',
      '',
      'Moreover, it is worth noting that this ever-evolving paradigm serves as a reminder of the intricate balance between agility and stability. Additionally, it is crucial to remember that unlocking synergies delivers unprecedented outcomes in this fast-paced world.'
    ].join('\n')
  }
];

let falsePositives = 0;
let falseNegatives = 0;
let truePositives = 0;
let trueNegatives = 0;

for (const sample of CORPUS) {
  const fp = path.join(tmpDir, sample.filename);
  fs.writeFileSync(fp, sample.text, 'utf8');
  const res = detectDocsAi(fp);
  const isFlagged = res.label !== 'NO_PATTERN_FLAGS';
  if (sample.expectedFlagged && isFlagged) truePositives++;
  else if (sample.expectedFlagged && !isFlagged) falseNegatives++;
  else if (!sample.expectedFlagged && isFlagged) falsePositives++;
  else trueNegatives++;

  console.log(
    `  [corpus:${sample.id}] label=${res.label} score=${res.score} struct=${res.structure_score} pattern=${res.writing_pattern_score} ratio=${res.flagged_paragraph_ratio}%`
  );
  check(
    `[${sample.id}] emits neutral label and no legacy fields`,
    ['NO_PATTERN_FLAGS', 'PATTERN_FLAGS_FOUND', 'REVIEW_REQUIRED'].includes(res.label)
      && res.zerogpt_risk_score === undefined
      && res.human_score === undefined
      && typeof res.flagged_paragraph_ratio === 'number'
      && typeof res.cleanliness_score === 'number'
      && typeof res.disclaimer === 'string'
      && /does not call zerogpt/i.test(res.disclaimer)
      && !/100% human|human-authentic|zero ai fingerprints/i.test(res.verdict)
  );
  check(
    `[${sample.id}] separates structure_findings and writing_pattern_findings`,
    Array.isArray(res.structure_findings)
      && Array.isArray(res.writing_pattern_findings)
      && res.structure_findings.length + res.writing_pattern_findings.length === res.findings.length
      && res.findings.every((f: { rule: string }) => f.rule !== 'ZEROGPT-01')
  );
}

console.log(`  [corpus-summary] TP=${truePositives} TN=${trueNegatives} FP=${falsePositives} FN=${falseNegatives} (n=${CORPUS.length})`);
check('Generated formulaic sample triggers writing-pattern flags (no FN)', falseNegatives === 0, `FN=${falseNegatives}`);
check('Technical, bilingual, and edited prose avoid false flags', trueNegatives >= 3, `TN=${trueNegatives}, FP=${falsePositives}`);

// Ensure structure/formatting findings stay distinct from writing-pattern findings.
const structDoc = path.join(tmpDir, 'watermark_only.pdf');
fs.writeFileSync(
  structDoc,
  '%PDF-1.4\n1 0 obj\n<< /Type /Annot /Subtype /Watermark >>\nendobj\n%%EOF\n',
  'utf8'
);
const resStruct = detectDocsAi(structDoc);
check(
  'Watermark sample flags structure_findings separately from writing_pattern_findings',
  resStruct.watermark_detected === true
    && resStruct.structure_score >= 35
    && resStruct.writing_pattern_score === 0
    && resStruct.structure_findings.some((f: { rule: string; category: string }) => f.rule === 'WM-01' && f.category === 'structure')
    && resStruct.writing_pattern_findings.length === 0
    && resStruct.label === 'REVIEW_REQUIRED',
  JSON.stringify({ s: resStruct.structure_score, p: resStruct.writing_pattern_score, l: resStruct.label, err: resStruct.error })
);

// Formulaic generated prose also flags CLICHE-01 and CADENCE-01 (not ZEROGPT-01).
const resGenerated = detectDocsAi(path.join(tmpDir, 'generated_formulaic.txt'));
check(
  'Generated sample triggers CLICHE-01 under writing_pattern category',
  resGenerated.score > 0
    && resGenerated.structure_score === 0
    && resGenerated.writing_pattern_findings.some((f: { rule: string; category: string }) => f.rule === 'CLICHE-01' && f.category === 'writing_pattern')
);

// Clean human text document check
const humanTextFile = path.join(tmpDir, 'human_sample.md');
fs.writeFileSync(
  humanTextFile,
  '# System Architecture\n\nPostgreSQL handles persistence. Redis handles session cache. The gateway routes requests on port 8080.\n\nLatency dropped to 12ms p99.',
  'utf8'
);
const resHuman = detectDocsAi(humanTextFile);
check('Clean prose text scores 0', resHuman.score === 0);
check('Clean prose text label is NO_PATTERN_FLAGS', resHuman.label === 'NO_PATTERN_FLAGS');

// MCP Tool Wrapper Tests
const targetDoc = fs.existsSync(docxPath) ? docxPath : humanTextFile;
const mcpResStr = runDocsAiDetectorSync(targetDoc);
const mcpRes = JSON.parse(mcpResStr);
check('runDocsAiDetectorSync returns valid JSON with score 0', mcpRes.score === 0 && mcpRes.label === 'NO_PATTERN_FLAGS');

// Tool Dispatch Router Integration
const dispatchResStr = executeToolSync('docs_ai_detector', { file_path: targetDoc });
const dispatchRes = JSON.parse(dispatchResStr);
check('executeToolSync(docs_ai_detector) returns score 0', dispatchRes.score === 0 && dispatchRes.label === 'NO_PATTERN_FLAGS');

// Error Handling for missing/invalid file
const errRes = detectDocsAi('/path/to/nonexistent/file.docx');
check('Handles nonexistent file gracefully', errRes.error && errRes.error.includes('File not found'));

const unsuppRes = detectDocsAi(__filename);
check('Handles unsupported extension gracefully', unsuppRes.error && unsuppRes.error.includes('Unsupported document format'));

try {
  fs.rmSync(tmpDir, { recursive: true, force: true });
} catch { /* best-effort cleanup */ }

console.log(`\nDocument Heuristic Scanner: ${passed} passed, ${failed} failed.\n`);
if (failed > 0) process.exit(1);
