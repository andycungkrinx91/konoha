'use strict';

/**
 * 4-framework uniform renderer for validated Konoha Generative UI streams.
 * Emits bespoke Next.js 16.3, SvelteKit, Nuxt 4.3, and Angular 20+ Signals
 * outputs backed by Phosphor icons and Konoha's glassmorphic design tokens.
 */

import type { KuiComponentNode } from './schema';
import {
  buildGenerativeUiThemeTokens,
  PHOSPHOR_ICON_SPECS,
  type GenerativeUiThemeTokens,
  type KuiIconName
} from './tokens';
import {
  buildKuiTree,
  collectUsedIcons,
  escapeStyleTagContent,
  normalizeSafeTheme,
  renderHtmlPreviewDocument,
  sanitizeKuiNodeUrls,
  type KuiTreeItem
} from './renderer_html';

export const GENERATIVE_UI_TARGETS = ['nextjs', 'sveltekit', 'nuxt', 'angular'] as const;
export type GenerativeUiTarget = (typeof GENERATIVE_UI_TARGETS)[number];

const TARGET_ALIAS_MAP: Record<string, GenerativeUiTarget> = {
  next: 'nextjs',
  nextjs: 'nextjs',
  react: 'nextjs',
  svelte: 'sveltekit',
  sveltekit: 'sveltekit',
  nuxt: 'nuxt',
  nuxt3: 'nuxt',
  vue: 'nuxt',
  angular: 'angular',
  ng: 'angular'
};

const PHOSPHOR_PACKAGES: Record<GenerativeUiTarget, string> = {
  nextjs: '@phosphor-icons/react',
  sveltekit: '@phosphor-icons/svelte',
  nuxt: '@phosphor-icons/vue',
  angular: '@phosphor-icons/web'
};

const RESERVED_JS_IDENTIFIERS = new Set([
  'default', 'class', 'function', 'const', 'let', 'var', 'return', 'new', 'delete',
  'typeof', 'void', 'this', 'super', 'import', 'export', 'switch', 'case', 'break',
  'continue', 'do', 'else', 'if', 'for', 'while', 'try', 'catch', 'finally', 'throw',
  'in', 'of', 'instanceof', 'extends', 'implements', 'interface', 'package', 'private',
  'protected', 'public', 'static', 'yield', 'await', 'async', 'enum', 'null', 'true',
  'false', 'with', 'debugger'
]);

const VALID_COMPONENT_NAME_RE = /^[A-Za-z][A-Za-z0-9]*$/;

export interface RenderGenerativeUiOptions {
  target?: string;
  seed?: string;
  theme?: 'dark' | 'light';
  componentName?: string;
  tokens?: GenerativeUiThemeTokens;
}

export interface RenderedGenerativeUi {
  target: GenerativeUiTarget;
  componentName: string;
  iconPackage: string;
  usedIcons: KuiIconName[];
  tokens: GenerativeUiThemeTokens;
  nodes: readonly KuiComponentNode[];
  tree: readonly KuiTreeItem[];
  css: string;
  code: string;
  htmlPreview: string;
}

export function resolveSafeComponentName(componentName?: string): string {
  const candidate = componentName || '';
  if (!VALID_COMPONENT_NAME_RE.test(candidate) || RESERVED_JS_IDENTIFIERS.has(candidate)) {
    return 'KonohaGenerativeView';
  }
  return candidate;
}

export function normalizeGenerativeUiTarget(target?: string): GenerativeUiTarget {
  const raw = target || 'nextjs';
  const key = raw.toLowerCase().replace(/[.\s_-]/g, '');
  const resolved = TARGET_ALIAS_MAP[key];
  if (!resolved) {
    throw new Error(`Unsupported Generative UI target "${raw}". Expected one of: nextjs, sveltekit, nuxt, angular.`);
  }
  return resolved;
}

function serializeNodesSafeForEmbed(tree: readonly KuiTreeItem[]): string {
  return JSON.stringify(tree).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
}

function buildIconBinding(
  icons: readonly KuiIconName[],
  prefix = '',
  indent = '  '
): { importNames: string[]; mapEntries: string } {
  const list = icons.length > 0 ? icons : (['sparkle'] as const);
  const importNames = list.map((k) => `${prefix}${PHOSPHOR_ICON_SPECS[k].componentName}`);
  const mapEntries = list.map((k) => `${indent}'${k}': ${prefix}${PHOSPHOR_ICON_SPECS[k].componentName}`).join(',\n');
  return { importNames, mapEntries };
}

function buildToneExpr(typeExpr: string, propsExpr: string, bracket = false): string {
  const toneAccess = bracket ? `${propsExpr}['tone']` : `${propsExpr}.tone`;
  return `${typeExpr} === 'badge' ? (${toneAccess} || 'neutral') : ${typeExpr} === 'callout' ? (${toneAccess} || 'info') : undefined`;
}

function buildSectionExpr(
  typeExpr: string,
  propsExpr: string,
  prop: 'layout' | 'columns',
  fallback: string,
  bracket = false
): string {
  const propAccess = bracket ? `${propsExpr}['${prop}']` : `${propsExpr}.${prop}`;
  return `${typeExpr} === 'section' ? (${propAccess} || ${fallback}) : undefined`;
}

function buildNextJsComponent(componentName: string, tree: readonly KuiTreeItem[], tokens: GenerativeUiThemeTokens, icons: readonly KuiIconName[]): string {
  const { importNames, mapEntries } = buildIconBinding(icons, '', '  ');
  const dataJson = serializeNodesSafeForEmbed(tree);
  return [
    `'use client';`,
    `import React, { useEffect, useState } from 'react';`,
    `import { AnimatePresence, LayoutGroup, motion, useReducedMotion, useScroll, useSpring, useTransform } from 'motion/react';`,
    `import { ${importNames.join(', ')} } from '@phosphor-icons/react';`,
    ``,
    `type KuiNodeEntry = { id: string; type: string; props: Record<string, any> };`,
    `type KuiSlide = { title: string; subtitle?: string; badge?: string; imageUrl?: string };`,
    `const KUI_ICON_MAP: Record<string, React.ComponentType<{ size?: number; weight?: string }>> = {`,
    mapEntries,
    `};`,
    `const KUI_TREE: ReadonlyArray<{ node: KuiNodeEntry; children: KuiNodeEntry[] }> = ${dataJson};`,
    `const KUI_CSS = ${JSON.stringify(escapeStyleTagContent(tokens.cssStylesheet))};`,
    ``,
    `function renderNodeBody(node: KuiNodeEntry, headingTag: 'h3' | 'h4' = 'h3', slideIdx = 0, onSlide: (idx: number) => void = () => {}, reduceMotion = false) {`,
    `  const p = node.props;`,
    `  const Icon = p.icon ? KUI_ICON_MAP[String(p.icon)] : undefined;`,
    `  const Heading = headingTag;`,
    `  const slides = Array.isArray(p.slides) ? (p.slides as KuiSlide[]) : null;`,
    `  const activeSlide = slides && slides.length > 0 ? slides[((slideIdx % slides.length) + slides.length) % slides.length] : null;`,
    `  const activeIdx = slides && slides.length > 0 ? ((slideIdx % slides.length) + slides.length) % slides.length : 0;`,
    `  return (`,
    `    <>`,
    `      {Icon ? <Icon size={18} weight="duotone" /> : null}`,
    `      {p.eyebrow ? <p className="kui-eyebrow">{p.eyebrow}</p> : null}`,
    `      {p.badge ? <span className="kui-badge">{p.badge}</span> : null}`,
    `      {p.title ? <Heading>{p.title}</Heading> : null}`,
    `      {p.subtitle ? <p>{p.subtitle}</p> : null}`,
    `      {p.summary ? <p>{p.summary}</p> : null}`,
    `      {p.body ? <p>{p.body}</p> : null}`,
    `      {p.label ? <span>{p.label}</span> : null}`,
    `      {p.value ? <strong>{p.value}</strong> : null}`,
    `      {p.delta ? <span className="kui-delta" data-trend={p.trend || 'flat'}>{p.delta}</span> : null}`,
    `      {p.src ? <figure className="kui-media" data-aspect={p.aspect || '16/9'}><img src={p.src} alt={p.alt || ''} loading="lazy" />{p.caption ? <figcaption>{p.caption}</figcaption> : null}</figure> : null}`,
    `      {p.href ? <motion.a whileHover={reduceMotion ? undefined : { y: -2, scale: 1.03 }} whileTap={reduceMotion ? undefined : { scale: 0.97 }} transition={{ type: 'spring', stiffness: 360, damping: 24 }} className="kui-nav-pill" href={p.href}><motion.span layoutId="kui-active-pill" className="kui-nav-pill-active" />{p.ctaLabel || p.label || 'Open'}</motion.a> : null}`,
    `      {!p.href && p.action ? <motion.button whileHover={reduceMotion ? undefined : { y: -2, scale: 1.03 }} whileTap={reduceMotion ? undefined : { scale: 0.97 }} transition={{ type: 'spring', stiffness: 360, damping: 24 }} type="button" className="kui-nav-pill" data-kui-action={p.action}>{p.label || p.ctaLabel || p.action}</motion.button> : null}`,
    `      {p.primaryAction?.href ? <motion.a whileHover={reduceMotion ? undefined : { y: -2, scale: 1.03 }} whileTap={reduceMotion ? undefined : { scale: 0.97 }} className="kui-nav-pill" href={p.primaryAction.href}>{p.primaryAction.label}</motion.a> : null}`,
    `      {slides && activeSlide ? (`,
    `        <div className="kui-slides" aria-roledescription="carousel" tabIndex={0} onKeyDown={(e) => { if (e.key === 'ArrowRight') { e.preventDefault(); onSlide(activeIdx + 1); } else if (e.key === 'ArrowLeft') { e.preventDefault(); onSlide(activeIdx - 1); } }}>`,
    `          <AnimatePresence mode="wait">`,
    `            <motion.div key={activeIdx} initial={reduceMotion ? false : { opacity: 0, x: 24 }} animate={{ opacity: 1, x: 0 }} exit={reduceMotion ? undefined : { opacity: 0, x: -24 }} transition={{ type: 'spring', stiffness: 260, damping: 24 }} className="kui-glass kui-slide">`,
    `              {activeSlide.badge ? <span className="kui-badge">{activeSlide.badge}</span> : null}`,
    `              {activeSlide.imageUrl ? <img src={activeSlide.imageUrl} alt={activeSlide.title} loading="lazy" /> : null}`,
    `              <h4>{activeSlide.title}</h4>{activeSlide.subtitle ? <p>{activeSlide.subtitle}</p> : null}`,
    `            </motion.div>`,
    `          </AnimatePresence>`,
    `          <div className="kui-carousel-controls"><div className="kui-dots" role="tablist">{slides.map((s, si) => <button key={si} type="button" role="tab" aria-selected={si === activeIdx} aria-label={s.title} className="kui-dot" onClick={() => onSlide(si)} />)}</div><div><button type="button" className="kui-ctrl-btn" aria-label="Previous slide" onClick={() => onSlide(activeIdx - 1)}>Prev</button><button type="button" className="kui-ctrl-btn" aria-label="Next slide" onClick={() => onSlide(activeIdx + 1)}>Next</button></div></div>`,
    `        </div>`,
    `      ) : null}`,
    `      {Array.isArray(p.items) ? <ul data-ordered={p.ordered ? 'true' : 'false'}>{p.items.map((it: { title: string; detail?: string; icon?: string; href?: string }, i: number) => { const ItemIcon = it.icon ? KUI_ICON_MAP[String(it.icon)] : undefined; return <li key={i}>{ItemIcon ? <ItemIcon size={18} weight="duotone" /> : null}{it.href ? <a href={it.href}>{it.title}</a> : <span>{it.title}</span>}{it.detail ? <small> — {it.detail}</small> : null}</li>; })}</ul> : null}`,
    `      {Array.isArray(p.columns) ? <table>{p.caption ? <caption>{p.caption}</caption> : null}<thead><tr>{p.columns.map((c: string, i: number) => <th key={i}>{c}</th>)}</tr></thead><tbody>{(p.rows || []).map((r: string[], ri: number) => <tr key={ri}>{r.map((cell, ci) => <td key={ci}>{cell}</td>)}</tr>)}</tbody></table> : null}`,
    `    </>`,
    `  );`,
    `}`,
    ``,
    `export function ${componentName}() {`,
    `  const reduceMotion = Boolean(useReducedMotion());`,
    `  const [slideIdx, setSlideIdx] = useState(0);`,
    `  const { scrollYProgress } = useScroll();`,
    `  const scaleX = useSpring(scrollYProgress, { stiffness: 260, damping: 28 });`,
    `  const heroY = useTransform(scrollYProgress, [0, 1], [0, -24]);`,
    `  useEffect(() => {`,
    `    if (reduceMotion) return;`,
    `    const id = setInterval(() => setSlideIdx((n) => n + 1), 3400);`,
    `    return () => clearInterval(id);`,
    `  }, [reduceMotion]);`,
    `  return (`,
    `    <LayoutGroup>`,
    `      <div className="kui-root" data-theme="${normalizeSafeTheme(tokens.theme)}" data-kui-target="nextjs">`,
    `        <style>{KUI_CSS}</style>`,
    `        <motion.div className="kui-scroll-progress" style={{ scaleX: reduceMotion ? scrollYProgress : scaleX }} aria-hidden="true" />`,
    `        {KUI_TREE.map((item, idx) => (`,
    `          <motion.div`,
    `            key={item.node.id}`,
    `            className={item.node.type === 'hero' ? 'kui-glass kui-hero-stage' : 'kui-glass'}`,
    `            initial={reduceMotion ? false : { opacity: 0, y: 18 }}`,
    `            whileInView={{ opacity: 1, y: 0 }}`,
    `            viewport={{ once: true, amount: 0.15 }}`,
    `            whileHover={reduceMotion || item.node.type === 'hero' || item.node.type === 'section' ? undefined : { y: -3, scale: 1.01 }}`,
    `            whileTap={reduceMotion || item.node.type === 'hero' || item.node.type === 'section' ? undefined : { scale: 0.99 }}`,
    `            style={item.node.type === 'hero' && !reduceMotion ? { y: heroY } : undefined}`,
    `            transition={{ type: 'spring', stiffness: 280, damping: 24, delay: Math.min(idx * 0.05, 0.25) }}`,
    `            data-kui-component={item.node.type}`,
    `            data-tone={${buildToneExpr('item.node.type', 'item.node.props')}}`,
    `            data-layout={${buildSectionExpr('item.node.type', 'item.node.props', 'layout', "'bento'")}}`,
    `            data-columns={${buildSectionExpr('item.node.type', 'item.node.props', 'columns', '3')}}`,
    `          >`,
    `            {renderNodeBody(item.node, 'h3', slideIdx, setSlideIdx, reduceMotion)}`,
    `            {item.children.map((child, cIdx) => (`,
    `              <motion.div`,
    `                key={child.id}`,
    `                className="kui-glass"`,
    `                initial={reduceMotion ? false : { opacity: 0, y: 16 }}`,
    `                whileInView={{ opacity: 1, y: 0 }}`,
    `                viewport={{ once: true }}`,
    `                whileHover={reduceMotion ? undefined : { y: -3, scale: 1.01 }}`,
    `                whileTap={reduceMotion ? undefined : { scale: 0.99 }}`,
    `                transition={{ type: 'spring', stiffness: 280, damping: 24, delay: Math.min(cIdx * 0.05, 0.25) }}`,
    `                data-kui-component={child.type}`,
    `                data-tone={${buildToneExpr('child.type', 'child.props')}}`,
    `              >`,
    `                {renderNodeBody(child, 'h4', slideIdx, setSlideIdx, reduceMotion)}`,
    `              </motion.div>`,
    `            ))}`,
    `          </motion.div>`,
    `        ))}`,
    `      </div>`,
    `    </LayoutGroup>`,
    `  );`,
    `}`
  ].join('\n');
}

function buildSvelteKitComponent(tree: readonly KuiTreeItem[], tokens: GenerativeUiThemeTokens, icons: readonly KuiIconName[]): string {
  const { importNames, mapEntries } = buildIconBinding(icons, '', '    ');
  const dataJson = serializeNodesSafeForEmbed(tree);
  return [
    `<script lang="ts">`,
    `  import { onDestroy, onMount } from 'svelte';`,
    `  import { Spring } from 'svelte/motion';`,
    `  import { animate, inView, scroll, stagger, spring } from 'motion';`,
    `  import { ${importNames.join(', ')} } from '@phosphor-icons/svelte';`,
    `  type KuiEntry = { id: string; type: string; props: Record<string, any> };`,
    `  const iconMap: Record<string, unknown> = {`,
    mapEntries,
    `  };`,
    `  const kuiTree: Array<{ node: KuiEntry; children: KuiEntry[] }> = ${dataJson};`,
    `  let slideIdx = $state(0);`,
    `  let rootEl: HTMLElement | null = null;`,
    `  let progressEl: HTMLElement | null = null;`,
    `  const tilt = new Spring({ x: 0, y: 0, scale: 1 }, { stiffness: 0.18, damping: 0.72 });`,
    `  let timer: ReturnType<typeof setInterval> | null = null;`,
    `  const cleanups: Array<() => void> = [];`,
    `  function stepSlide(next: number, total: number): void {`,
    `    if (!total) return;`,
    `    slideIdx = ((next % total) + total) % total;`,
    `    if (rootEl && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {`,
    `      const el = rootEl.querySelector<HTMLElement>('.kui-slide');`,
    `      if (el) animate(el, { opacity: [0.4, 1], transform: ['translateX(16px)', 'translateX(0px)'] }, { type: spring, stiffness: 280, damping: 24 });`,
    `    }`,
    `  }`,
    `  onMount(() => {`,
    `    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;`,
    `    if (progressEl) cleanups.push(scroll(animate(progressEl, { transform: ['scaleX(0)', 'scaleX(1)'] })));`,
    `    if (rootEl && !reduced) {`,
    `      cleanups.push(inView(rootEl, () => {`,
    `        const cards = rootEl?.querySelectorAll<HTMLElement>('.kui-glass') || [];`,
    `        if (cards.length) animate(cards, { opacity: [0, 1], transform: ['translateY(16px)', 'translateY(0px)'] }, { type: spring, stiffness: 280, damping: 24, delay: stagger(0.05) });`,
    `      }));`,
    `      timer = setInterval(() => { slideIdx += 1; }, 3400);`,
    `    }`,
    `  });`,
    `  onDestroy(() => { if (timer) clearInterval(timer); for (const stop of cleanups) stop(); });`,
    `</script>`,
    ``,
    `{#snippet renderNodeBody(entry: KuiEntry, isChild = false)}`,
    `  {#if entry.props.icon && iconMap[entry.props.icon]}`,
    `    <svelte:component this={iconMap[entry.props.icon]} size={18} />`,
    `  {/if}`,
    `  {#if entry.props.eyebrow}<p class="kui-eyebrow">{entry.props.eyebrow}</p>{/if}`,
    `  {#if entry.props.badge}<span class="kui-badge">{entry.props.badge}</span>{/if}`,
    `  {#if entry.props.title}{#if isChild}<h4>{entry.props.title}</h4>{:else}<h3>{entry.props.title}</h3>{/if}{/if}`,
    `  {#if entry.props.subtitle}<p>{entry.props.subtitle}</p>{/if}`,
    `  {#if entry.props.summary}<p>{entry.props.summary}</p>{/if}`,
    `  {#if entry.props.body}<p>{entry.props.body}</p>{/if}`,
    `  {#if entry.props.label}<span>{entry.props.label}</span>{/if}`,
    `  {#if entry.props.value}<strong>{entry.props.value}</strong>{/if}`,
    `  {#if entry.props.delta}<span class="kui-delta" data-trend={entry.props.trend || 'flat'}>{entry.props.delta}</span>{/if}`,
    `  {#if entry.props.src}<figure class="kui-media" data-aspect={entry.props.aspect || '16/9'}><img src={entry.props.src} alt={entry.props.alt || ''} loading="lazy" />{#if entry.props.caption}<figcaption>{entry.props.caption}</figcaption>{/if}</figure>{/if}`,
    `  {#if entry.props.href}<a class="kui-nav-pill" href={entry.props.href}><span class="kui-nav-pill-active" aria-hidden="true"></span>{entry.props.ctaLabel || entry.props.label || 'Open'}</a>{/if}`,
    `  {#if !entry.props.href && entry.props.action}<button type="button" class="kui-nav-pill" data-kui-action={entry.props.action}>{entry.props.label || entry.props.ctaLabel || entry.props.action}</button>{/if}`,
    `  {#if entry.props.primaryAction?.href}<a class="kui-nav-pill" href={entry.props.primaryAction.href}>{entry.props.primaryAction.label}</a>{/if}`,
    `  {#if Array.isArray(entry.props.slides) && entry.props.slides.length > 0}`,
    `    {@const total = entry.props.slides.length}`,
    `    {@const currentIdx = ((slideIdx % total) + total) % total}`,
    `    {@const slide = entry.props.slides[currentIdx]}`,
    `    <div class="kui-slides" aria-roledescription="carousel" tabindex="0" onkeydown={(e) => { if (e.key === 'ArrowRight') { e.preventDefault(); stepSlide(currentIdx + 1, total); } else if (e.key === 'ArrowLeft') { e.preventDefault(); stepSlide(currentIdx - 1, total); } }}>`,
    `      <div class="kui-glass kui-slide">`,
    `        {#if slide.badge}<span class="kui-badge">{slide.badge}</span>{/if}`,
    `        {#if slide.imageUrl}<img src={slide.imageUrl} alt={slide.title} loading="lazy" />{/if}`,
    `        <h4>{slide.title}</h4>`,
    `        {#if slide.subtitle}<p>{slide.subtitle}</p>{/if}`,
    `      </div>`,
    `      <div class="kui-carousel-controls"><div class="kui-dots" role="tablist">{#each entry.props.slides as s, si (si)}<button type="button" role="tab" aria-selected={si === currentIdx} aria-label={s.title} class="kui-dot" onclick={() => stepSlide(si, total)}></button>{/each}</div><div><button type="button" class="kui-ctrl-btn" aria-label="Previous slide" onclick={() => stepSlide(currentIdx - 1, total)}>Prev</button><button type="button" class="kui-ctrl-btn" aria-label="Next slide" onclick={() => stepSlide(currentIdx + 1, total)}>Next</button></div></div>`,
    `    </div>`,
    `  {/if}`,
    `  {#if Array.isArray(entry.props.items)}`,
    `    <ul data-ordered={entry.props.ordered ? 'true' : 'false'}>`,
    `      {#each entry.props.items as listItem, li (li)}`,
    `        <li>{#if listItem.icon && iconMap[listItem.icon]}<svelte:component this={iconMap[listItem.icon]} size={18} />{/if}{#if listItem.href}<a href={listItem.href}>{listItem.title}</a>{:else}<span>{listItem.title}</span>{/if}{#if listItem.detail}<small> — {listItem.detail}</small>{/if}</li>`,
    `      {/each}`,
    `    </ul>`,
    `  {/if}`,
    `  {#if Array.isArray(entry.props.columns)}`,
    `    <table>`,
    `      {#if entry.props.caption}<caption>{entry.props.caption}</caption>{/if}`,
    `      <thead><tr>{#each entry.props.columns as col, ci (ci)}<th>{col}</th>{/each}</tr></thead>`,
    `      <tbody>{#each (entry.props.rows || []) as row, ri (ri)}<tr>{#each row as cell, ci (ci)}<td>{cell}</td>{/each}</tr>{/each}</tbody>`,
    `    </table>`,
    `  {/if}`,
    `{/snippet}`,
    ``,
    `<div bind:this={rootEl} class="kui-root" data-theme="${normalizeSafeTheme(tokens.theme)}" data-kui-target="sveltekit">`,
    `  <div bind:this={progressEl} class="kui-scroll-progress" aria-hidden="true"></div>`,
    `  {#each kuiTree as item (item.node.id)}`,
    `    <div`,
    `      class={item.node.type === 'hero' ? 'kui-glass kui-hero-stage' : 'kui-glass'}`,
    `      onpointerenter={() => { tilt.target = { x: 2, y: 2, scale: 1.01 }; }}`,
    `      onpointerleave={() => { tilt.target = { x: 0, y: 0, scale: 1 }; }}`,
    `      style="transform: perspective(1200px) rotateX({tilt.current.x}deg) rotateY({tilt.current.y}deg) scale({tilt.current.scale});"`,
    `      data-kui-component={item.node.type}`,
    `      data-tone={${buildToneExpr('item.node.type', 'item.node.props')}}`,
    `      data-layout={${buildSectionExpr('item.node.type', 'item.node.props', 'layout', "'bento'")}}`,
    `      data-columns={${buildSectionExpr('item.node.type', 'item.node.props', 'columns', '3')}}`,
    `    >`,
    `      {@render renderNodeBody(item.node, false)}`,
    `      {#each item.children as child (child.id)}`,
    `        <div`,
    `          class="kui-glass"`,
    `          data-kui-component={child.type}`,
    `          data-tone={${buildToneExpr('child.type', 'child.props')}}`,
    `        >`,
    `          {@render renderNodeBody(child, true)}`,
    `        </div>`,
    `      {/each}`,
    `    </div>`,
    `  {/each}`,
    `</div>`,
    ``,
    `<style>`,
    escapeStyleTagContent(tokens.cssStylesheet),
    `</style>`
  ].join('\n');
}

function buildVueNodeMarkup(expr: string, headingTag: 'h3' | 'h4'): string[] {
  return [
    `<component :is="iconMap[${expr}.props.icon]" v-if="${expr}.props.icon && iconMap[${expr}.props.icon]" :size="18" />`,
    `<p v-if="${expr}.props.eyebrow" class="kui-eyebrow">{{ ${expr}.props.eyebrow }}</p>`,
    `<span v-if="${expr}.props.badge" class="kui-badge">{{ ${expr}.props.badge }}</span>`,
    `<${headingTag} v-if="${expr}.props.title">{{ ${expr}.props.title }}</${headingTag}>`,
    `<p v-if="${expr}.props.subtitle">{{ ${expr}.props.subtitle }}</p>`,
    `<p v-if="${expr}.props.summary">{{ ${expr}.props.summary }}</p>`,
    `<p v-if="${expr}.props.body">{{ ${expr}.props.body }}</p>`,
    `<span v-if="${expr}.props.label">{{ ${expr}.props.label }}</span>`,
    `<strong v-if="${expr}.props.value">{{ ${expr}.props.value }}</strong>`,
    `<span v-if="${expr}.props.delta" class="kui-delta" :data-trend="${expr}.props.trend || 'flat'">{{ ${expr}.props.delta }}</span>`,
    `<figure v-if="${expr}.props.src" class="kui-media" :data-aspect="${expr}.props.aspect || '16/9'"><img :src="${expr}.props.src" :alt="${expr}.props.alt || ''" loading="lazy" /><figcaption v-if="${expr}.props.caption">{{ ${expr}.props.caption }}</figcaption></figure>`,
    `<Motion as="a" v-if="${expr}.props.href" :while-hover="{ y: -2, scale: 1.03 }" :while-tap="{ scale: 0.97 }" :transition="{ type: 'spring', stiffness: 360, damping: 24 }" class="kui-nav-pill" :href="${expr}.props.href"><span class="kui-nav-pill-active" aria-hidden="true" />{{ ${expr}.props.ctaLabel || ${expr}.props.label || 'Open' }}</Motion>`,
    `<Motion as="button" v-if="!${expr}.props.href && ${expr}.props.action" :while-hover="{ y: -2, scale: 1.03 }" :while-tap="{ scale: 0.97 }" :transition="{ type: 'spring', stiffness: 360, damping: 24 }" type="button" class="kui-nav-pill" :data-kui-action="${expr}.props.action">{{ ${expr}.props.label || ${expr}.props.ctaLabel || ${expr}.props.action }}</Motion>`,
    `<Motion as="a" v-if="${expr}.props.primaryAction?.href" :while-hover="{ y: -2, scale: 1.03 }" :while-tap="{ scale: 0.97 }" class="kui-nav-pill" :href="${expr}.props.primaryAction.href">{{ ${expr}.props.primaryAction.label }}</Motion>`,
    `<div v-if="Array.isArray(${expr}.props.slides) && ${expr}.props.slides.length" class="kui-slides" aria-roledescription="carousel" tabindex="0" @keydown="onCarouselKey($event, ${expr}.props.slides.length)"><AnimatePresence mode="wait"><Motion v-if="${expr}.props.slides[slideIdx % ${expr}.props.slides.length]" :key="slideIdx % ${expr}.props.slides.length" as="div" :initial="reducedMotion ? {} : { opacity: 0, x: 24 }" :animate="{ opacity: 1, x: 0 }" :exit="reducedMotion ? {} : { opacity: 0, x: -24 }" :transition="{ type: spring, stiffness: 260, damping: 24 }" class="kui-glass kui-slide"><span v-if="${expr}.props.slides[slideIdx % ${expr}.props.slides.length].badge" class="kui-badge">{{ ${expr}.props.slides[slideIdx % ${expr}.props.slides.length].badge }}</span><img v-if="${expr}.props.slides[slideIdx % ${expr}.props.slides.length].imageUrl" :src="${expr}.props.slides[slideIdx % ${expr}.props.slides.length].imageUrl" :alt="${expr}.props.slides[slideIdx % ${expr}.props.slides.length].title" loading="lazy" /><h4>{{ ${expr}.props.slides[slideIdx % ${expr}.props.slides.length].title }}</h4><p v-if="${expr}.props.slides[slideIdx % ${expr}.props.slides.length].subtitle">{{ ${expr}.props.slides[slideIdx % ${expr}.props.slides.length].subtitle }}</p></Motion></AnimatePresence><div class="kui-carousel-controls"><div class="kui-dots" role="tablist"><button v-for="(s, si) in ${expr}.props.slides" :key="si" type="button" role="tab" :aria-selected="si === (slideIdx % ${expr}.props.slides.length)" :aria-label="s.title" class="kui-dot" @click="goSlide(si, ${expr}.props.slides.length)" /></div><div><button type="button" class="kui-ctrl-btn" aria-label="Previous slide" @click="goSlide(slideIdx - 1, ${expr}.props.slides.length)">Prev</button><button type="button" class="kui-ctrl-btn" aria-label="Next slide" @click="goSlide(slideIdx + 1, ${expr}.props.slides.length)">Next</button></div></div></div>`,
    `<ul v-if="Array.isArray(${expr}.props.items)" :data-ordered="${expr}.props.ordered ? 'true' : 'false'"><li v-for="(listItem, li) in ${expr}.props.items" :key="li"><component :is="iconMap[listItem.icon]" v-if="listItem.icon && iconMap[listItem.icon]" :size="18" /><a v-if="listItem.href" :href="listItem.href">{{ listItem.title }}</a><span v-else>{{ listItem.title }}</span><small v-if="listItem.detail"> — {{ listItem.detail }}</small></li></ul>`,
    `<table v-if="Array.isArray(${expr}.props.columns)"><caption v-if="${expr}.props.caption">{{ ${expr}.props.caption }}</caption><thead><tr><th v-for="(col, ci) in ${expr}.props.columns" :key="ci">{{ col }}</th></tr></thead><tbody><tr v-for="(row, ri) in (${expr}.props.rows || [])" :key="ri"><td v-for="(cell, ci) in row" :key="ci">{{ cell }}</td></tr></tbody></table>`
  ];
}

function buildNuxtComponent(tree: readonly KuiTreeItem[], tokens: GenerativeUiThemeTokens, icons: readonly KuiIconName[]): string {
  const { importNames, mapEntries } = buildIconBinding(icons, 'Ph', '  ');
  const dataJson = serializeNodesSafeForEmbed(tree);
  const rootBody = buildVueNodeMarkup('item.node', 'h3').map((l) => `      ${l}`);
  const childBody = buildVueNodeMarkup('child', 'h4').map((l) => `        ${l}`);
  return [
    `<script setup lang="ts">`,
    `import { onBeforeUnmount, onMounted, ref } from 'vue';`,
    `import { Motion, AnimatePresence, useScroll, useSpring, useTransform } from 'motion-v';`,
    `import { animate, inView, scroll, stagger, spring } from 'motion';`,
    `import { ${importNames.join(', ')} } from '@phosphor-icons/vue';`,
    `type KuiEntry = { id: string; type: string; props: Record<string, any> };`,
    `const iconMap: Record<string, unknown> = {`,
    mapEntries,
    `};`,
    `const kuiTree: Array<{ node: KuiEntry; children: KuiEntry[] }> = ${dataJson};`,
    `const slideIdx = ref(0);`,
    `const reducedMotion = ref(false);`,
    `const { scrollYProgress } = useScroll();`,
    `const scaleX = useSpring(scrollYProgress, { stiffness: 260, damping: 28 });`,
    `const heroY = useTransform(scrollYProgress, [0, 1], [0, -24]);`,
    `let timer: ReturnType<typeof setInterval> | null = null;`,
    `function goSlide(next: number, total: number): void { if (total) slideIdx.value = ((next % total) + total) % total; }`,
    `function onCarouselKey(e: KeyboardEvent, total: number): void { if (e.key === 'ArrowRight') { e.preventDefault(); goSlide(slideIdx.value + 1, total); } else if (e.key === 'ArrowLeft') { e.preventDefault(); goSlide(slideIdx.value - 1, total); } }`,
    `onMounted(() => {`,
    `  reducedMotion.value = window.matchMedia('(prefers-reduced-motion: reduce)').matches;`,
    `  if (!reducedMotion.value) timer = setInterval(() => { slideIdx.value += 1; }, 3400);`,
    `  void inView; void scroll; void animate;`,
    `});`,
    `onBeforeUnmount(() => { if (timer) clearInterval(timer); });`,
    `</script>`,
    ``,
    `<template>`,
    `  <div class="kui-root" data-theme="${normalizeSafeTheme(tokens.theme)}" data-kui-target="nuxt">`,
    `    <Motion as="div" class="kui-scroll-progress" :style="{ scaleX: reducedMotion ? scrollYProgress : scaleX }" aria-hidden="true" />`,
    `    <Motion`,
    `      v-for="(item, idx) in kuiTree"`,
    `      :key="item.node.id"`,
    `      as="div"`,
    `      :initial="reducedMotion ? {} : { opacity: 0, y: 18 }"`,
    `      :while-in-view="{ opacity: 1, y: 0 }"`,
    `      :while-hover="reducedMotion || item.node.type === 'hero' || item.node.type === 'section' ? {} : { y: -3, scale: 1.01 }"`,
    `      :while-tap="reducedMotion || item.node.type === 'hero' || item.node.type === 'section' ? {} : { scale: 0.99 }"`,
    `      :transition="{ type: spring, stiffness: 280, damping: 24, delay: stagger(0.05) }"`,
    `      :style="item.node.type === 'hero' && !reducedMotion ? { y: heroY } : {}"`,
    `      :class="item.node.type === 'hero' ? 'kui-glass kui-hero-stage' : 'kui-glass'"`,
    `      :data-kui-component="item.node.type"`,
    `      :data-tone="${buildToneExpr('item.node.type', 'item.node.props')}"`,
    `      :data-layout="${buildSectionExpr('item.node.type', 'item.node.props', 'layout', "'bento'")}"`,
    `      :data-columns="${buildSectionExpr('item.node.type', 'item.node.props', 'columns', '3')}"`,
    `    >`,
    ...rootBody,
    `      <Motion`,
    `        v-for="child in item.children"`,
    `        :key="child.id"`,
    `        as="div"`,
    `        :initial="reducedMotion ? {} : { opacity: 0, y: 16 }"`,
    `        :while-in-view="{ opacity: 1, y: 0 }"`,
    `        :while-hover="reducedMotion ? {} : { y: -3, scale: 1.01 }"`,
    `        :while-tap="reducedMotion ? {} : { scale: 0.99 }"`,
    `        :transition="{ type: spring, stiffness: 280, damping: 24 }"`,
    `        class="kui-glass"`,
    `        :data-kui-component="child.type"`,
    `        :data-tone="${buildToneExpr('child.type', 'child.props')}"`,
    `      >`,
    ...childBody,
    `      </Motion>`,
    `    </Motion>`,
    `  </div>`,
    `</template>`,
    ``,
    `<style scoped>`,
    escapeStyleTagContent(tokens.cssStylesheet),
    `</style>`
  ].join('\n');
}

function buildAngularNodeMarkup(expr: string, headingTag: 'h3' | 'h4'): string[] {
  return [
    `@if (${expr}.props['icon']) { <i [class]="iconClassMap[${expr}.props['icon']] || 'ph ph-sparkle'" aria-hidden="true"></i> }`,
    `@if (${expr}.props['eyebrow']) { <p class="kui-eyebrow">{{ ${expr}.props['eyebrow'] }}</p> }`,
    `@if (${expr}.props['badge']) { <span class="kui-badge">{{ ${expr}.props['badge'] }}</span> }`,
    `@if (${expr}.props['title']) { <${headingTag}>{{ ${expr}.props['title'] }}</${headingTag}> }`,
    `@if (${expr}.props['subtitle']) { <p>{{ ${expr}.props['subtitle'] }}</p> }`,
    `@if (${expr}.props['summary']) { <p>{{ ${expr}.props['summary'] }}</p> }`,
    `@if (${expr}.props['body']) { <p>{{ ${expr}.props['body'] }}</p> }`,
    `@if (${expr}.props['label']) { <span>{{ ${expr}.props['label'] }}</span> }`,
    `@if (${expr}.props['value']) { <strong>{{ ${expr}.props['value'] }}</strong> }`,
    `@if (${expr}.props['delta']) { <span class="kui-delta" [attr.data-trend]="${expr}.props['trend'] || 'flat'">{{ ${expr}.props['delta'] }}</span> }`,
    `@if (${expr}.props['src']) { <figure class="kui-media" [attr.data-aspect]="${expr}.props['aspect'] || '16/9'"><img [src]="${expr}.props['src']" [alt]="${expr}.props['alt'] || ''" loading="lazy" />@if (${expr}.props['caption']) { <figcaption>{{ ${expr}.props['caption'] }}</figcaption> }</figure> }`,
    `@if (${expr}.props['href']) { <a class="kui-nav-pill" [href]="${expr}.props['href']" (pointerenter)="onPillHover($event, true)" (pointerleave)="onPillHover($event, false)"><span class="kui-nav-pill-active" aria-hidden="true"></span>{{ ${expr}.props['ctaLabel'] || ${expr}.props['label'] || 'Open' }}</a> }`,
    `@if (!${expr}.props['href'] && ${expr}.props['action']) { <button type="button" class="kui-nav-pill" [attr.data-kui-action]="${expr}.props['action']" (pointerenter)="onPillHover($event, true)" (pointerleave)="onPillHover($event, false)">{{ ${expr}.props['label'] || ${expr}.props['ctaLabel'] || ${expr}.props['action'] }}</button> }`,
    `@if (${expr}.props['primaryAction']?.href) { <a class="kui-nav-pill" [href]="${expr}.props['primaryAction'].href">{{ ${expr}.props['primaryAction'].label }}</a> }`,
    `@if (${expr}.props['slides']?.length) { <div class="kui-slides" aria-roledescription="carousel" tabindex="0" (keydown)="onCarouselKey($event, ${expr}.props['slides'].length)">@if (${expr}.props['slides'][slideIdx() % ${expr}.props['slides'].length]; as slide) { <div #slideStage class="kui-glass kui-slide">@if (slide.badge) { <span class="kui-badge">{{ slide.badge }}</span> }@if (slide.imageUrl) { <img [src]="slide.imageUrl" [alt]="slide.title" loading="lazy" /> }<h4>{{ slide.title }}</h4>@if (slide.subtitle) { <p>{{ slide.subtitle }}</p> }</div> }<div class="kui-carousel-controls"><div class="kui-dots" role="tablist">@for (s of ${expr}.props['slides']; track $index) { <button type="button" role="tab" [attr.aria-selected]="$index === (slideIdx() % ${expr}.props['slides'].length)" [attr.aria-label]="s.title" class="kui-dot" (click)="goSlide($index, ${expr}.props['slides'].length)"></button> }</div><div><button type="button" class="kui-ctrl-btn" aria-label="Previous slide" (click)="goSlide(slideIdx() - 1, ${expr}.props['slides'].length)">Prev</button><button type="button" class="kui-ctrl-btn" aria-label="Next slide" (click)="goSlide(slideIdx() + 1, ${expr}.props['slides'].length)">Next</button></div></div></div> }`,
    `@if (${expr}.props['items']) { <ul [attr.data-ordered]="${expr}.props['ordered'] ? 'true' : 'false'">@for (listItem of ${expr}.props['items']; track $index) { <li>@if (listItem.icon) { <i [class]="iconClassMap[listItem.icon] || 'ph ph-sparkle'" aria-hidden="true"></i> }@if (listItem.href) { <a [href]="listItem.href">{{ listItem.title }}</a> } @else { <span>{{ listItem.title }}</span> }@if (listItem.detail) { <small> — {{ listItem.detail }}</small> }</li> }</ul> }`,
    `@if (${expr}.props['columns']) { <table>@if (${expr}.props['caption']) { <caption>{{ ${expr}.props['caption'] }}</caption> }<thead><tr>@for (col of ${expr}.props['columns']; track $index) { <th>{{ col }}</th> }</tr></thead><tbody>@for (row of (${expr}.props['rows'] || []); track $index) { <tr>@for (cell of row; track $index) { <td>{{ cell }}</td> }</tr> }</tbody></table> }`
  ];
}

function buildAngularComponent(
  componentName: string,
  tree: readonly KuiTreeItem[],
  tokens: GenerativeUiThemeTokens,
  icons: readonly KuiIconName[]
): string {
  const iconClassEntries = (icons.length > 0 ? icons : (['sparkle'] as const))
    .map((k) => `    '${k}': '${PHOSPHOR_ICON_SPECS[k].webClass}'`)
    .join(',\n');
  const dataJson = serializeNodesSafeForEmbed(tree);
  const rootBody = buildAngularNodeMarkup('item.node', 'h3').map((l) => `          ${l}`);
  const childBody = buildAngularNodeMarkup('child', 'h4').map((l) => `              ${l}`);
  return [
    `import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, inject, signal, viewChild } from '@angular/core';`,
    `import { animate, inView, scroll, stagger, spring } from 'motion';`,
    `import '@phosphor-icons/web/regular';`,
    ``,
    `type KuiEntry = { id: string; type: string; props: Record<string, any> };`,
    `type KuiRenderEntry = { node: KuiEntry; children: KuiEntry[] };`,
    ``,
    `@Component({`,
    `  selector: 'kui-generative-view',`,
    `  standalone: true,`,
    `  changeDetection: ChangeDetectionStrategy.OnPush,`,
    `  template: \``,
    `    <div #kuiRoot class="kui-root" data-theme="${normalizeSafeTheme(tokens.theme)}" data-kui-target="angular">`,
    `      <div #progressBar class="kui-scroll-progress" aria-hidden="true"></div>`,
    `      @for (item of tree(); track item.node.id) {`,
    `        <div [class]="item.node.type === 'hero' ? 'kui-glass kui-hero-stage' : 'kui-glass'" (pointerenter)="onCardHover($event, true)" (pointerleave)="onCardHover($event, false)" [attr.data-kui-component]="item.node.type" [attr.data-tone]="${buildToneExpr('item.node.type', 'item.node.props', true)}" [attr.data-layout]="${buildSectionExpr('item.node.type', 'item.node.props', 'layout', "'bento'", true)}" [attr.data-columns]="${buildSectionExpr('item.node.type', 'item.node.props', 'columns', '3', true)}">`,
    ...rootBody,
    `          @for (child of item.children; track child.id) {`,
    `            <div class="kui-glass" (pointerenter)="onCardHover($event, true)" (pointerleave)="onCardHover($event, false)" [attr.data-kui-component]="child.type" [attr.data-tone]="${buildToneExpr('child.type', 'child.props', true)}">`,
    ...childBody,
    `            </div>`,
    `          }`,
    `        </div>`,
    `      }`,
    `    </div>`,
    `  \`,`,
    `  styles: [${JSON.stringify(escapeStyleTagContent(tokens.cssStylesheet))}]`,
    `})`,
    `export class ${componentName}Component {`,
    `  readonly iconClassMap: Record<string, string> = {`,
    iconClassEntries,
    `  };`,
    `  readonly tree = signal<KuiRenderEntry[]>(${dataJson});`,
    `  readonly slideIdx = signal(0);`,
    `  private readonly rootRef = viewChild<ElementRef<HTMLElement>>('kuiRoot');`,
    `  private readonly progressRef = viewChild<ElementRef<HTMLElement>>('progressBar');`,
    `  private readonly slideStageRef = viewChild<ElementRef<HTMLElement>>('slideStage');`,
    `  private readonly destroyRef = inject(DestroyRef);`,
    `  constructor() {`,
    `    afterNextRender(() => {`,
    `      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;`,
    `      const stops: Array<() => void> = [];`,
    `      const barEl = this.progressRef()?.nativeElement;`,
    `      if (barEl) stops.push(scroll(animate(barEl, { transform: ['scaleX(0)', 'scaleX(1)'] })));`,
    `      const host = this.rootRef()?.nativeElement;`,
    `      if (host && !reduced) {`,
    `        stops.push(inView(host, () => {`,
    `          const cards = host.querySelectorAll<HTMLElement>('.kui-glass');`,
    `          if (cards.length) animate(cards, { opacity: [0, 1], transform: ['translateY(16px)', 'translateY(0px)'] }, { type: spring, stiffness: 280, damping: 24, delay: stagger(0.05) });`,
    `        }));`,
    `        const timer = setInterval(() => this.slideIdx.update((n) => n + 1), 3400);`,
    `        stops.push(() => clearInterval(timer));`,
    `      }`,
    `      this.destroyRef.onDestroy(() => { for (const fn of stops) fn(); });`,
    `    });`,
    `  }`,
    `  goSlide(next: number, total: number): void {`,
    `    if (!total) return;`,
    `    this.slideIdx.set(((next % total) + total) % total);`,
    `    const el = this.slideStageRef()?.nativeElement;`,
    `    if (el && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) animate(el, { opacity: [0.4, 1], transform: ['translateX(16px)', 'translateX(0px)'] }, { type: spring, stiffness: 280, damping: 24 });`,
    `  }`,
    `  onCarouselKey(ev: KeyboardEvent, total: number): void {`,
    `    if (ev.key === 'ArrowRight') { ev.preventDefault(); this.goSlide(this.slideIdx() + 1, total); }`,
    `    else if (ev.key === 'ArrowLeft') { ev.preventDefault(); this.goSlide(this.slideIdx() - 1, total); }`,
    `  }`,
    `  onCardHover(ev: PointerEvent, entering: boolean): void {`,
    `    const el = ev.currentTarget as HTMLElement | null;`,
    `    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;`,
    `    animate(el, { transform: entering ? 'translateY(-3px) scale(1.01)' : 'translateY(0px) scale(1)' }, { type: spring, stiffness: 320, damping: 24 });`,
    `  }`,
    `  onPillHover(ev: PointerEvent, entering: boolean): void {`,
    `    const el = ev.currentTarget as HTMLElement | null;`,
    `    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;`,
    `    animate(el, { transform: entering ? 'translateY(-2px) scale(1.03)' : 'translateY(0px) scale(1)' }, { type: spring, stiffness: 360, damping: 24 });`,
    `  }`,
    `}`
  ].join('\n');
}

export function renderGenerativeUi(
  nodes: readonly KuiComponentNode[],
  options: RenderGenerativeUiOptions = {}
): RenderedGenerativeUi {
  const target = normalizeGenerativeUiTarget(options.target);
  const cleanComponentName = resolveSafeComponentName(options.componentName);
  const tokens = options.tokens ?? buildGenerativeUiThemeTokens(options.seed || 'konoha-runtime-ui', options.theme || 'dark');
  const sanitizedNodes = nodes.map(sanitizeKuiNodeUrls);
  const tree = buildKuiTree(sanitizedNodes);
  const usedIcons = collectUsedIcons(sanitizedNodes);
  const htmlPreview = renderHtmlPreviewDocument(tree, tokens, target);

  let code: string;
  switch (target) {
    case 'nextjs':
      code = buildNextJsComponent(cleanComponentName, tree, tokens, usedIcons);
      break;
    case 'sveltekit':
      code = buildSvelteKitComponent(tree, tokens, usedIcons);
      break;
    case 'nuxt':
      code = buildNuxtComponent(tree, tokens, usedIcons);
      break;
    case 'angular':
      code = buildAngularComponent(cleanComponentName, tree, tokens, usedIcons);
      break;
  }

  return {
    target,
    componentName: cleanComponentName,
    iconPackage: PHOSPHOR_PACKAGES[target],
    usedIcons,
    tokens,
    nodes: sanitizedNodes,
    tree,
    css: tokens.cssStylesheet,
    code,
    htmlPreview
  };
}

export function renderGenerativeUiForAllTargets(
  nodes: readonly KuiComponentNode[],
  options: Omit<RenderGenerativeUiOptions, 'target'> = {}
): Record<GenerativeUiTarget, RenderedGenerativeUi> {
  return {
    nextjs: renderGenerativeUi(nodes, { ...options, target: 'nextjs' }),
    sveltekit: renderGenerativeUi(nodes, { ...options, target: 'sveltekit' }),
    nuxt: renderGenerativeUi(nodes, { ...options, target: 'nuxt' }),
    angular: renderGenerativeUi(nodes, { ...options, target: 'angular' })
  };
}
