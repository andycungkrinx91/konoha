#!/usr/bin/env node
'use strict';

/**
 * scripts/audit_skill_languages.ts — Deterministic language & structural-parity
 * audit across every file in src/templates/skills/**.
 */

const fs = require('node:fs');
const path = require('node:path');

const SKILL_CATEGORIES = [
  'English-only canonical',
  'Bilingual / multilingual, structured',
  'Bilingual / multilingual, unstructured',
  'Partial translation',
  'Non-prose / language-neutral',
  'External / generated / vendored'
] as const;

type SkillLanguageCategory = (typeof SKILL_CATEGORIES)[number];

interface SkillAuditEntry {
  relPath: string;
  pack: string;
  ext: string;
  category: SkillLanguageCategory;
  canonicalEnglish: boolean;
  hasIndonesian: boolean;
  provenance: string | null;
  reason: string;
  metrics: {
    lines: number;
    enProseChars: number;
    idProseChars: number;
    proseRatio: number | null;
    enTechHeadings: number;
    idTechHeadings: number;
    enCodeBlocks: number;
    idCodeBlocks: number;
    identifierRetention: number | null;
  };
}

interface SkillAuditReport {
  root: string;
  totalFiles: number;
  counts: Record<SkillLanguageCategory, number>;
  packCounts: Record<string, number>;
  files: SkillAuditEntry[];
  issues: SkillAuditEntry[];
}

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_SKILLS_DIR = path.join(ROOT, 'src', 'templates', 'skills');

const H2_EN_RE = /^##\s+English\s*$/m;
const H2_ID_RE = /^##\s+Bahasa Indonesia\s*$/m;
const NAV_RE = /\[English\]\(#english\)\s*\|\s*\[Bahasa Indonesia\]\(#bahasa-indonesia\)/;
const ANCHOR_EN_RE = /<a\s+(?:name|id)=["']english["']\s*><\/a>/i;
const ANCHOR_ID_RE = /<a\s+(?:name|id)=["']bahasa-indonesia["']\s*><\/a>/i;
const INTERLEAVED_LANG_H_RE = /^#{3,4}\s+(?:English|Indonesian(?:\s*\(Bahasa Indonesia\))?)\s*$/m;
const SLASH_BILINGUAL_H_RE =
  /^#{1,4}\s+[^\n]+\/\s*[^\n]*(?:Panduan|Pola|Arsitektur|Keamanan|Tata|Integrasi|Manajemen|Pengujian|Strategi|Komposisi|Otomasi|Pembelajaran|Memori|Penegakan|Pengaturan|Pengolahan|Pemantauan|Optimasi|Batasan)/im;

const BOILERPLATE_HEADING_RE =
  /^(?:English|Bahasa Indonesia|Orchestration & Integration|Integrasi Orkestrasi|Description|Deskripsi|Trigger Conditions|Kondisi Pemicu|Integration with Other Skills.*|Integrasi dengan Skill Lain.*|Referenced By Orchestrators.*|Direferensikan oleh Orchestrator.*|Connected Skills|Skill Terhubung)$/i;

const ID_WORDS_RE =
  /\b(?:dan|atau|dengan|untuk|yang|dari|pada|adalah|sebagai|bagian|harus|tidak|bisa|buat|jalankan|pastikan|periksa|simpan|hapus|ubah|tambah|kirim|terima|panduan|gunakan|jangan|wajib|aturan|contoh|langkah|keamanan|aplikasi|pengguna|sistem|layanan|jaringan|perintah|berikut|antara|dalam|secara|tanpa|setelah|sebelum|ketika|saat|jika|apabila|maka|akan|sudah|telah|dapat|mampu|perlu|membuat|membangun|menggunakan|menjalankan|memastikan|memeriksa|mengelola|mengatur|menambahkan|menghapus|mengubah|mengirim|menerima|mencakup|menghasilkan|menyimpan|menampilkan|mengimplementasikan|mengintegrasikan|dilarang)\b/gi;

const EN_WORDS_RE =
  /\b(?:the|and|for|with|when|never|must|always|ensure|build|every|all|only|use|using|should|are|this|that|from|into|without|instead|before|after|between|across|provide|check|verify|require|create|handle)\b/gi;

const EN_SAFETY_RE = /\b(?:CRITICAL|MANDATORY|NEVER|FORBIDDEN|MUST NOT|STRICTLY PROHIBITED)\b/;
const ID_SAFETY_RE = /\b(?:KRITIS|WAJIB|JANGAN|DILARANG|TIDAK BOLEH|HARUS|CRITICAL|MANDATORY)\b/i;

const SKIP_AUDIT_DIRS = new Set(['__pycache__', '.git', 'node_modules']);
const SKIP_AUDIT_EXTS = new Set(['.pyc', '.pyo']);

function walkAllFiles(dir: string, baseDir: string, out: string[]): void {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (SKIP_AUDIT_DIRS.has(entry.name) || entry.name === '.DS_Store') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkAllFiles(full, baseDir, out);
    else if (entry.isFile() && !SKIP_AUDIT_EXTS.has(path.extname(entry.name).toLowerCase())) {
      out.push(path.relative(baseDir, full).replace(/\\/g, '/'));
    }
  }
}

function splitFrontmatter(text: string): { frontmatter: string; body: string } {
  const clean = text.replace(/^\uFEFF/, '');
  const m = clean.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { frontmatter: '', body: clean };
  return { frontmatter: m[1], body: m[2] };
}

function stripCodeBlocks(text: string): string {
  return text.replace(/```[\s\S]*?```/g, '');
}

/**
 * Strip intentional Indonesian anti-slop example tables/lists inside English-only
 * technical writing guides so linguistic examples do not trigger false bilingual flags.
 */
function stripIntentionalExampleTables(body: string): string {
  return body
    .replace(/\*\*Banned in Indonesian\*\*:[\s\S]*?(?=\n#{1,4}\s|\n---|\n\*\*|$)/gi, '')
    .replace(/### Banned Indonesian AI Clichés[\s\S]*?(?=\n#{1,3}\s|\n---|$)/gi, '')
    .replace(/^\s*-\s*\*?(?:Example\s*\(ID\)|Indonesian Examples?)\*?:.*$/gim, '');
}

function countWords(text: string, re: RegExp): number {
  const hits = text.match(re);
  return hits ? hits.length : 0;
}

function countCodeBlocks(text: string): number {
  const fences = text.match(/^```/gm);
  return fences ? Math.floor(fences.length / 2) : 0;
}

function extractTechnicalHeadings(sectionText: string): string[] {
  const headings = stripCodeBlocks(sectionText).match(/^#{2,4}\s+.+$/gm) || [];
  return headings
    .map((h) => h.replace(/^#+\s*/, '').trim())
    .filter((h) => !BOILERPLATE_HEADING_RE.test(h));
}

function extractBacktickTokens(text: string): Set<string> {
  const out = new Set<string>();
  const matches = text.match(/`([^`\n]{2,48})`/g) || [];
  for (const m of matches) {
    const token = m.slice(1, -1).trim();
    if (token && /[a-zA-Z0-9_./:-]/.test(token)) out.add(token);
  }
  return out;
}

function detectExternalProvenance(relPath: string, text: string, externalSubtreePrefixes: Set<string>): string | null {
  const { frontmatter, body } = splitFrontmatter(text);
  const topBlock = body.split('\n').slice(0, 35).join('\n');

  if (/^[^/]+\/SKILL\.md$/.test(relPath) && !/^(?:antislop(?:-[a-z]+)?|i-have-adhd)\/SKILL\.md$/.test(relPath)) {
    return null;
  }
  if (/^author:\s*"?(?:Roedy Rustam|vibes-plug-swarm)"?/m.test(frontmatter)) {
    return null;
  }

  if (/Upstream Pin:/i.test(topBlock)) {
    const m = topBlock.match(/Upstream Pin:\s*([^\n]+)/i);
    return `Upstream Pin (${m ? m[1].trim() : 'pinned'})`;
  }
  if (/^##\s+Source & License Attribution/m.test(body)) {
    return 'Source & License Attribution (Claude-BugHunter / CC BY 4.0 & MIT)';
  }
  if (/source:\s*Generated from https?:\/\//i.test(frontmatter)) {
    const m = frontmatter.match(/source:\s*(Generated from [^\n]+)/i);
    return m ? m[1].trim() : 'Generated from upstream repository';
  }
  if (/^license:\s*(.+)$/m.test(frontmatter)) {
    const lic = (frontmatter.match(/^license:\s*(.+)$/m) || [])[1].trim();
    const author = (frontmatter.match(/^\s*author:\s*([^\n]+)/m) || [])[1]?.trim();
    return `Upstream license ${lic}${author ? ` (${author})` : ''}`;
  }
  if (/Adapted from [`']?i-have-adhd|adapted from \[?Vercel Labs|mukul975\/Anthropic-Cybersecurity-Skills|jgraph\/drawio-mcp|Apache\/BSD License/i.test(topBlock)) {
    return 'Adapted / vendored upstream documentation';
  }
  if (/^author:\s*OrchestKit/m.test(frontmatter)) {
    return 'OrchestKit MIT upstream skill';
  }
  if (/^antislop\/references\/antislop-extended\.md$/.test(relPath)) {
    return 'Upstream Pin extension (miqdadbadjuber/anti-slop, MIT)';
  }

  for (const prefix of externalSubtreePrefixes) {
    if (relPath.startsWith(prefix)) {
      return `External subtree reference (${prefix})`;
    }
  }
  return null;
}

function findEnglishSubsectionInIndonesian(idSection: string): string | null {
  const subs = idSection.split(/^(?=#{2,3}\s+)/m).slice(1);
  for (const sub of subs) {
    const header = sub.split('\n')[0].trim();
    if (/^#{2,3}\s+(?:Orchestration & Integration|Description|Trigger Conditions|Integration with Other Skills|Referenced By Orchestrators|Core Concepts|Best Practices|Common Pitfalls)\s*$/i.test(header)) {
      return header;
    }
    const prose = stripCodeBlocks(sub.replace(/^#{2,3}\s+.*\n?/, ''));
    const enCount = countWords(prose, EN_WORDS_RE);
    const idCount = countWords(prose, ID_WORDS_RE);
    if (enCount >= 4 && enCount > idCount * 1.5) return header;
  }
  return null;
}

function findIndonesianSubsectionInEnglish(enSection: string): string | null {
  const subs = enSection.split(/^(?=#{2,3}\s+)/m).slice(1);
  for (const sub of subs) {
    const header = sub.split('\n')[0].trim();
    const prose = stripCodeBlocks(sub.replace(/^#{2,3}\s+.*\n?/, ''));
    const enCount = countWords(prose, EN_WORDS_RE);
    const idCount = countWords(prose, ID_WORDS_RE);
    if (idCount >= 4 && idCount > enCount * 1.5) return header;
  }
  return null;
}

function classifyMarkdownFile(
  relPath: string,
  text: string,
  externalSubtreePrefixes: Set<string> = new Set()
): SkillAuditEntry {
  const pack = relPath.split('/')[0];
  const lines = text.split('\n').length;
  const provenance = detectExternalProvenance(relPath, text, externalSubtreePrefixes);
  const { body } = splitFrontmatter(text);

  if (provenance) {
    return {
      relPath,
      pack,
      ext: '.md',
      category: 'External / generated / vendored',
      canonicalEnglish: true,
      hasIndonesian: false,
      provenance,
      reason: provenance,
      metrics: {
        lines,
        enProseChars: stripCodeBlocks(body).trim().length,
        idProseChars: 0,
        proseRatio: null,
        enTechHeadings: 0,
        idTechHeadings: 0,
        enCodeBlocks: countCodeBlocks(body),
        idCodeBlocks: 0,
        identifierRetention: null
      }
    };
  }

  const hasEnH2 = H2_EN_RE.test(body);
  const hasIdH2 = H2_ID_RE.test(body);

  if (hasEnH2 && hasIdH2) {
    const enIdx = body.search(H2_EN_RE);
    const idIdx = body.search(H2_ID_RE);
    const enFirst = enIdx < idIdx;
    const enSection = enFirst ? body.slice(enIdx, idIdx) : body.slice(enIdx);
    const idSection = enFirst ? body.slice(idIdx) : body.slice(idIdx, enIdx);
    const preamble = body
      .slice(0, Math.min(enIdx, idIdx))
      .replace(/^#.*$/m, '')
      .replace(NAV_RE, '')
      .replace(ANCHOR_EN_RE, '')
      .replace(ANCHOR_ID_RE, '')
      .replace(/^---$/gm, '')
      .trim();

    const enProse = stripCodeBlocks(enSection).replace(H2_EN_RE, '').trim();
    const idProse = stripCodeBlocks(idSection).replace(H2_ID_RE, '').trim();
    const enProseChars = enProse.length;
    const idProseChars = idProse.length;
    const proseRatio = enProseChars > 0 ? +(idProseChars / enProseChars).toFixed(2) : 0;
    const enTechHeadings = extractTechnicalHeadings(enSection).length;
    const idTechHeadings = extractTechnicalHeadings(idSection).length;
    const enCodeBlocks = countCodeBlocks(enSection);
    const idCodeBlocks = countCodeBlocks(idSection);

    const enTokens = extractBacktickTokens(enSection);
    let sharedTokens = 0;
    for (const token of enTokens) {
      if (idSection.includes(token)) sharedTokens++;
    }
    const identifierRetention = enTokens.size > 0 ? +(sharedTokens / enTokens.size).toFixed(2) : 1;

    const metrics = {
      lines,
      enProseChars,
      idProseChars,
      proseRatio,
      enTechHeadings,
      idTechHeadings,
      enCodeBlocks,
      idCodeBlocks,
      identifierRetention
    };

    const hasNav = NAV_RE.test(body);
    const hasAnchors = ANCHOR_EN_RE.test(body) && ANCHOR_ID_RE.test(body);

    const structuralReasons: string[] = [];
    if (preamble.length > 80) structuralReasons.push(`mixed/interleaved prose before ## English (${preamble.length} chars)`);
    if (!enFirst) structuralReasons.push('## Bahasa Indonesia appears before ## English');
    if (!hasNav) structuralReasons.push('missing [English](#english) | [Bahasa Indonesia](#bahasa-indonesia) navigation');
    if (!hasAnchors) structuralReasons.push('missing explicit HTML language anchors');
    if (INTERLEAVED_LANG_H_RE.test(enSection) || INTERLEAVED_LANG_H_RE.test(idSection)) {
      structuralReasons.push('interleaved ### English / ### Indonesian subsection header');
    }
    if (SLASH_BILINGUAL_H_RE.test(enSection) || SLASH_BILINGUAL_H_RE.test(idSection)) {
      structuralReasons.push('mixed EN/ID slash heading inside language section');
    }
    const strayEnSub = findEnglishSubsectionInIndonesian(idSection);
    if (strayEnSub) structuralReasons.push(`English subsection inside ## Bahasa Indonesia (${strayEnSub})`);
    const strayIdSub = findIndonesianSubsectionInEnglish(enSection);
    if (strayIdSub) structuralReasons.push(`Indonesian subsection inside ## English (${strayIdSub})`);

    if (structuralReasons.length > 0) {
      return {
        relPath,
        pack,
        ext: '.md',
        category: 'Bilingual / multilingual, unstructured',
        canonicalEnglish: true,
        hasIndonesian: true,
        provenance: null,
        reason: structuralReasons.join('; '),
        metrics
      };
    }

    const parityReasons: string[] = [];
    if (enProseChars < 100 || idProseChars < 100) {
      parityReasons.push(`empty or stub section (en=${enProseChars}, id=${idProseChars} chars)`);
    }
    if (proseRatio < 0.35 || proseRatio > 2.5) {
      parityReasons.push(`prose completeness ratio out of bounds (${proseRatio})`);
    }
    if (enTechHeadings > 0 && idTechHeadings === 0) {
      parityReasons.push(`dropped technical headings in Bahasa Indonesia (${idTechHeadings}/${enTechHeadings})`);
    }
    if (idCodeBlocks > 0 && idCodeBlocks < enCodeBlocks) {
      parityReasons.push(`dropped code/command fence parity (${idCodeBlocks}/${enCodeBlocks})`);
    }
    if (enTokens.size >= 3 && identifierRetention < 0.2) {
      parityReasons.push(`low technical identifier retention (${sharedTokens}/${enTokens.size})`);
    }
    if (EN_SAFETY_RE.test(enSection) && !ID_SAFETY_RE.test(idSection)) {
      parityReasons.push('dropped safety/mandatory constraint markers in Bahasa Indonesia');
    }

    if (parityReasons.length > 0) {
      return {
        relPath,
        pack,
        ext: '.md',
        category: 'Partial translation',
        canonicalEnglish: true,
        hasIndonesian: true,
        provenance: null,
        reason: parityReasons.join('; '),
        metrics
      };
    }

    return {
      relPath,
      pack,
      ext: '.md',
      category: 'Bilingual / multilingual, structured',
      canonicalEnglish: true,
      hasIndonesian: true,
      provenance: null,
      reason: 'Structured EN/ID split with navigation, anchors, heading/code/safety parity',
      metrics
    };
  }

  const proseWithoutExamples = stripIntentionalExampleTables(stripCodeBlocks(body));
  const idWords = countWords(proseWithoutExamples, ID_WORDS_RE);
  const enWords = countWords(proseWithoutExamples, EN_WORDS_RE);
  const hasInterleaved = INTERLEAVED_LANG_H_RE.test(body) || SLASH_BILINGUAL_H_RE.test(body);

  const buildSingleSideMetrics = (): SkillAuditEntry['metrics'] => ({
    lines,
    enProseChars: proseWithoutExamples.length,
    idProseChars: 0,
    proseRatio: null,
    enTechHeadings: extractTechnicalHeadings(body).length,
    idTechHeadings: 0,
    enCodeBlocks: countCodeBlocks(body),
    idCodeBlocks: 0,
    identifierRetention: null
  });

  if (hasInterleaved || (idWords >= 6 && enWords >= 6)) {
    return {
      relPath,
      pack,
      ext: '.md',
      category: 'Bilingual / multilingual, unstructured',
      canonicalEnglish: true,
      hasIndonesian: true,
      provenance: null,
      reason: hasInterleaved
        ? 'Interleaved or slash-mixed bilingual sections without canonical EN/ID split'
        : `Mixed inline English/Indonesian prose (enWords=${enWords}, idWords=${idWords})`,
      metrics: buildSingleSideMetrics()
    };
  }

  if (hasEnH2 || hasIdH2 || idWords >= 6) {
    return {
      relPath,
      pack,
      ext: '.md',
      category: 'Partial translation',
      canonicalEnglish: enWords >= 6,
      hasIndonesian: idWords >= 6 || hasIdH2,
      provenance: null,
      reason: 'Incomplete single-side language heading or untranslated stub',
      metrics: buildSingleSideMetrics()
    };
  }

  return {
    relPath,
    pack,
    ext: '.md',
    category: 'English-only canonical',
    canonicalEnglish: true,
    hasIndonesian: false,
    provenance: null,
    reason: 'Canonical English skill documentation',
    metrics: {
      lines,
      enProseChars: stripCodeBlocks(body).trim().length,
      idProseChars: 0,
      proseRatio: null,
      enTechHeadings: extractTechnicalHeadings(body).length,
      idTechHeadings: 0,
      enCodeBlocks: countCodeBlocks(body),
      idCodeBlocks: 0,
      identifierRetention: null
    }
  };
}

function discoverExternalSubtreePrefixes(skillsDir: string, relFiles: string[]): Set<string> {
  const prefixes = new Set<string>();
  const emptySet = new Set<string>();
  for (const rel of relFiles) {
    if (!rel.endsWith('.md')) continue;
    const base = path.basename(rel, '.md');
    const dir = path.dirname(rel);
    if (dir === '.') continue;
    const content = fs.readFileSync(path.join(skillsDir, rel), 'utf8');
    if (detectExternalProvenance(rel, content, emptySet)) {
      const refsPrefix = `${dir}/${base}-refs/`;
      const assetsPrefix = `${dir}/${base}-assets/`;
      if (relFiles.some((f) => f.startsWith(refsPrefix))) prefixes.add(refsPrefix);
      if (relFiles.some((f) => f.startsWith(assetsPrefix))) prefixes.add(assetsPrefix);
    }
  }
  return prefixes;
}

function auditSkillCorpus(skillsDir: string = DEFAULT_SKILLS_DIR): SkillAuditReport {
  if (!fs.existsSync(skillsDir)) {
    throw new Error(`Skills directory not found: ${skillsDir}`);
  }
  const relFiles: string[] = [];
  walkAllFiles(skillsDir, skillsDir, relFiles);

  const externalSubtreePrefixes = discoverExternalSubtreePrefixes(skillsDir, relFiles);
  const counts: Record<SkillLanguageCategory, number> = {
    'English-only canonical': 0,
    'Bilingual / multilingual, structured': 0,
    'Bilingual / multilingual, unstructured': 0,
    'Partial translation': 0,
    'Non-prose / language-neutral': 0,
    'External / generated / vendored': 0
  };
  const packCounts: Record<string, number> = {};
  const files: SkillAuditEntry[] = [];

  for (const relPath of relFiles) {
    const fullPath = path.join(skillsDir, relPath);
    const ext = path.extname(relPath).toLowerCase() || '(none)';
    const pack = relPath.split('/')[0];
    packCounts[pack] = (packCounts[pack] || 0) + 1;

    let entry: SkillAuditEntry;
    if (ext !== '.md') {
      entry = {
        relPath,
        pack,
        ext,
        category: 'Non-prose / language-neutral',
        canonicalEnglish: false,
        hasIndonesian: false,
        provenance: null,
        reason: `Non-prose asset (${ext})`,
        metrics: {
          lines: 0,
          enProseChars: 0,
          idProseChars: 0,
          proseRatio: null,
          enTechHeadings: 0,
          idTechHeadings: 0,
          enCodeBlocks: 0,
          idCodeBlocks: 0,
          identifierRetention: null
        }
      };
    } else {
      const text = fs.readFileSync(fullPath, 'utf8');
      entry = classifyMarkdownFile(relPath, text, externalSubtreePrefixes);
    }

    counts[entry.category] += 1;
    files.push(entry);
  }

  const issues = files.filter(
    (f) => f.category === 'Bilingual / multilingual, unstructured' || f.category === 'Partial translation'
  );

  return {
    root: path.relative(ROOT, skillsDir).replace(/\\/g, '/') || 'src/templates/skills',
    totalFiles: files.length,
    counts,
    packCounts,
    files,
    issues
  };
}

function main(): void {
  const args = new Set(process.argv.slice(2));
  const report = auditSkillCorpus(DEFAULT_SKILLS_DIR);
  if (args.has('--json')) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    console.log(`Skill Language Audit — ${report.root} (${report.totalFiles} files)`);
    for (const cat of SKILL_CATEGORIES) {
      console.log(`  - ${cat}: ${report.counts[cat]}`);
    }
    if (report.issues.length > 0) {
      console.log(`\nFlagged issues (${report.issues.length}):`);
      for (const issue of report.issues) {
        console.log(`  [${issue.category}] ${issue.relPath} -> ${issue.reason}`);
      }
    } else {
      console.log('\n0 unstructured or partial-translation issues detected.');
    }
  }
  if (args.has('--strict') && report.issues.length > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  SKILL_CATEGORIES,
  auditSkillCorpus,
  classifyMarkdownFile
};
