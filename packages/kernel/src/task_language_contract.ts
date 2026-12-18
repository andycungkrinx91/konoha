'use strict';

import crypto = require('node:crypto');

export type SupportedTaskLanguage = 'en' | 'id';
export type InputLanguageClassification = 'en' | 'id' | 'mixed' | 'undetermined';
export type LanguageDecisionSource = 'explicit_preference' | 'persisted_contract' | 'deterministic_detection' | 'safe_fallback';
export type TranslationPolicy = 'prefer_validated_else_en_canonical';
export type TranslationValidationStatus = 'canonical_en' | 'validated_translation' | 'fallback_en_canonical';

export interface TaskLanguageContract {
  schema_version: '1.0.0';
  policy_version: 'v1';
  canonical_skill_language: 'en';
  original_prompt_hash: string;
  original_prompt_bytes: number;
  detected_input_languages: Array<'en' | 'id'>;
  input_classification: InputLanguageClassification;
  response_language: SupportedTaskLanguage;
  decision_source: LanguageDecisionSource;
  explicit_preference: SupportedTaskLanguage | null;
  ambiguity_preserved: boolean;
  translation_policy: TranslationPolicy;
  translation_validation_status: TranslationValidationStatus;
  contract_hash: string;
}

export interface ResolveTaskLanguageContractInput {
  prompt?: string | null;
  explicitLanguage?: string | null;
  persistedContract?: unknown;
  persistedOriginalPrompt?: string | null;
}

export interface ContractValidationResult {
  valid: boolean;
  reason?: string;
}

export interface BilingualSkillSelectionResult {
  content: string;
  selected_language: SupportedTaskLanguage;
  has_bilingual_split: boolean;
  parity_passed: boolean;
  translation_status: TranslationValidationStatus;
  pruned_bytes: number;
  reason?: string;
}

export interface BilingualQueryExpansion {
  original_query: string;
  expanded_query: string;
  translated_only_query: string;
  bilingual_terms_added: string[];
}

export const TASK_LANGUAGE_CONTRACT_SCHEMA_VERSION = '1.0.0' as const;
export const TASK_LANGUAGE_CONTRACT_POLICY_VERSION = 'v1' as const;
export const CANONICAL_SKILL_LANGUAGE = 'en' as const;
export const TASK_TRANSLATION_POLICY = 'prefer_validated_else_en_canonical' as const;
export const LANGUAGE_ANCHOR_MAX_BYTES = 120;

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const FENCED_CODE_BLOCK_RE = /(```[\s\S]*?```|~~~[\s\S]*?~~~)/g;
const INLINE_BACKTICK_RE = /`[^`\n]+`/g;

const ID_PROSE_MARKERS = new Set<string>([
  'tolong', 'mohon', 'silakan', 'bisa', 'dapat', 'buat', 'buatkan', 'bikin',
  'perbaiki', 'benahi', 'periksa', 'cek', 'tambah', 'tambahkan', 'ubah', 'ganti',
  'hapus', 'buang', 'cari', 'temukan', 'jelaskan', 'terangkan', 'ringkas',
  'kirim', 'simpan', 'muat', 'pastikan', 'jalankan', 'coba', 'pakai', 'gunakan',
  'atur', 'sesuaikan', 'verifikasi', 'uji', 'tampilkan', 'lihat', 'baca', 'tulis',
  'dari', 'untuk', 'dengan', 'yang', 'dan', 'atau', 'serta', 'maupun',
  'di', 'ke', 'pada', 'dalam', 'atas', 'bawah', 'antara', 'tanpa', 'agar',
  'supaya', 'karena', 'sebab', 'jika', 'kalau', 'bila', 'saat', 'ketika',
  'setelah', 'sebelum', 'selama', 'hingga', 'sampai', 'sudah', 'telah', 'belum',
  'sedang', 'akan', 'harus', 'wajib', 'perlu', 'tidak', 'bukan', 'jangan',
  'ini', 'itu', 'tersebut', 'terkait', 'mengenai', 'tentang', 'berdasarkan',
  'saya', 'kami', 'kita', 'kamu', 'anda', 'mereka', 'semua', 'seluruh',
  'setiap', 'beberapa', 'hanya', 'saja', 'lagi', 'masih', 'lebih', 'kurang',
  'sangat', 'bahwa', 'lalu', 'kemudian', 'sekarang', 'sementara', 'tetapi',
  'namun', 'tapi', 'juga', 'halaman', 'fitur', 'kesalahan', 'masalah', 'alur',
  'dokumen', 'pengguna', 'otentikasi', 'autentikasi', 'otorisasi', 'basis',
  'jaringan', 'antarmuka', 'bahasa', 'indonesia', 'inggris', 'mengapa', 'kenapa',
  'bagaimana', 'gimana', 'kapan', 'dimana', 'apakah', 'gagal',
  'berhasil', 'rusak', 'lambat', 'aman', 'keamanan', 'kinerja', 'performa',
  'pembayaran', 'pengujian', 'penerapan', 'berkas', 'jalur', 'antrean', 'pesan',
  'lanjutkan', 'batalkan', 'setujui', 'ulasan', 'ringkasan', 'rencana', 'tugas'
]);

const EN_PROSE_MARKERS = new Set<string>([
  'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had',
  'do', 'does', 'did', 'will', 'would', 'should', 'could', 'can', 'may', 'might',
  'must', 'shall', 'this', 'that', 'these', 'those', 'with', 'from', 'for',
  'into', 'onto', 'upon', 'about', 'across', 'after', 'before', 'between',
  'through', 'under', 'over', 'above', 'below', 'without', 'within', 'during',
  'and', 'or', 'but', 'if', 'when', 'while', 'where', 'which', 'who', 'what',
  'why', 'how', 'please', 'implement', 'create', 'add', 'update', 'remove',
  'delete', 'check', 'verify', 'explain', 'summarize', 'investigate', 'refactor',
  'ensure', 'make', 'run', 'write', 'read', 'find', 'search', 'inspect',
  'handle', 'support', 'prevent', 'avoid', 'show', 'display', 'return',
  'validate', 'preserve', 'enforce', 'all', 'every', 'each', 'some', 'only',
  'also', 'then', 'now', 'not', 'here', 'there', 'your', 'our', 'their',
  'them', 'they', 'we', 'you', 'issue', 'problem', 'feature', 'authentication',
  'authorization', 'security', 'performance', 'payment', 'page', 'user', 'users',
  'message', 'messages', 'instead', 'unless', 'until', 'already', 'broken',
  'failing', 'passes', 'passing', 'continue', 'approve', 'reject', 'review',
  'summary', 'plan', 'tasks', 'keep', 'without',
  'resume', 'resumes', 'resumed', 'work', 'works', 'working', 'fail', 'fails', 'failed',
  'start', 'starts', 'stop', 'stops'
]);

const EXPLICIT_ID_DIRECTIVE_RES: ReadonlyArray<RegExp> = [
  /\b(?:reply|respond|answer|write|explain|speak)\s+(?:to\s+me\s+)?in\s+(?:bahasa\s+)?indonesian?\b/i,
  /\b(?:use|prefer)\s+(?:bahasa\s+)?indonesian?\b/i,
  /\bin\s+bahasa\s+indonesia\b/i,
  /\b(?:jawab|balas|jelaskan|tulis|gunakan|pakai)\s+(?:dalam|dengan|pakai)?\s*bahasa\s+indonesia\b/i,
  /\bdalam\s+bahasa\s+indonesia\b/i,
  /(?:^|[\s(,;])(?:lang|language|bahasa)\s*[:=]\s*['"]?(?:id|indonesian|indonesia|id-id)['"]?(?=$|[\s).,;])/i,
  /--lang(?:=|\s+)(?:id|indonesian|indonesia)\b/i
];

const EXPLICIT_EN_DIRECTIVE_RES: ReadonlyArray<RegExp> = [
  /\b(?:reply|respond|answer|write|explain|speak)\s+(?:to\s+me\s+)?in\s+english\b/i,
  /\b(?:use|prefer)\s+english\b/i,
  /\bin\s+english\s*(?:please|only)?\b/i,
  /\b(?:jawab|balas|jelaskan|tulis|gunakan|pakai)\s+(?:dalam|dengan|pakai)?\s*bahasa\s+inggris\b/i,
  /\bdalam\s+bahasa\s+inggris\b/i,
  /(?:^|[\s(,;])(?:lang|language|bahasa)\s*[:=]\s*['"]?(?:en|english|inggris|en-us|en-gb)['"]?(?=$|[\s).,;])/i,
  /--lang(?:=|\s+)(?:en|english|inggris)\b/i
];

const ID_TO_EN_TECH_TERMS: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:autentikasi|otentikasi)\b/gi, 'authentication auth'],
  [/\botorisasi\b/gi, 'authorization rbac'],
  [/\bkeamanan\b/gi, 'security'],
  [/\bbasis\s+data\b|\bbasdat\b/gi, 'database'],
  [/\b(?:performa|kinerja)\b/gi, 'performance'],
  [/\bgerbang\s+pembayaran\b/gi, 'payment gateway'],
  [/\bpembayaran\b/gi, 'payment'],
  [/\bpengujian\s+menyeluruh\b/gi, 'e2e testing'],
  [/\bpengujian\b|\btes\b/gi, 'testing'],
  [/\bkomponen\b/gi, 'component'],
  [/\bjaringan\b/gi, 'network'],
  [/\b(?:kesalahan|galat)\b/gi, 'error'],
  [/\b(?:antrian|antrean)\b/gi, 'queue'],
  [/\bpenyimpanan\b/gi, 'storage'],
  [/\baksesibilitas\b/gi, 'accessibility a11y'],
  [/\b(?:penerapan|peluncuran)\b/gi, 'deployment'],
  [/\bpemantauan\b|\bobservabilitas\b/gi, 'observability telemetry'],
  [/\bpengindeksan\b/gi, 'indexing'],
  [/\bantarmuka\b/gi, 'interface ui'],
  [/\b(?:grafis|grafik)\b/gi, 'graphics 3d'],
  [/\b(?:perutean|rute)\b/gi, 'routing'],
  [/\bpencarian\b/gi, 'search'],
  [/\bpenjadwalan\b/gi, 'cron scheduling'],
  [/\beksekusi\b/gi, 'execution'],
  [/\bvalidasi\b/gi, 'validation'],
  [/\bformulir\b/gi, 'form'],
  [/\bunggah\b/gi, 'upload'],
  [/\bberkas\b/gi, 'file'],
  [/\bdokumentasi\b/gi, 'documentation'],
  [/\bperamban\b/gi, 'browser'],
  [/\bbatas\s+laju\b|\bpembatasan\b/gi, 'rate limit'],
  [/\b(?:internasionalisasi|terjemahan)\b/gi, 'i18n'],
  [/\bmanajemen\s+state\b/gi, 'state management'],
  [/\bmigrasi\b/gi, 'migration'],
  [/\bskema\b/gi, 'schema'],
  [/\btemplat\b/gi, 'template'],
  [/\bfitur\b/gi, 'feature']
];

const EN_TO_ID_TECH_TERMS: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:authentication|auth)\b/gi, 'autentikasi otentikasi'],
  [/\bauthorization\b/gi, 'otorisasi'],
  [/\bsecurity\b/gi, 'keamanan'],
  [/\bdatabase\b/gi, 'basis data'],
  [/\bperformance\b/gi, 'performa kinerja'],
  [/\bpayment\b/gi, 'pembayaran'],
  [/\btesting\b/gi, 'pengujian'],
  [/\baccessibility\b/gi, 'aksesibilitas'],
  [/\bdeployment\b/gi, 'penerapan'],
  [/\bvalidation\b/gi, 'validasi'],
  [/\bmigration\b/gi, 'migrasi']
];

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function normalizeExplicitPreferenceValue(raw: unknown): SupportedTaskLanguage | null {
  if (typeof raw !== 'string') return null;
  const norm = raw.trim().toLowerCase();
  if (!norm) return null;
  if (norm === 'id' || norm === 'indonesian' || norm === 'indonesia' || norm === 'bahasa indonesia' || norm === 'id-id') {
    return 'id';
  }
  if (norm === 'en' || norm === 'english' || norm === 'inggris' || norm === 'bahasa inggris' || norm === 'en-us' || norm === 'en-gb') {
    return 'en';
  }
  return null;
}

export function extractExplicitLanguagePreference(
  prompt?: string | null,
  explicitLanguage?: string | null
): SupportedTaskLanguage | null {
  const fromArg = normalizeExplicitPreferenceValue(explicitLanguage);
  if (fromArg) return fromArg;
  if (typeof prompt !== 'string' || !prompt.trim()) return null;

  const withoutCode = prompt
    .replace(FENCED_CODE_BLOCK_RE, ' ')
    .replace(INLINE_BACKTICK_RE, ' ');

  let lastMatchIdx = -1;
  let lastLang: SupportedTaskLanguage | null = null;
  const scanMatches = (patterns: ReadonlyArray<RegExp>, lang: SupportedTaskLanguage): void => {
    for (const re of patterns) {
      const m = re.exec(withoutCode);
      if (m && m.index >= lastMatchIdx) {
        lastMatchIdx = m.index;
        lastLang = lang;
      }
    }
  };
  scanMatches(EXPLICIT_ID_DIRECTIVE_RES, 'id');
  scanMatches(EXPLICIT_EN_DIRECTIVE_RES, 'en');
  return lastLang;
}

/**
 * Remove code, paths, URLs, flags, env vars, and identifiers from a temporary
 * detection buffer only. The caller's raw prompt string is never modified.
 */
export function stripNonProseForLanguageDetection(prompt: string): string {
  if (!prompt) return '';
  let text = prompt;
  text = text.replace(FENCED_CODE_BLOCK_RE, ' ');
  text = text.replace(INLINE_BACKTICK_RE, ' ');
  text = text.replace(/^\s*\/(?:konoha|@[a-z0-9_-]+|[a-z0-9_-]+)\b/i, ' ');
  text = text.replace(/(?:^|\s)@[a-z0-9_-]+\b/gi, ' ');
  text = text.replace(/\b(?:https?|file|wss?|ftp):\/\/\S+/gi, ' ');
  text = text.replace(/[A-Za-z]:\\[^\s"'`,;()]+/g, ' ');
  text = text.replace(/\\\\[^\s"'`,;()]+/g, ' ');
  text = text.replace(/(?:^|[\s(,;'"`])(?:~|\.\.?|\/)[^\s"'`,;)]+/g, ' ');
  text = text.replace(/\b[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_./-]+\b/g, ' ');
  text = text.replace(/\b[a-zA-Z0-9_-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|yml|yaml|sql|py|go|rs|sh|cmd|ps1|css|html|svelte|vue)\b/gi, ' ');
  text = text.replace(/(?:^|\s)--?[a-zA-Z0-9][a-zA-Z0-9_-]*(?:=\S+)?/g, ' ');
  text = text.replace(/\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*/g, ' ');
  text = text.replace(/\b[A-Z][A-Z0-9_]{2,}\b/g, ' ');
  text = text.replace(/\b[a-zA-Z0-9$]+(?:_[a-zA-Z0-9$]+)+\b/g, ' ');
  text = text.replace(/\b[a-zA-Z_$][a-zA-Z0-9_$]*(?:\.[a-zA-Z_$][a-zA-Z0-9_$]*)+\b/g, ' ');
  text = text.replace(/\b(?:[a-z]+(?:[A-Z][a-zA-Z0-9]*)+|[A-Z][a-z0-9]+(?:[A-Z][a-zA-Z0-9]*)+)\b/g, ' ');
  for (const re of [...EXPLICIT_ID_DIRECTIVE_RES, ...EXPLICIT_EN_DIRECTIVE_RES]) {
    text = text.replace(re, ' ');
  }
  return text.replace(/\s+/g, ' ').trim();
}

interface ProseDetectionResult {
  detected_input_languages: Array<'en' | 'id'>;
  input_classification: InputLanguageClassification;
  response_language: SupportedTaskLanguage;
  decision_source: 'deterministic_detection' | 'safe_fallback';
  ambiguity_preserved: boolean;
}

function detectLanguageFromProse(rawPrompt: string): ProseDetectionResult {
  const prose = stripNonProseForLanguageDetection(rawPrompt);
  const tokens = prose.toLowerCase().match(/\b[a-z]{2,}\b/g) || [];
  let enCount = 0;
  let idCount = 0;
  for (const tok of tokens) {
    if (ID_PROSE_MARKERS.has(tok)) idCount += 1;
    else if (EN_PROSE_MARKERS.has(tok)) enCount += 1;
  }

  if (tokens.length <= 1 || (enCount === 0 && idCount === 0)) {
    return { detected_input_languages: [], input_classification: 'undetermined', response_language: 'en', decision_source: 'safe_fallback', ambiguity_preserved: true };
  }
  if (enCount > 0 && idCount > 0) {
    const idDom = idCount >= enCount * 2 && idCount >= 3;
    const enDom = enCount >= idCount * 2 && enCount >= 3;
    return {
      detected_input_languages: ['en', 'id'],
      input_classification: 'mixed',
      response_language: idDom ? 'id' : 'en',
      decision_source: idDom || enDom ? 'deterministic_detection' : 'safe_fallback',
      ambiguity_preserved: true
    };
  }
  const lang: SupportedTaskLanguage = idCount > 0 ? 'id' : 'en';
  const count = lang === 'id' ? idCount : enCount;
  const isShortAmbiguous = tokens.length <= 2 && count < 2;
  return {
    detected_input_languages: [lang],
    input_classification: lang,
    response_language: isShortAmbiguous ? 'en' : lang,
    decision_source: isShortAmbiguous ? 'safe_fallback' : 'deterministic_detection',
    ambiguity_preserved: isShortAmbiguous
  };
}

export function computeTaskLanguageContractHash(
  fields: Omit<TaskLanguageContract, 'contract_hash'>
): string {
  const canonicalPayload = JSON.stringify({
    schema_version: fields.schema_version,
    policy_version: fields.policy_version,
    canonical_skill_language: fields.canonical_skill_language,
    original_prompt_hash: fields.original_prompt_hash,
    original_prompt_bytes: fields.original_prompt_bytes,
    detected_input_languages: fields.detected_input_languages,
    input_classification: fields.input_classification,
    response_language: fields.response_language,
    decision_source: fields.decision_source,
    explicit_preference: fields.explicit_preference,
    ambiguity_preserved: fields.ambiguity_preserved,
    translation_policy: fields.translation_policy,
    translation_validation_status: fields.translation_validation_status
  });
  return sha256Hex(canonicalPayload);
}

function buildSignedContract(fields: Omit<TaskLanguageContract, 'contract_hash'>): TaskLanguageContract {
  return {
    ...fields,
    contract_hash: computeTaskLanguageContractHash(fields)
  };
}

export function validateTaskLanguageContract(
  contract: unknown,
  rawPrompt?: string
): ContractValidationResult {
  const fail = (reason: string): ContractValidationResult => ({ valid: false, reason });
  if (!contract || typeof contract !== 'object' || Array.isArray(contract)) return fail('contract must be a non-null object');
  const c = contract as Record<string, unknown>;
  if (c.schema_version !== TASK_LANGUAGE_CONTRACT_SCHEMA_VERSION) return fail(`unsupported schema_version: ${String(c.schema_version)}`);
  if (c.policy_version !== TASK_LANGUAGE_CONTRACT_POLICY_VERSION) return fail(`unsupported policy_version: ${String(c.policy_version)}`);
  if (c.canonical_skill_language !== CANONICAL_SKILL_LANGUAGE) return fail(`canonical_skill_language must be 'en', got ${String(c.canonical_skill_language)}`);
  if (c.translation_policy !== TASK_TRANSLATION_POLICY) return fail(`invalid translation_policy: ${String(c.translation_policy)}`);
  if (typeof c.original_prompt_hash !== 'string' || !SHA256_HEX_RE.test(c.original_prompt_hash)) return fail('invalid original_prompt_hash');
  if (typeof c.original_prompt_bytes !== 'number' || !Number.isInteger(c.original_prompt_bytes) || c.original_prompt_bytes < 0) return fail('invalid original_prompt_bytes');
  if (!Array.isArray(c.detected_input_languages) || !c.detected_input_languages.every((l) => l === 'en' || l === 'id')) return fail('invalid detected_input_languages');
  if (c.input_classification !== 'en' && c.input_classification !== 'id' && c.input_classification !== 'mixed' && c.input_classification !== 'undetermined') return fail('invalid input_classification');
  if (c.response_language !== 'en' && c.response_language !== 'id') return fail('invalid response_language');
  if (!['explicit_preference', 'persisted_contract', 'deterministic_detection', 'safe_fallback'].includes(String(c.decision_source))) return fail('invalid decision_source');
  if (c.explicit_preference !== null && c.explicit_preference !== 'en' && c.explicit_preference !== 'id') return fail('invalid explicit_preference');
  if (typeof c.ambiguity_preserved !== 'boolean') return fail('invalid ambiguity_preserved');
  const okStatus = c.response_language === 'id' ? c.translation_validation_status === 'validated_translation' : (c.translation_validation_status === 'canonical_en' || c.translation_validation_status === 'fallback_en_canonical');
  if (!okStatus) return fail('translation_validation_status inconsistent with response_language');
  if (typeof c.contract_hash !== 'string' || !SHA256_HEX_RE.test(c.contract_hash)) return fail('invalid contract_hash format');
  const expectedHash = computeTaskLanguageContractHash({
    schema_version: '1.0.0', policy_version: 'v1', canonical_skill_language: 'en',
    original_prompt_hash: c.original_prompt_hash, original_prompt_bytes: c.original_prompt_bytes,
    detected_input_languages: [...(c.detected_input_languages as Array<'en' | 'id'>)],
    input_classification: c.input_classification, response_language: c.response_language,
    decision_source: c.decision_source as LanguageDecisionSource, explicit_preference: c.explicit_preference,
    ambiguity_preserved: c.ambiguity_preserved, translation_policy: TASK_TRANSLATION_POLICY,
    translation_validation_status: c.translation_validation_status as TranslationValidationStatus
  });
  if (c.contract_hash !== expectedHash) return fail('contract_hash tamper mismatch');
  if (typeof rawPrompt === 'string' && (sha256Hex(rawPrompt) !== c.original_prompt_hash || Buffer.byteLength(rawPrompt, 'utf8') !== c.original_prompt_bytes)) {
    return fail('original_prompt mutation mismatch against contract');
  }
  return { valid: true };
}

export function assertValidTaskLanguageContract(
  contract: unknown,
  rawPrompt?: string,
  contextLabel = 'task_language_contract'
): TaskLanguageContract {
  const res = validateTaskLanguageContract(contract, rawPrompt);
  if (!res.valid) {
    throw new Error(`[${contextLabel}] TaskLanguageContract validation failed: ${res.reason}`);
  }
  return contract as TaskLanguageContract;
}

export function resolveTaskLanguageContract(
  input: ResolveTaskLanguageContractInput = {}
): TaskLanguageContract {
  const hasPersisted = input.persistedContract !== undefined && input.persistedContract !== null;
  let validatedPersisted: TaskLanguageContract | null = null;
  if (hasPersisted) {
    const checkPrompt = typeof input.persistedOriginalPrompt === 'string' ? input.persistedOriginalPrompt : undefined;
    validatedPersisted = assertValidTaskLanguageContract(input.persistedContract, checkPrompt, 'persistedContract');
  }

  const rawPrompt = typeof input.prompt === 'string'
    ? input.prompt
    : (typeof input.persistedOriginalPrompt === 'string' ? input.persistedOriginalPrompt : '');
  const explicitPref = extractExplicitLanguagePreference(rawPrompt, input.explicitLanguage);

  if (explicitPref !== null) {
    if (validatedPersisted && validatedPersisted.response_language === explicitPref) {
      if (typeof input.prompt !== 'string' || !input.prompt || sha256Hex(input.prompt) === validatedPersisted.original_prompt_hash) {
        return validatedPersisted;
      }
    }
    const effectiveRaw = typeof input.persistedOriginalPrompt === 'string' && (!input.prompt || !input.explicitLanguage)
      ? (input.prompt || input.persistedOriginalPrompt)
      : rawPrompt;
    const proseDetection = detectLanguageFromProse(effectiveRaw);
    return buildSignedContract({
      schema_version: TASK_LANGUAGE_CONTRACT_SCHEMA_VERSION,
      policy_version: TASK_LANGUAGE_CONTRACT_POLICY_VERSION,
      canonical_skill_language: CANONICAL_SKILL_LANGUAGE,
      original_prompt_hash: sha256Hex(effectiveRaw),
      original_prompt_bytes: Buffer.byteLength(effectiveRaw, 'utf8'),
      detected_input_languages: proseDetection.detected_input_languages,
      input_classification: proseDetection.input_classification,
      response_language: explicitPref,
      decision_source: 'explicit_preference',
      explicit_preference: explicitPref,
      ambiguity_preserved: proseDetection.input_classification === 'mixed' || proseDetection.input_classification === 'undetermined',
      translation_policy: TASK_TRANSLATION_POLICY,
      translation_validation_status: explicitPref === 'id' ? 'validated_translation' : 'canonical_en'
    });
  }

  if (validatedPersisted) {
    return validatedPersisted;
  }

  const detection = detectLanguageFromProse(rawPrompt);
  return buildSignedContract({
    schema_version: TASK_LANGUAGE_CONTRACT_SCHEMA_VERSION,
    policy_version: TASK_LANGUAGE_CONTRACT_POLICY_VERSION,
    canonical_skill_language: CANONICAL_SKILL_LANGUAGE,
    original_prompt_hash: sha256Hex(rawPrompt),
    original_prompt_bytes: Buffer.byteLength(rawPrompt, 'utf8'),
    detected_input_languages: detection.detected_input_languages,
    input_classification: detection.input_classification,
    response_language: detection.response_language,
    decision_source: detection.decision_source,
    explicit_preference: null,
    ambiguity_preserved: detection.ambiguity_preserved,
    translation_policy: TASK_TRANSLATION_POLICY,
    translation_validation_status: detection.response_language === 'id' ? 'validated_translation' : 'canonical_en'
  });
}

const LANGUAGE_CONTRACT_ANCHOR_RE = /^\[LANG v\d+\|in:(?:en|id|mixed|undetermined)(?:\((?:en|id|none)(?:,(?:en|id))*\))?\|out:(?:en|id)\|src:(?:explicit|persisted|detect|fallback)\|skill:en\|p:[0-9a-f]{8}\|c:[0-9a-f]{8}\]$/;

export function isValidLanguageContractAnchor(anchor: unknown): anchor is string {
  if (typeof anchor !== 'string') return false;
  const trimmed = anchor.trim();
  if (!trimmed || Buffer.byteLength(trimmed, 'utf8') > LANGUAGE_ANCHOR_MAX_BYTES) return false;
  return LANGUAGE_CONTRACT_ANCHOR_RE.test(trimmed);
}

export function formatLanguageContractAnchor(contract: TaskLanguageContract): string {
  const srcMap: Record<LanguageDecisionSource, string> = {
    explicit_preference: 'explicit',
    persisted_contract: 'persisted',
    deterministic_detection: 'detect',
    safe_fallback: 'fallback'
  };
  const detectedStr = contract.detected_input_languages.length > 0
    ? contract.detected_input_languages.join(',')
    : 'none';
  const anchor = `[LANG ${contract.policy_version}|in:${contract.input_classification}(${detectedStr})|out:${contract.response_language}|src:${srcMap[contract.decision_source]}|skill:${contract.canonical_skill_language}|p:${contract.original_prompt_hash.slice(0, 8)}|c:${contract.contract_hash.slice(0, 8)}]`;
  if (Buffer.byteLength(anchor, 'utf8') > LANGUAGE_ANCHOR_MAX_BYTES) {
    return `[LANG ${contract.policy_version}|in:${contract.input_classification}|out:${contract.response_language}|src:${srcMap[contract.decision_source]}|skill:${contract.canonical_skill_language}|p:${contract.original_prompt_hash.slice(0, 8)}|c:${contract.contract_hash.slice(0, 8)}]`;
  }
  return anchor;
}

interface BilingualSectionParts {
  hasSplit: boolean;
  preamble: string;
  enSection: string;
  idSection: string;
  trailing: string;
}

function splitMarkdownBilingualSections(content: string): BilingualSectionParts {
  const lines = content.split(/\r?\n/);
  const preambleLines: string[] = [];
  const enLines: string[] = [];
  const idLines: string[] = [];
  const trailingLines: string[] = [];

  let zone: 'preamble' | 'en' | 'id' | 'trailing' = 'preamble';
  let sawEn = false;
  let sawId = false;
  let inFence = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(?:```|~~~)/.test(trimmed)) inFence = !inFence;
    if (!inFence && /^##\s+/.test(line)) {
      const heading = line.replace(/^##\s+/, '').trim().toLowerCase();
      if (heading === 'english') {
        sawEn = true;
        zone = 'en';
        enLines.push(line);
        continue;
      }
      if (heading === 'bahasa indonesia' || heading === 'indonesian') {
        sawId = true;
        zone = 'id';
        idLines.push(line);
        continue;
      }
      if (sawEn || sawId) {
        zone = 'trailing';
      }
    }
    if (zone === 'preamble') preambleLines.push(line);
    else if (zone === 'en') enLines.push(line);
    else if (zone === 'id') idLines.push(line);
    else trailingLines.push(line);
  }

  return {
    hasSplit: sawEn || sawId,
    preamble: preambleLines.join('\n').trimEnd(),
    enSection: enLines.join('\n').trim(),
    idSection: idLines.join('\n').trim(),
    trailing: trailingLines.join('\n').trim()
  };
}

function extractFencedBlocks(sectionText: string): string[] {
  const blocks: string[] = [];
  const re = /```[\s\S]*?```|~~~[\s\S]*?~~~/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sectionText)) !== null) {
    blocks.push(m[0].replace(/\r\n/g, '\n').trim());
  }
  return blocks;
}

function extractSubheadingLevels(sectionText: string): string[] {
  const levels: string[] = [];
  const withoutCode = sectionText.replace(FENCED_CODE_BLOCK_RE, '');
  for (const line of withoutCode.split(/\r?\n/)) {
    const m = /^(#{3,6})\s+/.exec(line);
    if (m) levels.push(m[1]);
  }
  return levels;
}

function extractInlineCodeSpans(sectionText: string): string[] {
  const withoutCode = sectionText.replace(FENCED_CODE_BLOCK_RE, '');
  const spans: string[] = [];
  let m: RegExpExecArray | null;
  const re = /`([^`\n]+)`/g;
  while ((m = re.exec(withoutCode)) !== null) {
    spans.push(m[1].trim());
  }
  return spans;
}

function extractNumericConstraints(sectionText: string): string[] {
  const withoutCode = sectionText.replace(FENCED_CODE_BLOCK_RE, '');
  return withoutCode.match(/\b\d+(?:\.\d+)?(?:\s?(?:%|ms|s|kb|mb|gb|b|px|x))?\b/gi) || [];
}

export function hasBilingualSectionParity(enSection: string, idSection: string): boolean {
  const enTrim = String(enSection || '').trim();
  const idTrim = String(idSection || '').trim();
  if (!enTrim || !idTrim) return false;

  const enBody = enTrim.replace(/^##\s+English\s*/i, '').trim();
  const idBody = idTrim.replace(/^##\s+(?:Bahasa\s+Indonesia|Indonesian)\s*/i, '').trim();
  if (!enBody || !idBody) return false;

  const ratio = idBody.length / Math.max(1, enBody.length);
  if (ratio < 0.45 || ratio > 2.2) return false;

  const enBlocks = extractFencedBlocks(enBody);
  const idBlocks = extractFencedBlocks(idBody);
  if (enBlocks.length !== idBlocks.length) return false;
  for (let i = 0; i < enBlocks.length; i++) {
    if (enBlocks[i] !== idBlocks[i]) return false;
  }

  const enHeadings = extractSubheadingLevels(enBody);
  const idHeadings = extractSubheadingLevels(idBody);
  if (enHeadings.length !== idHeadings.length) return false;
  for (let i = 0; i < enHeadings.length; i++) {
    if (enHeadings[i] !== idHeadings[i]) return false;
  }

  const enSpans = extractInlineCodeSpans(enBody);
  const idSpanSet = new Set(extractInlineCodeSpans(idBody));
  for (const span of enSpans) {
    if (!idSpanSet.has(span) && !idBody.includes(span)) return false;
  }

  const enNums = new Set(extractNumericConstraints(enBody).map((n) => n.toLowerCase().replace(/\s+/g, '')));
  const idNumSet = new Set(extractNumericConstraints(idBody).map((n) => n.toLowerCase().replace(/\s+/g, '')));
  for (const numTok of enNums) {
    if (!idNumSet.has(numTok)) return false;
  }

  return true;
}

export function selectBilingualSkillSection(
  content: string,
  targetLang: SupportedTaskLanguage = 'en'
): BilingualSkillSelectionResult {
  const origBytes = content && typeof content === 'string' ? Buffer.byteLength(content, 'utf8') : 0;
  const fallback = (
    selected_language: SupportedTaskLanguage,
    has_bilingual_split: boolean,
    parity_passed: boolean,
    translation_status: TranslationValidationStatus,
    outContent: string,
    reason?: string
  ): BilingualSkillSelectionResult => ({
    content: outContent, selected_language, has_bilingual_split, parity_passed, translation_status,
    pruned_bytes: Math.max(0, origBytes - Buffer.byteLength(outContent, 'utf8')),
    ...(reason ? { reason } : {})
  });
  if (!content || typeof content !== 'string') return fallback('en', false, true, 'canonical_en', '');
  const parts = splitMarkdownBilingualSections(content);
  if (!parts.hasSplit) return fallback('en', false, true, 'canonical_en', content);
  const joinParts = (body: string): string => `${[parts.preamble, body, parts.trailing].filter(Boolean).join('\n\n').trimEnd()}\n`;
  if (targetLang === 'id') {
    if (parts.enSection && parts.idSection && hasBilingualSectionParity(parts.enSection, parts.idSection)) {
      return fallback('id', true, true, 'validated_translation', joinParts(parts.idSection));
    }
    if (!parts.enSection && parts.idSection) return fallback('id', true, true, 'validated_translation', joinParts(parts.idSection));
    return fallback('en', true, false, 'fallback_en_canonical', joinParts(parts.enSection || parts.idSection), 'Indonesian translation failed parity check; served canonical English section');
  }
  if (parts.enSection) return fallback('en', true, true, 'canonical_en', joinParts(parts.enSection));
  return fallback('en', true, false, 'fallback_en_canonical', content, 'Missing canonical English section in bilingual document');
}

function applyTermRules(
  rules: ReadonlyArray<[RegExp, string]>,
  original: string,
  srcText: string,
  added: string[]
): string {
  let out = srcText;
  for (const [re, replacement] of rules) {
    re.lastIndex = 0;
    if (!re.test(original)) continue;
    re.lastIndex = 0;
    out = out.replace(re, replacement);
    for (const term of replacement.split(/\s+/)) {
      if (term && !added.includes(term)) added.push(term);
    }
    re.lastIndex = 0;
  }
  return out;
}

export function expandBilingualSkillQuery(query: string): BilingualQueryExpansion {
  const original = String(query || '').trim();
  if (!original) {
    return { original_query: '', expanded_query: '', translated_only_query: '', bilingual_terms_added: [] };
  }
  const added: string[] = [];
  const translated = applyTermRules(ID_TO_EN_TECH_TERMS, original, original, added);
  const secondaryTranslated = added.length === 0 ? applyTermRules(EN_TO_ID_TECH_TERMS, original, original, added) : original;

  const baseTokens = new Set(original.toLowerCase().split(/\s+/).filter(Boolean));
  const extraTokens = added.filter((t) => !baseTokens.has(t.toLowerCase()));
  const expanded = extraTokens.length > 0 ? `${original} ${extraTokens.join(' ')}` : original;
  const translatedOnly = translated !== original
    ? translated.replace(/\b(?:dan|atau|untuk|dengan|di|ke|pada|yang|cara|membuat|membangun)\b/gi, ' ').replace(/\s+/g, ' ').trim()
    : (secondaryTranslated !== original ? secondaryTranslated : '');

  return {
    original_query: original,
    expanded_query: expanded,
    translated_only_query: translatedOnly,
    bilingual_terms_added: extraTokens
  };
}

export function extractStatusLanguageMetadata(
  status?: { language_contract?: unknown; original_prompt?: unknown; original_prompt_hash?: unknown } | null,
  contextLabel = 'status'
): { contract: TaskLanguageContract; anchor: string } | null {
  if (!status || typeof status !== 'object') return null;
  const rawContract = status.language_contract;
  if (rawContract === undefined || rawContract === null) {
    if (typeof status.original_prompt_hash === 'string' && SHA256_HEX_RE.test(status.original_prompt_hash)) {
      throw new Error(`[${contextLabel}] original_prompt_hash is present without language_contract`);
    }
    return null;
  }
  const rawPrompt = typeof status.original_prompt === 'string' ? status.original_prompt : undefined;
  const contract = assertValidTaskLanguageContract(rawContract, rawPrompt, contextLabel);
  if (
    typeof status.original_prompt_hash === 'string' &&
    status.original_prompt_hash &&
    status.original_prompt_hash !== contract.original_prompt_hash
  ) {
    throw new Error(`[${contextLabel}] status.original_prompt_hash mismatch against contract`);
  }
  return {
    contract,
    anchor: formatLanguageContractAnchor(contract)
  };
}
