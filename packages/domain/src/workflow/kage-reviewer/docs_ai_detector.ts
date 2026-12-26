/**
 * Local Document Structure & Writing-Pattern Heuristic Scanner.
 *
 * Scans generated and source documents (.docx, .pdf, .pptx, .xlsx, .md, .txt)
 * for structural checks (watermarks, generator metadata tags, dark fills,
 * lowercase formulas) and writing-pattern heuristics (formulaic phrases,
 * lexical repetition, collocations, sentence-length variance).
 * Local rule-based scan only: never calls external detectors or proves authorship.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  AI_BUZZWORDS,
  AI_COLLOCATIONS,
  GENERATOR_SIGNATURES,
  WATERMARK_PATTERNS
} from './docs_ai_constants';
import {
  extractDocx,
  extractPdf,
  extractPptx,
  extractXlsx
} from './docs_ai_extractors';
import {
  calculateBurstiness,
  analyzeParagraphBurstiness,
  type BurstinessSummary,
  type ParagraphBurstinessReport
} from './docs_ai_heuristics';

export type DocsAiFindingCategory = 'structure' | 'writing_pattern';

export interface DocsAiFinding {
  rule: string;
  category: DocsAiFindingCategory;
  severity: 'high' | 'medium' | 'low';
  weight: number;
  title: string;
  evidence: string;
}

export interface LoadedDocumentData {
  text: string;
  paragraphs?: string[];
  metadata: string;
  hasWatermark: boolean;
  darkFills: string[];
  lowercaseFormulas?: string[];
  error: string | null;
}

export interface DocsAiStats {
  words: number;
  sentences: number;
  paragraphs: number;
  burstiness: number;
  flagged_paragraph_ratio: number;
  flagged_paragraphs: number;
  structure_findings: number;
  writing_pattern_findings: number;
  elapsed_ms: number;
}

export interface DocsAiReport {
  target: string;
  file_path: string;
  format: string;
  score: number;
  structure_score: number;
  writing_pattern_score: number;
  cleanliness_score: number;
  label: 'NO_PATTERN_FLAGS' | 'PATTERN_FLAGS_FOUND' | 'REVIEW_REQUIRED';
  verdict: string;
  flagged_paragraph_ratio: number;
  watermark_detected: boolean;
  dark_theme_detected: boolean;
  stats: DocsAiStats;
  findings: DocsAiFinding[];
  structure_findings: DocsAiFinding[];
  writing_pattern_findings: DocsAiFinding[];
  disclaimer: string;
}

export type DocsAiResult = DocsAiReport | { error: string };

function loadDocumentData(resolved: string, ext: string): LoadedDocumentData | { error: string } {
  if (ext === '.docx') return extractDocx(resolved);
  if (ext === '.pdf') return extractPdf(resolved);
  if (ext === '.pptx') return extractPptx(resolved);
  if (ext === '.xlsx') return extractXlsx(resolved);
  if (['.txt', '.md'].includes(ext)) {
    const text = fs.readFileSync(resolved, 'utf8');
    const paragraphs = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    return { text, paragraphs, metadata: '', hasWatermark: false, darkFills: [], error: null };
  }
  return { error: `Unsupported document format '${ext}'. Supported: .docx, .pdf, .pptx, .xlsx, .md, .txt` };
}

function pushFinding(
  findings: DocsAiFinding[],
  category: DocsAiFindingCategory,
  rule: string,
  severity: DocsAiFinding['severity'],
  weight: number,
  title: string,
  evidence: string
): number {
  findings.push({ rule, category, severity, weight, title, evidence });
  return weight;
}

function checkStructuralRules(docData: LoadedDocumentData, findings: DocsAiFinding[]): number {
  const genMatch = GENERATOR_SIGNATURES.find((gen) => gen.pattern.test(docData.metadata));
  const rules: Array<[boolean, string, DocsAiFinding['severity'], number, string, string]> = [
    [
      docData.hasWatermark,
      'WM-01',
      'high',
      35,
      'Watermark or Evaluation Stamp Detected',
      'Document contains embedded watermark elements or stamp text (formatting signal, not authorship evidence).'
    ],
    [
      Boolean(genMatch),
      'META-01',
      'high',
      25,
      `Document Library Tag in Metadata (${genMatch?.name || ''})`,
      `Document metadata contains generator tag '${genMatch?.name || ''}' (packaging metadata, not authorship evidence).`
    ],
    [
      Boolean(docData.darkFills && docData.darkFills.length > 0),
      'THEME-01',
      'medium',
      20,
      'Dark Theme Style Violation in Document',
      `Found dark fill styling (${(docData.darkFills || []).slice(0, 3).join(', ')}). Konoha document templates require light mode (formatting check, not authorship evidence).`
    ],
    [
      Boolean(docData.lowercaseFormulas && docData.lowercaseFormulas.length > 0),
      'FMT-01',
      'medium',
      15,
      'Lowercase Formula Names in Spreadsheet',
      `Found lowercase formulas: ${(docData.lowercaseFormulas || []).slice(0, 3).join(', ')}. Use uppercase (e.g. SUM, AVERAGE) (formatting check, not authorship evidence).`
    ]
  ];
  let score = 0;
  for (const [matched, rule, severity, weight, title, evidence] of rules) {
    if (matched) score += pushFinding(findings, 'structure', rule, severity, weight, title, evidence);
  }
  return score;
}

function evaluateCliches(lowerText: string, findings: DocsAiFinding[]): number {
  const detected: string[] = [];
  for (const word of AI_BUZZWORDS) {
    const regex = new RegExp(`\\b${word}\\b`, 'gi');
    const matches = lowerText.match(regex);
    if (matches && matches.length > 0) {
      detected.push(`${word} (${matches.length}x)`);
    }
  }

  if (detected.length >= 5) {
    const high = detected.length >= 8;
    const weight = high ? 15 : 6;
    findings.push({
      rule: 'CLICHE-01',
      category: 'writing_pattern',
      severity: high ? 'high' : 'medium',
      weight,
      title: high ? 'High Formulaic Phrase Density' : 'Moderate Formulaic Phrase Frequency',
      evidence: high
        ? `Matched repeated formulaic phrases: ${detected.slice(0, 5).join(', ')}.`
        : `Matched formulaic phrases: ${detected.join(', ')}.`
    });
    return weight;
  }
  return 0;
}

function evaluateLexicalAndCollocations(lowerText: string, findings: DocsAiFinding[]): number {
  let score = 0;
  const wordsOnly = lowerText.match(/\b[a-z]{3,}\b/g) || [];
  if (wordsOnly.length >= 100) {
    const uniqueWords = new Set(wordsOnly).size;
    const ttr = uniqueWords / wordsOnly.length;
    if (ttr < 0.38) {
      const evidence = `Type-token ratio is ${(ttr * 100).toFixed(1)}% (${uniqueWords} unique / ${wordsOnly.length} total words). Technical specifications, bilingual text, and concise manuals can naturally repeat vocabulary.`;
      score += pushFinding(findings, 'writing_pattern', 'LEX-01', 'medium', 15, 'Low Lexical Diversity (Low Type-Token Ratio)', evidence);
    }
  }

  const matched = AI_COLLOCATIONS.filter((col) => lowerText.includes(col));
  if (matched.length >= 2) {
    score += pushFinding(findings, 'writing_pattern', 'COLLOC-01', 'medium', 15, 'Formulaic Collocation Phrasing', `Matched configured collocation phrases: ${matched.join('; ')}.`);
  }
  return score;
}

function evaluateBurstinessRules(
  docData: LoadedDocumentData,
  findings: DocsAiFinding[]
): { score: number; stats: BurstinessSummary; paraAnalysis: ParagraphBurstinessReport } {
  let score = 0;
  const stats = calculateBurstiness(docData.text);
  if (stats.sentenceCount >= 10 && stats.burstiness < 0.18) {
    score += pushFinding(
      findings,
      'writing_pattern',
      'BURST-01',
      'medium',
      8,
      'Uniform Sentence Length Variance (Low Burstiness)',
      `Sentence length coefficient of variation is ${stats.burstiness} (< 0.18). Heuristic rhythm signal only; terse technical prose may also trigger this.`
    );
  }

  const paraAnalysis = analyzeParagraphBurstiness(docData.paragraphs || []);
  if (paraAnalysis.flaggedParagraphRatio > 5.0) {
    const sample = paraAnalysis.flagged
      .slice(0, 3)
      .map((f) => `¶${f.paragraphIndex} [CV: ${f.cv}, lengths: ${f.sentenceLengths.join('/')}]: "${f.snippet}"`)
      .join('; ');
    const weight = Math.min(20, Math.max(5, Math.round(paraAnalysis.flaggedParagraphRatio * 0.5)));
    findings.push({
      rule: 'CADENCE-01',
      category: 'writing_pattern',
      severity: paraAnalysis.flaggedParagraphRatio > 25.0 ? 'high' : 'medium',
      weight,
      title: `Flagged Paragraph Ratio (${paraAnalysis.flaggedParagraphRatio}%) Exceeds 5.0% Heuristic Threshold`,
      evidence: `Local heuristic flagged ${paraAnalysis.suspiciousCount}/${paraAnalysis.total} evaluable paragraphs (${paraAnalysis.flaggedParagraphRatio}%, target < 3.0%). Not an external detector score or authorship probability. Details: ${sample}`
    });
    score += weight;
  }

  if (paraAnalysis.templateCadences && paraAnalysis.templateCadences.length >= 2) {
    findings.push({
      rule: 'TEMPL-01',
      category: 'writing_pattern',
      severity: 'medium',
      weight: 18,
      title: 'Repeated Short-Opener Paragraph Cadence',
      evidence: `Heuristic matched a short opening sentence followed by a long second sentence across paragraphs ${paraAnalysis.templateCadences.join(', ')}. Review for unintended repetition.`
    });
    score += 18;
  }

  return { score, stats, paraAnalysis };
}

function computeVerdict(
  score: number,
  structureScore: number,
  writingPatternScore: number,
  findingsCount: number,
  flaggedParagraphRatio: number
): { label: DocsAiReport['label']; verdict: string } {
  if (findingsCount === 0 && flaggedParagraphRatio <= 3.0) {
    return {
      label: 'NO_PATTERN_FLAGS',
      verdict: 'No configured structure or writing-pattern heuristic flags triggered. Local heuristic scan only; does not determine authorship or verify facts.'
    };
  }
  if (score <= 45 && structureScore < 25 && flaggedParagraphRatio <= 25.0) {
    return {
      label: 'PATTERN_FLAGS_FOUND',
      verdict: `Heuristic flags found (structure: ${structureScore}, writing patterns: ${writingPatternScore}). Inspect findings in context; heuristics cannot determine authorship.`
    };
  }
  return {
    label: 'REVIEW_REQUIRED',
    verdict: `Manual review required (structure: ${structureScore}, writing patterns: ${writingPatternScore}, flagged paragraphs: ${flaggedParagraphRatio}%). Heuristic scan does not determine authorship.`
  };
}

const SCANNER_DISCLAIMER =
  'Local rule-based heuristic scan only. Does not call ZeroGPT or any external detector, and cannot determine authorship.';

function detectDocsAi(targetPath: unknown): DocsAiResult {
  const startTime = Date.now();
  if (!targetPath || typeof targetPath !== 'string') {
    return { error: 'Missing target document path' };
  }

  const resolved = path.resolve(targetPath);
  if (!fs.existsSync(resolved)) {
    return { error: `File not found: ${targetPath}` };
  }

  const ext = path.extname(resolved).toLowerCase();
  const docData = loadDocumentData(resolved, ext);
  if (docData.error !== null) return { error: docData.error };

  const loaded = docData as LoadedDocumentData;
  const findings: DocsAiFinding[] = [];
  const rawStructureScore = checkStructuralRules(loaded, findings);

  const lowerText = (loaded.text || '').toLowerCase();
  let rawPatternScore = evaluateCliches(lowerText, findings);
  rawPatternScore += evaluateLexicalAndCollocations(lowerText, findings);

  const burstRes = evaluateBurstinessRules(loaded, findings);
  rawPatternScore += burstRes.score;

  const structureScore = Math.min(100, rawStructureScore);
  const writingPatternScore = Math.min(100, rawPatternScore);
  const score = Math.min(100, rawStructureScore + rawPatternScore);
  const structureFindings = findings.filter((f) => f.category === 'structure');
  const writingPatternFindings = findings.filter((f) => f.category === 'writing_pattern');

  const { label, verdict } = computeVerdict(
    score,
    structureScore,
    writingPatternScore,
    findings.length,
    burstRes.paraAnalysis.flaggedParagraphRatio
  );

  return {
    target: path.basename(resolved),
    file_path: resolved,
    format: ext.replace('.', ''),
    score,
    structure_score: structureScore,
    writing_pattern_score: writingPatternScore,
    cleanliness_score: 100 - score,
    label,
    verdict,
    flagged_paragraph_ratio: burstRes.paraAnalysis.flaggedParagraphRatio,
    watermark_detected: loaded.hasWatermark,
    dark_theme_detected: Boolean(loaded.darkFills && loaded.darkFills.length > 0),
    stats: {
      words: burstRes.stats.wordCount,
      sentences: burstRes.stats.sentenceCount,
      paragraphs: (loaded.paragraphs || []).length,
      burstiness: burstRes.stats.burstiness,
      flagged_paragraph_ratio: burstRes.paraAnalysis.flaggedParagraphRatio,
      flagged_paragraphs: burstRes.paraAnalysis.suspiciousCount,
      structure_findings: structureFindings.length,
      writing_pattern_findings: writingPatternFindings.length,
      elapsed_ms: Date.now() - startTime
    },
    findings,
    structure_findings: structureFindings,
    writing_pattern_findings: writingPatternFindings,
    disclaimer: SCANNER_DISCLAIMER
  };
}

export {
  detectDocsAi,
  AI_BUZZWORDS,
  GENERATOR_SIGNATURES,
  WATERMARK_PATTERNS
};
