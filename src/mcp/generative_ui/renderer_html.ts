'use strict';

/**
 * Escaped HTML preview & tree resolution helpers for Konoha Generative UI.
 * Never renders unvalidated nodes or raw HTML.
 */

import { validateSafeUrl, type KuiComponentNode, type UrlKind } from './schema';
import { PHOSPHOR_ICON_SPECS, type KuiIconName, type GenerativeUiThemeTokens } from './tokens';

export interface KuiTreeItem {
  node: KuiComponentNode;
  children: KuiComponentNode[];
}

export function escapeStyleTagContent(css: string): string {
  return css.replace(/<\/style/gi, '<\\/style');
}

export function normalizeSafeTheme(theme: unknown): 'dark' | 'light' {
  return theme === 'light' ? 'light' : 'dark';
}

export function sanitizeKuiUrl(rawUrl: string | undefined, kind: UrlKind): string | undefined {
  if (typeof rawUrl !== 'string') return undefined;
  const check = validateSafeUrl(rawUrl, kind);
  return check.ok ? check.url : undefined;
}

export function sanitizeKuiNodeUrls(node: KuiComponentNode): KuiComponentNode {
  switch (node.type) {
    case 'hero': {
      const { primaryAction, slides, ...rest } = node.props;
      const safePrimaryHref = primaryAction ? sanitizeKuiUrl(primaryAction.href, 'link') : undefined;
      const safeSlides = Array.isArray(slides)
        ? slides.map((slide) => {
            const { imageUrl, ...slideRest } = slide;
            const safeImg = sanitizeKuiUrl(imageUrl, 'media');
            return safeImg ? { ...slideRest, imageUrl: safeImg } : slideRest;
          })
        : undefined;
      return {
        ...node,
        props: {
          ...rest,
          ...(safeSlides ? { slides: safeSlides } : {}),
          ...(primaryAction && safePrimaryHref
            ? { primaryAction: { ...primaryAction, href: safePrimaryHref } }
            : {})
        }
      };
    }
    case 'card': {
      const { href, ...rest } = node.props;
      const safeHref = sanitizeKuiUrl(href, 'link');
      return {
        ...node,
        props: safeHref ? { ...rest, href: safeHref } : rest
      };
    }
    case 'media': {
      const safeSrc = sanitizeKuiUrl(node.props.src, 'media');
      return {
        ...node,
        props: {
          ...node.props,
          src: safeSrc ?? ''
        }
      };
    }
    case 'button': {
      const { href, ...rest } = node.props;
      const safeHref = sanitizeKuiUrl(href, 'link');
      return {
        ...node,
        props: safeHref ? { ...rest, href: safeHref } : rest
      };
    }
    case 'list': {
      const safeItems = node.props.items.map((item) => {
        const { href, ...itemRest } = item;
        const safeHref = sanitizeKuiUrl(href, 'link');
        return safeHref ? { ...itemRest, href: safeHref } : itemRest;
      });
      return {
        ...node,
        props: {
          ...node.props,
          items: safeItems
        }
      };
    }
    default:
      return node;
  }
}

export function escapeHtml(input: unknown): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildKuiTree(nodes: readonly KuiComponentNode[]): KuiTreeItem[] {
  const byId = new Map<string, KuiTreeItem>();
  const roots: KuiTreeItem[] = [];
  for (const node of nodes) {
    byId.set(node.id, { node, children: [] });
  }
  for (const node of nodes) {
    if (node.parent && node.parent !== node.id) {
      const parentItem = byId.get(node.parent);
      if (parentItem && parentItem.node.type === 'section') {
        parentItem.children.push(node);
        continue;
      }
    }
    const ownItem = byId.get(node.id);
    if (ownItem) roots.push(ownItem);
  }
  return roots;
}

export function collectUsedIcons(nodes: readonly KuiComponentNode[]): KuiIconName[] {
  const used = new Set<KuiIconName>();
  for (const node of nodes) {
    if ('icon' in node.props && node.props.icon) {
      used.add(node.props.icon);
    }
    if (node.type === 'list') {
      for (const item of node.props.items) {
        if (item.icon) used.add(item.icon);
      }
    }
  }
  return Array.from(used);
}

function renderPhosphorSvg(iconName: KuiIconName | undefined): string {
  if (!iconName) return '';
  const spec = PHOSPHOR_ICON_SPECS[iconName];
  if (!spec) return '';
  return `<svg class="kui-icon ${escapeHtml(spec.webClass)}" width="18" height="18" viewBox="0 0 256 256" fill="none" stroke="currentColor" stroke-width="16" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" data-phosphor-icon="${escapeHtml(spec.key)}"><path d="${escapeHtml(spec.svgPath)}"/></svg>`;
}

function renderBadgeHtml(node: Extract<KuiComponentNode, { type: 'badge' }>): string {
  const tone = escapeHtml(node.props.tone || 'neutral');
  return `<span class="kui-glass kui-badge" data-kui-id="${escapeHtml(node.id)}" data-kui-component="badge" data-tone="${tone}">${renderPhosphorSvg(node.props.icon)}<span>${escapeHtml(node.props.label)}</span></span>`;
}

function renderButtonHtml(node: Extract<KuiComponentNode, { type: 'button' }>): string {
  const variant = escapeHtml(node.props.variant || 'glass');
  const iconHtml = renderPhosphorSvg(node.props.icon);
  const labelHtml = `<span>${escapeHtml(node.props.label)}</span>`;
  const safeHref = sanitizeKuiUrl(node.props.href, 'link');
  if (safeHref) {
    const isExternal = /^https?:/i.test(safeHref);
    const rel = isExternal ? ' rel="noopener noreferrer"' : '';
    return `<a class="kui-glass kui-nav-pill kui-btn" data-kui-id="${escapeHtml(node.id)}" data-kui-component="button" data-variant="${variant}" href="${escapeHtml(safeHref)}"${rel}>${iconHtml}${labelHtml}</a>`;
  }
  return `<button type="button" class="kui-glass kui-nav-pill kui-btn" data-kui-id="${escapeHtml(node.id)}" data-kui-component="button" data-variant="${variant}" data-action="${escapeHtml(node.props.action || '')}">${iconHtml}${labelHtml}</button>`;
}

function renderHeroHtml(node: Extract<KuiComponentNode, { type: 'hero' }>): string {
  const eyebrow = node.props.eyebrow ? `<p class="kui-eyebrow">${escapeHtml(node.props.eyebrow)}</p>` : '';
  const slides = Array.isArray(node.props.slides) && node.props.slides.length > 0
    ? `<div class="kui-slides" aria-roledescription="carousel" aria-label="${escapeHtml(node.props.title)}">${node.props.slides.map((s, idx) => {
        const badge = s.badge ? `<span class="kui-badge">${escapeHtml(s.badge)}</span>` : '';
        const safeImg = sanitizeKuiUrl(s.imageUrl, 'media');
        const img = safeImg ? `<img src="${escapeHtml(safeImg)}" alt="${escapeHtml(s.title)}" loading="lazy" />` : '';
        const sub = s.subtitle ? `<p>${escapeHtml(s.subtitle)}</p>` : '';
        return `<div class="kui-glass kui-slide" data-slide-index="${idx}">${badge}${img}<h3>${escapeHtml(s.title)}</h3>${sub}</div>`;
      }).join('')}</div>`
    : '';
  const safePrimaryHref = node.props.primaryAction ? sanitizeKuiUrl(node.props.primaryAction.href, 'link') : undefined;
  const cta = node.props.primaryAction && safePrimaryHref
    ? `<a class="kui-glass kui-nav-pill" href="${escapeHtml(safePrimaryHref)}">${escapeHtml(node.props.primaryAction.label)}</a>`
    : '';
  return `<header class="kui-glass kui-hero-stage" data-kui-id="${escapeHtml(node.id)}" data-kui-component="hero">${eyebrow}<h1>${escapeHtml(node.props.title)}</h1><p>${escapeHtml(node.props.summary)}</p>${cta}${slides}</header>`;
}

function renderCardHtml(node: Extract<KuiComponentNode, { type: 'card' }>): string {
  const badge = node.props.badge ? `<span class="kui-badge">${escapeHtml(node.props.badge)}</span>` : '';
  const sub = node.props.subtitle ? `<p>${escapeHtml(node.props.subtitle)}</p>` : '';
  const safeHref = sanitizeKuiUrl(node.props.href, 'link');
  const cta = safeHref
    ? `<a class="kui-nav-pill" href="${escapeHtml(safeHref)}">${escapeHtml(node.props.ctaLabel || 'Open')}</a>`
    : '';
  return `<article class="kui-glass kui-card" data-kui-id="${escapeHtml(node.id)}" data-kui-component="card" data-accent="${escapeHtml(node.props.accent || 1)}">${renderPhosphorSvg(node.props.icon)}${badge}<h3>${escapeHtml(node.props.title)}</h3>${sub}${cta}</article>`;
}

function renderMetricHtml(node: Extract<KuiComponentNode, { type: 'metric' }>): string {
  const delta = node.props.delta ? `<span class="kui-delta" data-trend="${escapeHtml(node.props.trend || 'flat')}">${escapeHtml(node.props.delta)}</span>` : '';
  return `<div class="kui-glass kui-metric" data-kui-id="${escapeHtml(node.id)}" data-kui-component="metric" data-accent="${escapeHtml(node.props.accent || 2)}">${renderPhosphorSvg(node.props.icon)}<span class="kui-label">${escapeHtml(node.props.label)}</span><strong>${escapeHtml(node.props.value)}</strong>${delta}</div>`;
}

function renderMediaHtml(node: Extract<KuiComponentNode, { type: 'media' }>): string {
  const safeSrc = sanitizeKuiUrl(node.props.src, 'media');
  if (!safeSrc) return '';
  const caption = node.props.caption ? `<figcaption>${escapeHtml(node.props.caption)}</figcaption>` : '';
  return `<figure class="kui-glass kui-media" data-kui-id="${escapeHtml(node.id)}" data-kui-component="media" data-aspect="${escapeHtml(node.props.aspect || '16/9')}"><img src="${escapeHtml(safeSrc)}" alt="${escapeHtml(node.props.alt)}" loading="lazy" />${caption}</figure>`;
}

function renderListHtml(node: Extract<KuiComponentNode, { type: 'list' }>): string {
  const tag = node.props.ordered ? 'ol' : 'ul';
  const items = node.props.items.map((item) => {
    const safeHref = sanitizeKuiUrl(item.href, 'link');
    const title = safeHref
      ? `<a href="${escapeHtml(safeHref)}">${escapeHtml(item.title)}</a>`
      : `<span>${escapeHtml(item.title)}</span>`;
    const detail = item.detail ? `<small>${escapeHtml(item.detail)}</small>` : '';
    return `<li>${renderPhosphorSvg(item.icon)}${title}${detail}</li>`;
  }).join('');
  return `<${tag} class="kui-glass kui-list" data-kui-id="${escapeHtml(node.id)}" data-kui-component="list">${items}</${tag}>`;
}

function renderTableHtml(node: Extract<KuiComponentNode, { type: 'table' }>): string {
  const caption = node.props.caption ? `<caption>${escapeHtml(node.props.caption)}</caption>` : '';
  const head = `<thead><tr>${node.props.columns.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead>`;
  const body = `<tbody>${node.props.rows.map((r) => `<tr>${r.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('')}</tbody>`;
  return `<div class="kui-glass kui-table-wrap" data-kui-id="${escapeHtml(node.id)}" data-kui-component="table"><table>${caption}${head}${body}</table></div>`;
}

function renderCalloutHtml(node: Extract<KuiComponentNode, { type: 'callout' }>): string {
  const tone = escapeHtml(node.props.tone || 'info');
  return `<aside class="kui-glass kui-callout" data-kui-id="${escapeHtml(node.id)}" data-kui-component="callout" data-tone="${tone}">${renderPhosphorSvg(node.props.icon)}<strong>${escapeHtml(node.props.title)}</strong><p>${escapeHtml(node.props.body)}</p></aside>`;
}

export function renderNodeHtml(node: KuiComponentNode, children: readonly KuiComponentNode[] = []): string {
  switch (node.type) {
    case 'hero': return renderHeroHtml(node);
    case 'card': return renderCardHtml(node);
    case 'metric': return renderMetricHtml(node);
    case 'media': return renderMediaHtml(node);
    case 'badge': return renderBadgeHtml(node);
    case 'button': return renderButtonHtml(node);
    case 'list': return renderListHtml(node);
    case 'table': return renderTableHtml(node);
    case 'callout': return renderCalloutHtml(node);
    case 'section': {
      const heading = node.props.title ? `<h2>${escapeHtml(node.props.title)}</h2>` : '';
      const sub = node.props.subtitle ? `<p>${escapeHtml(node.props.subtitle)}</p>` : '';
      const body = children.map((child) => renderNodeHtml(child)).join('');
      return `<section class="kui-section" data-kui-id="${escapeHtml(node.id)}" data-kui-component="section" data-layout="${escapeHtml(node.props.layout || 'bento')}" data-columns="${escapeHtml(node.props.columns || 3)}">${heading}${sub}<div class="kui-section-grid">${body}</div></section>`;
    }
  }
}

export function renderHtmlPreviewDocument(
  tree: readonly KuiTreeItem[],
  tokens: GenerativeUiThemeTokens,
  target: string
): string {
  const body = tree.map((item) => renderNodeHtml(item.node, item.children)).join('\n');
  return [
    `<div class="kui-root" data-theme="${normalizeSafeTheme(tokens.theme)}" data-kui-target="${escapeHtml(target)}">`,
    `<style>${escapeStyleTagContent(tokens.cssStylesheet)}</style>`,
    body,
    `</div>`
  ].join('\n');
}
