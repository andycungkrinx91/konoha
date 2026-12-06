'use strict';

/**
 * Zod schema validation, XSS/HTML injection denial, and URL scheme allowlisting
 * for Konoha's opt-in runtime Generative UI DSL (`kui-1`).
 */

import { z } from 'zod';
import { KUI_ICON_NAMES } from './tokens';

export const KUI_FORMAT_VERSION = 1 as const;

export const KUI_COMPONENT_TYPES = [
  'hero',
  'section',
  'card',
  'metric',
  'media',
  'badge',
  'button',
  'list',
  'table',
  'callout'
] as const;

export type KuiComponentType = (typeof KUI_COMPONENT_TYPES)[number];

export type KuiRejectionCode =
  | 'MALFORMED_CHUNK'
  | 'UNKNOWN_COMPONENT'
  | 'MALFORMED_PROPS'
  | 'XSS_PAYLOAD'
  | 'DISALLOWED_URL';

export interface KuiValidationIssue {
  path: string;
  message: string;
  code: string;
}

export interface KuiValidationError {
  ok: false;
  code: KuiRejectionCode;
  message: string;
  componentType?: string;
  id?: string;
  line?: number;
  issues: KuiValidationIssue[];
}

const ALLOWED_LINK_SCHEMES = new Set(['https:', 'http:', 'mailto:']);
const ALLOWED_MEDIA_SCHEMES = new Set(['https:', 'http:']);

const ENTITY_MAP: Record<string, string> = {
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
  '&amp;': '&',
  '&colon;': ':'
};

function decodeSecurityInspectionText(raw: string): string {
  let out = raw.replace(/[\u0000-\u001f\u007f]/g, '');
  out = out.replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
    const code = Number.parseInt(hex, 16);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
  out = out.replace(/&#(\d+);?/g, (_, dec) => {
    const code = Number.parseInt(dec, 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
  out = out.replace(/&(?:lt|gt|quot|apos|amp|colon);/gi, (m) => ENTITY_MAP[m.toLowerCase()] || m);
  try {
    out = decodeURIComponent(out);
  } catch {
    /* keep partial text if malformed percent sequence */
  }
  return out.replace(/[\u0000-\u001f\u007f]/g, '');
}

const XSS_TAG_RE = /<\s*\/?\s*(?:[a-z][a-z0-9:-]*|!doctype|!--|\?)/i;
const XSS_EVENT_HANDLER_RE = /(?:^|[\s"'/;`(<])on[a-z]{2,24}\s*=/i;
const XSS_DANGEROUS_EXPR_RE = /(?:\bsrcdoc\s*=|\bexpression\s*\(|\bjavascript\s*:|\bvbscript\s*:|\bdata\s*:\s*text\/html)/i;

export function detectXssVector(value: string): string | null {
  const candidates = [value, decodeSecurityInspectionText(value)];
  for (const candidate of candidates) {
    if (XSS_TAG_RE.test(candidate)) return 'HTML or script tag syntax is disallowed';
    if (XSS_EVENT_HANDLER_RE.test(candidate)) return 'Inline DOM event handler attribute is disallowed';
    if (XSS_DANGEROUS_EXPR_RE.test(candidate)) return 'Executable script/CSS payload is disallowed';
    if (candidate.includes('<!--') || candidate.includes('-->')) return 'HTML comment syntax is disallowed';
  }
  return null;
}

export type UrlKind = 'link' | 'media';

export function validateSafeUrl(rawUrl: string, kind: UrlKind): { ok: true; url: string } | { ok: false; code: 'DISALLOWED_URL' | 'XSS_PAYLOAD'; reason: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, code: 'DISALLOWED_URL', reason: 'URL must not be empty' };
  }
  const normalized = decodeSecurityInspectionText(trimmed).replace(/\s+/g, '');
  if (!normalized || normalized.startsWith('//') || normalized.includes('\\')) {
    return { ok: false, code: 'DISALLOWED_URL', reason: 'Protocol-relative or backslash URLs are disallowed' };
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    return { ok: false, code: 'DISALLOWED_URL', reason: 'Control characters in URL are disallowed' };
  }

  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(normalized);
  if (schemeMatch) {
    const scheme = `${schemeMatch[1].toLowerCase()}:`;
    const allowed = kind === 'link' ? ALLOWED_LINK_SCHEMES : ALLOWED_MEDIA_SCHEMES;
    if (!allowed.has(scheme)) {
      return { ok: false, code: 'DISALLOWED_URL', reason: `URL scheme "${scheme}" is not in the ${kind} allowlist` };
    }
    try {
      const parsed = new URL(trimmed);
      if (!allowed.has(parsed.protocol.toLowerCase())) {
        return { ok: false, code: 'DISALLOWED_URL', reason: `URL protocol "${parsed.protocol}" is disallowed` };
      }
      if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.hostname) {
        return { ok: false, code: 'DISALLOWED_URL', reason: 'HTTP(S) URL must specify a hostname' };
      }
      if (parsed.username || parsed.password) {
        return { ok: false, code: 'DISALLOWED_URL', reason: 'Embedded URL credentials are disallowed' };
      }
    } catch {
      return { ok: false, code: 'DISALLOWED_URL', reason: 'Malformed URL' };
    }
  } else if (kind === 'link') {
    if (!trimmed.startsWith('/') && !trimmed.startsWith('#')) {
      return { ok: false, code: 'DISALLOWED_URL', reason: 'Relative link must start with "/" or "#"' };
    }
  } else if (!trimmed.startsWith('/')) {
    return { ok: false, code: 'DISALLOWED_URL', reason: 'Relative media URL must start with "/"' };
  }

  const xssReason = detectXssVector(trimmed);
  if (xssReason) {
    return { ok: false, code: 'XSS_PAYLOAD', reason: xssReason };
  }
  return { ok: true, url: trimmed };
}

function safeText(maxLen = 400, minLen = 1) {
  return z.string().trim().min(minLen).max(maxLen).superRefine((val, ctx) => {
    const reason = detectXssVector(val);
    if (reason) {
      ctx.addIssue({ code: 'custom', message: `[XSS_PAYLOAD] ${reason}` });
    }
  });
}

function safeUrl(kind: UrlKind) {
  return z.string().trim().min(1).max(2048).superRefine((val, ctx) => {
    const check = validateSafeUrl(val, kind);
    if (!check.ok) {
      ctx.addIssue({ code: 'custom', message: `[${check.code}] ${check.reason}` });
    }
  });
}

const safeIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z][A-Za-z0-9_-]*$/, 'ID must start with a letter and contain only [A-Za-z0-9_-]');

const iconSchema = z.enum(KUI_ICON_NAMES);

const heroSlideSchema = z
  .object({
    title: safeText(120),
    subtitle: safeText(240).optional(),
    badge: safeText(48).optional(),
    imageUrl: safeUrl('media').optional()
  })
  .strict();

const heroPropsSchema = z
  .object({
    eyebrow: safeText(80).optional(),
    title: safeText(160),
    summary: safeText(400),
    slides: z.array(heroSlideSchema).max(8).optional(),
    primaryAction: z
      .object({
        label: safeText(64),
        href: safeUrl('link')
      })
      .strict()
      .optional()
  })
  .strict();

const sectionPropsSchema = z
  .object({
    title: safeText(140).optional(),
    subtitle: safeText(280).optional(),
    layout: z.enum(['stack', 'bento', 'split']).optional(),
    columns: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional()
  })
  .strict();

const cardPropsSchema = z
  .object({
    title: safeText(140),
    subtitle: safeText(320).optional(),
    badge: safeText(48).optional(),
    icon: iconSchema.optional(),
    href: safeUrl('link').optional(),
    ctaLabel: safeText(64).optional(),
    accent: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional()
  })
  .strict();

const metricPropsSchema = z
  .object({
    label: safeText(96),
    value: safeText(64),
    delta: safeText(48).optional(),
    trend: z.enum(['up', 'down', 'flat']).optional(),
    icon: iconSchema.optional(),
    accent: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional()
  })
  .strict();

const mediaPropsSchema = z
  .object({
    src: safeUrl('media'),
    alt: safeText(200),
    caption: safeText(240).optional(),
    aspect: z.enum(['16/9', '4/3', '1/1']).optional()
  })
  .strict();

const badgePropsSchema = z
  .object({
    label: safeText(64),
    tone: z.enum(['neutral', 'accent', 'success', 'warn']).optional(),
    icon: iconSchema.optional()
  })
  .strict();

const buttonPropsSchema = z
  .object({
    label: safeText(64),
    href: safeUrl('link').optional(),
    action: safeText(64).optional(),
    variant: z.enum(['primary', 'glass', 'ghost']).optional(),
    icon: iconSchema.optional()
  })
  .strict()
  .superRefine((val, ctx) => {
    if (!val.href && !val.action) {
      ctx.addIssue({ code: 'custom', path: ['href'], message: 'button requires either href or action' });
    }
  });

const listPropsSchema = z
  .object({
    ordered: z.boolean().optional(),
    items: z
      .array(
        z
          .object({
            title: safeText(140),
            detail: safeText(240).optional(),
            icon: iconSchema.optional(),
            href: safeUrl('link').optional()
          })
          .strict()
      )
      .min(1)
      .max(24)
  })
  .strict();

const tablePropsSchema = z
  .object({
    caption: safeText(160).optional(),
    columns: z.array(safeText(64)).min(1).max(8),
    rows: z.array(z.array(safeText(180)).max(8)).max(50)
  })
  .strict()
  .superRefine((val, ctx) => {
    for (let idx = 0; idx < val.rows.length; idx += 1) {
      if (val.rows[idx].length > val.columns.length) {
        ctx.addIssue({
          code: 'custom',
          path: ['rows', idx],
          message: `Row ${idx} exceeds column count (${val.columns.length})`
        });
      }
    }
  });

const calloutPropsSchema = z
  .object({
    title: safeText(120),
    body: safeText(400),
    tone: z.enum(['info', 'success', 'warn']).optional(),
    icon: iconSchema.optional()
  })
  .strict();

export const COMPONENT_PROP_SCHEMAS = {
  hero: heroPropsSchema,
  section: sectionPropsSchema,
  card: cardPropsSchema,
  metric: metricPropsSchema,
  media: mediaPropsSchema,
  badge: badgePropsSchema,
  button: buttonPropsSchema,
  list: listPropsSchema,
  table: tablePropsSchema,
  callout: calloutPropsSchema
} as const;

export type KuiHeroNode = { v: 1; id: string; parent?: string; type: 'hero'; props: z.infer<typeof heroPropsSchema> };
export type KuiSectionNode = { v: 1; id: string; parent?: string; type: 'section'; props: z.infer<typeof sectionPropsSchema> };
export type KuiCardNode = { v: 1; id: string; parent?: string; type: 'card'; props: z.infer<typeof cardPropsSchema> };
export type KuiMetricNode = { v: 1; id: string; parent?: string; type: 'metric'; props: z.infer<typeof metricPropsSchema> };
export type KuiMediaNode = { v: 1; id: string; parent?: string; type: 'media'; props: z.infer<typeof mediaPropsSchema> };
export type KuiBadgeNode = { v: 1; id: string; parent?: string; type: 'badge'; props: z.infer<typeof badgePropsSchema> };
export type KuiButtonNode = { v: 1; id: string; parent?: string; type: 'button'; props: z.infer<typeof buttonPropsSchema> };
export type KuiListNode = { v: 1; id: string; parent?: string; type: 'list'; props: z.infer<typeof listPropsSchema> };
export type KuiTableNode = { v: 1; id: string; parent?: string; type: 'table'; props: z.infer<typeof tablePropsSchema> };
export type KuiCalloutNode = { v: 1; id: string; parent?: string; type: 'callout'; props: z.infer<typeof calloutPropsSchema> };

export type KuiComponentNode =
  | KuiHeroNode
  | KuiSectionNode
  | KuiCardNode
  | KuiMetricNode
  | KuiMediaNode
  | KuiBadgeNode
  | KuiButtonNode
  | KuiListNode
  | KuiTableNode
  | KuiCalloutNode;

export const metaFrameSchema = z
  .object({
    v: z.literal(KUI_FORMAT_VERSION),
    type: z.literal('meta'),
    title: safeText(120).optional(),
    seed: safeText(64).optional(),
    theme: z.enum(['dark', 'light']).optional()
  })
  .strict();

export const doneFrameSchema = z
  .object({
    v: z.literal(KUI_FORMAT_VERSION),
    type: z.literal('done')
  })
  .strict();

export type KuiMetaFrame = z.infer<typeof metaFrameSchema>;
export type KuiDoneFrame = z.infer<typeof doneFrameSchema>;
export type KuiFrame = KuiMetaFrame | KuiDoneFrame | KuiComponentNode;

const COMPONENT_ENVELOPE_SCHEMA = z
  .object({
    v: z.literal(KUI_FORMAT_VERSION),
    id: safeIdSchema,
    parent: safeIdSchema.optional(),
    type: z.enum(KUI_COMPONENT_TYPES),
    props: z.record(z.string(), z.unknown())
  })
  .strict();

function classifyZodIssues(issues: z.core.$ZodIssue[]): KuiRejectionCode {
  const joined = issues.map((i) => i.message).join(' ');
  if (joined.includes('[DISALLOWED_URL]')) return 'DISALLOWED_URL';
  if (joined.includes('[XSS_PAYLOAD]')) return 'XSS_PAYLOAD';
  return 'MALFORMED_PROPS';
}

function mapZodIssues(issues: z.core.$ZodIssue[]): KuiValidationIssue[] {
  return issues.map((issue) => ({
    path: issue.path.map(String).join('.') || '(root)',
    message: issue.message.replace(/^\[(?:XSS_PAYLOAD|DISALLOWED_URL)\]\s*/, ''),
    code: String(issue.code)
  }));
}

function buildRejectionError(
  code: KuiRejectionCode,
  message: string,
  meta: { componentType?: string; id?: string; line?: number; issues?: KuiValidationIssue[] } = {}
): KuiValidationError {
  return {
    ok: false,
    code,
    message,
    ...(meta.componentType ? { componentType: meta.componentType } : {}),
    ...(meta.id ? { id: meta.id } : {}),
    ...(meta.line !== undefined ? { line: meta.line } : {}),
    issues: meta.issues || [{ path: '(root)', message, code }]
  };
}

export type ValidateFrameResult =
  | { ok: true; frame: KuiFrame }
  | KuiValidationError;

export function validateKuiFrame(raw: unknown, line?: number): ValidateFrameResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return buildRejectionError('MALFORMED_CHUNK', 'Stream frame must be a JSON object', { line });
  }
  const obj = raw as Record<string, unknown>;
  const rawType = typeof obj.type === 'string' ? obj.type : undefined;
  const rawId = typeof obj.id === 'string' ? obj.id : undefined;

  if (rawType === 'meta') {
    const parsed = metaFrameSchema.safeParse(obj);
    if (!parsed.success) {
      const code = classifyZodIssues(parsed.error.issues);
      return buildRejectionError(code, 'Invalid meta frame', { componentType: 'meta', line, issues: mapZodIssues(parsed.error.issues) });
    }
    return { ok: true, frame: parsed.data };
  }

  if (rawType === 'done') {
    const parsed = doneFrameSchema.safeParse(obj);
    if (!parsed.success) {
      return buildRejectionError('MALFORMED_PROPS', 'Invalid done frame', { componentType: 'done', line, issues: mapZodIssues(parsed.error.issues) });
    }
    return { ok: true, frame: parsed.data };
  }

  if (!rawType || !(rawType in COMPONENT_PROP_SCHEMAS)) {
    return buildRejectionError('UNKNOWN_COMPONENT', `Unknown component type: ${String(rawType ?? '(missing)')}`, {
      componentType: rawType,
      id: rawId,
      line,
      issues: [{ path: 'type', message: `Unsupported component "${String(rawType ?? '')}"`, code: 'unknown_component' }]
    });
  }

  const envelope = COMPONENT_ENVELOPE_SCHEMA.safeParse(obj);
  if (!envelope.success) {
    const code = classifyZodIssues(envelope.error.issues);
    return buildRejectionError(code, `Malformed frame envelope for "${rawType}"`, {
      componentType: rawType,
      id: rawId,
      line,
      issues: mapZodIssues(envelope.error.issues)
    });
  }

  const propSchema = COMPONENT_PROP_SCHEMAS[envelope.data.type];
  const propsParsed = propSchema.safeParse(envelope.data.props);
  if (!propsParsed.success) {
    const code = classifyZodIssues(propsParsed.error.issues);
    return buildRejectionError(code, `Rejected props for component "${envelope.data.type}"`, {
      componentType: envelope.data.type,
      id: envelope.data.id,
      line,
      issues: mapZodIssues(propsParsed.error.issues)
    });
  }

  const validated = {
    v: envelope.data.v,
    id: envelope.data.id,
    ...(envelope.data.parent ? { parent: envelope.data.parent } : {}),
    type: envelope.data.type,
    props: propsParsed.data
  } as KuiComponentNode;

  return { ok: true, frame: validated };
}
