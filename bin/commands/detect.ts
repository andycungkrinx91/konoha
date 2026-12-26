
/**
 * bin/commands/detect.js — Website & Document AI Fingerprint Scanners.
 *
 * Commands:
 * - detect-ai: Detects AI generation artifacts on web sites and components
 * - detect-docs: Audits documents (.docx, .pdf, .xlsx, .pptx, .md) for AI signatures
 */

const { C, log, header, drawLogo } = require("../lib/format");


async function cmdDetectAiHelp() {
  log(`Usage:
  konoha detect-ai <target> [--json]

Scan a website for AI-generation fingerprints (anonymiz.com-style) and score
it 0-100. 0-20 = Human-Built band per PLAN_HUMAN_BUILT.md.

ARGUMENTS
  target    Site directory path or http(s) URL
  --json    Emit machine-readable JSON

EXAMPLES
  konoha detect-ai ./my-portfolio
  konoha detect-ai https://example.com --json
`);
}

async function cmdDetectAi(args: string[] = []): Promise<void> {
  if (args && (args.includes('help') || args.includes('--help') || args.includes('-h'))) {
    cmdDetectAiHelp();
    return;
  }
  const json = args.includes('--json');
  const target = args.find((a: string) => !a.startsWith('--'));
  if (!target) {
    cmdDetectAiHelp();
    process.exitCode = 1;
    return;
  }

  // Auto-route document deliverables (.docx, .pdf, .pptx, .xlsx, .md, .txt) directly to detect-docs
  const path = require('path');
  const ext = path.extname(target).toLowerCase();
  const DOC_EXTS = new Set(['.docx', '.pdf', '.pptx', '.xlsx', '.md', '.txt']);
  if (DOC_EXTS.has(ext)) {
    return cmdDetectDocs(args);
  }

  const { detectWebsiteAi, detectWebsiteAiAsync } = require('../../src/workflow/jonin-builder/ai_detector');
  const result = /^https?:\/\//i.test(target)
    ? await detectWebsiteAiAsync(target)
    : detectWebsiteAi(target);

  if (json) {
    console.log(JSON.stringify(result, null, 2));
    if (result.error) process.exitCode = 1;
    return;
  }

  drawLogo();
  header('🕵  Website AI Detector');

  if (result.error) {
    log(`  ${C.red}✗${C.reset} ${result.error}`);
    process.exitCode = 1;
    return;
  }

  const barLen = 30;
  const filled = Math.round((result.score / 100) * barLen);
  const bar = '█'.repeat(filled) + '░'.repeat(barLen - filled);
  const scoreColor = result.score <= 20 ? C.green : result.score <= 40 ? C.yellow : C.red;
  log(`\n  Target:   ${result.target} (${result.mode})`);
  log(`  Score:    ${scoreColor}${result.score}/100${C.reset}  [${scoreColor}${bar}${C.reset}]`);
  log(`  Label:    ${C.bold}${result.label}${C.reset}`);
  log(`  Verdict:  ${result.score <= 20 ? C.green + '✓' : C.red + '✗'}${C.reset} ${result.verdict}`);
  log(`  Scanned:  ${result.stats.files_scanned} files, ${(result.stats.bytes_scanned / 1024).toFixed(1)} KB in ${result.stats.elapsed_ms} ms\n`);

  if (result.findings.length === 0) {
    log(`  ${C.green}✓${C.reset} No AI fingerprints detected.`);
  } else {
    log(`  ${C.bold}Findings (${result.findings.length})${C.reset}`);
    for (const f of result.findings) {
      const sev = f.severity === 'high' ? C.red : f.severity === 'medium' ? C.yellow : C.dim;
      log(`\n   ${sev}[${f.rule}]${C.reset} ${f.title} ${C.dim}(+${f.weight})${C.reset}`);
      log(`     ${C.dim}${f.evidence}${C.reset}`);
    }
  }
  log('');
  if (result.score > 20) process.exitCode = 1;
}

async function cmdDetectDocsHelp() {
  log(`Usage:
  konoha detect-docs <file_path> [--json]

Scan a document (.docx, .pdf, .pptx, .xlsx, .md, .txt) with local structure
checks (watermarks, generator library metadata, dark theme fills, lowercase
formulas) and writing-pattern heuristics (formulaic phrases, lexical
repetition, sentence-length variance). Scores 0-100 (0 flags = NO_PATTERN_FLAGS).
Local heuristic scan only; does not call ZeroGPT or determine authorship.

ARGUMENTS
  file_path   Path to document file to scan (.docx, .pdf, .pptx, .xlsx, .md, .txt)
  --json      Emit machine-readable JSON

EXAMPLES
  konoha detect-docs docs/KONOHA-OVERVIEW.docx
  konoha detect-docs docs/KONOHA-OVERVIEW.pdf --json
`);
}

async function cmdDetectDocs(args: string[] = []): Promise<void> {
  if (args && (args.includes('help') || args.includes('--help') || args.includes('-h'))) {
    cmdDetectDocsHelp();
    return;
  }
  const json = args.includes('--json');
  const target = args.find((a: string) => !a.startsWith('--'));
  if (!target) {
    cmdDetectDocsHelp();
    process.exitCode = 1;
    return;
  }

  const { detectDocsAi } = require('../../src/workflow/kage-reviewer/docs_ai_detector');
  const result = detectDocsAi(target);

  if (json) {
    console.log(JSON.stringify(result, null, 2));
    if (result.error) process.exitCode = 1;
    return;
  }

  drawLogo();
  header('📄  Document Heuristic Scanner');

  if (result.error) {
    log(`  ${C.red}✗${C.reset} ${result.error}`);
    process.exitCode = 1;
    return;
  }

  const barLen = 30;
  const filled = Math.round((result.score / 100) * barLen);
  const bar = '█'.repeat(filled) + '░'.repeat(barLen - filled);
  const scoreColor = result.score <= 20 ? C.green : result.score <= 40 ? C.yellow : C.red;
  const structFindings = Array.isArray(result.structure_findings) ? result.structure_findings : [];
  const patternFindings = Array.isArray(result.writing_pattern_findings) ? result.writing_pattern_findings : [];
  log(`\n  Target:       ${result.target} (${result.format.toUpperCase()})`);
  log(`  Penalty:      ${scoreColor}${result.score}/100${C.reset}  [${scoreColor}${bar}${C.reset}]`);
  log(`  Cleanliness:  ${C.bold}${result.cleanliness_score}%${C.reset}`);
  log(`  Structure:    ${result.structure_score}/100 (${structFindings.length} finding(s); formatting/metadata only)`);
  log(`  Patterns:     ${result.writing_pattern_score}/100 (${patternFindings.length} finding(s); heuristic ratio ${result.flagged_paragraph_ratio}%)`);
  log(`  Label:        ${C.bold}${result.label}${C.reset}`);
  log(`  Verdict:      ${result.score <= 20 ? C.green + '✓' : C.red + '✗'}${C.reset} ${result.verdict}`);
  log(`  Watermarks:   ${result.watermark_detected ? C.red + 'Detected ✗' : C.green + 'None ✓'}${C.reset}`);
  log(`  Stats:        ${result.stats.words} words, ${result.stats.sentences} sentences, burstiness ${result.stats.burstiness} in ${result.stats.elapsed_ms} ms`);
  if (result.disclaimer) log(`  Note:         ${C.dim}${result.disclaimer}${C.reset}`);
  log('');

  if (result.findings.length === 0) {
    log(`  ${C.green}✓${C.reset} No configured structure or writing-pattern heuristic flags triggered.`);
  } else {
    const printGroup = (heading: string, items: Array<{ rule: string; severity: string; title: string; weight: number; evidence: string }>) => {
      if (items.length === 0) return;
      log(`  ${C.bold}${heading} (${items.length})${C.reset}`);
      for (const f of items) {
        const sev = f.severity === 'high' ? C.red : f.severity === 'medium' ? C.yellow : C.dim;
        log(`\n   ${sev}[${f.rule}]${C.reset} ${f.title} ${C.dim}(+${f.weight})${C.reset}`);
        log(`     ${C.dim}${f.evidence}${C.reset}`);
      }
      log('');
    };
    printGroup('Structure / Formatting Findings (not authorship evidence)', structFindings);
    printGroup('Writing-Pattern Heuristic Findings', patternFindings);
  }
  log('');
  if (result.score > 20) process.exitCode = 1;
}



export { cmdDetectAi, cmdDetectAiHelp, cmdDetectDocs, cmdDetectDocsHelp };
