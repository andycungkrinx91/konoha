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
  renderHtmlPreviewDocument,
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
    `import React from 'react';`,
    `import { ${importNames.join(', ')} } from '@phosphor-icons/react';`,
    ``,
    `type KuiNodeEntry = { id: string; type: string; props: Record<string, any> };`,
    `const KUI_ICON_MAP: Record<string, React.ComponentType<{ size?: number; weight?: string }>> = {`,
    mapEntries,
    `};`,
    `const KUI_TREE: ReadonlyArray<{ node: KuiNodeEntry; children: KuiNodeEntry[] }> = ${dataJson};`,
    `const KUI_CSS = ${JSON.stringify(tokens.cssStylesheet)};`,
    ``,
    `function renderNodeBody(node: KuiNodeEntry, headingTag: 'h3' | 'h4' = 'h3') {`,
    `  const p = node.props;`,
    `  const Icon = p.icon ? KUI_ICON_MAP[String(p.icon)] : undefined;`,
    `  const Heading = headingTag;`,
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
    `      {p.href ? <a className="kui-nav-pill" href={p.href}>{p.ctaLabel || p.label || 'Open'}</a> : null}`,
    `      {!p.href && p.action ? <button type="button" className="kui-nav-pill" data-kui-action={p.action}>{p.label || p.ctaLabel || p.action}</button> : null}`,
    `      {p.primaryAction?.href ? <a className="kui-nav-pill" href={p.primaryAction.href}>{p.primaryAction.label}</a> : null}`,
    `      {Array.isArray(p.slides) ? <div className="kui-slides" aria-roledescription="carousel">{p.slides.map((s: { title: string; subtitle?: string; badge?: string; imageUrl?: string }, si: number) => <div key={si} className="kui-glass kui-slide">{s.badge ? <span className="kui-badge">{s.badge}</span> : null}{s.imageUrl ? <img src={s.imageUrl} alt={s.title} loading="lazy" /> : null}<h4>{s.title}</h4>{s.subtitle ? <p>{s.subtitle}</p> : null}</div>)}</div> : null}`,
    `      {Array.isArray(p.items) ? <ul data-ordered={p.ordered ? 'true' : 'false'}>{p.items.map((it: { title: string; detail?: string; icon?: string; href?: string }, i: number) => { const ItemIcon = it.icon ? KUI_ICON_MAP[String(it.icon)] : undefined; return <li key={i}>{ItemIcon ? <ItemIcon size={18} weight="duotone" /> : null}{it.href ? <a href={it.href}>{it.title}</a> : <span>{it.title}</span>}{it.detail ? <small> — {it.detail}</small> : null}</li>; })}</ul> : null}`,
    `      {Array.isArray(p.columns) ? <table>{p.caption ? <caption>{p.caption}</caption> : null}<thead><tr>{p.columns.map((c: string, i: number) => <th key={i}>{c}</th>)}</tr></thead><tbody>{(p.rows || []).map((r: string[], ri: number) => <tr key={ri}>{r.map((cell, ci) => <td key={ci}>{cell}</td>)}</tr>)}</tbody></table> : null}`,
    `    </>`,
    `  );`,
    `}`,
    ``,
    `export function ${componentName}() {`,
    `  return (`,
    `    <div className="kui-root" data-theme="${tokens.theme}" data-kui-target="nextjs">`,
    `      <style>{KUI_CSS}</style>`,
    `      {KUI_TREE.map((item) => (`,
    `        <div`,
    `          key={item.node.id}`,
    `          className="kui-glass"`,
    `          data-kui-component={item.node.type}`,
    `          data-tone={${buildToneExpr('item.node.type', 'item.node.props')}}`,
    `          data-layout={${buildSectionExpr('item.node.type', 'item.node.props', 'layout', "'bento'")}}`,
    `          data-columns={${buildSectionExpr('item.node.type', 'item.node.props', 'columns', '3')}}`,
    `        >`,
    `          {renderNodeBody(item.node, 'h3')}`,
    `          {item.children.map((child) => (`,
    `            <div`,
    `              key={child.id}`,
    `              className="kui-glass"`,
    `              data-kui-component={child.type}`,
    `              data-tone={${buildToneExpr('child.type', 'child.props')}}`,
    `            >`,
    `              {renderNodeBody(child, 'h4')}`,
    `            </div>`,
    `          ))}`,
    `        </div>`,
    `      ))}`,
    `    </div>`,
    `  );`,
    `}`
  ].join('\n');
}

function buildSvelteKitComponent(tree: readonly KuiTreeItem[], tokens: GenerativeUiThemeTokens, icons: readonly KuiIconName[]): string {
  const { importNames, mapEntries } = buildIconBinding(icons, '', '    ');
  const dataJson = serializeNodesSafeForEmbed(tree);
  return [
    `<script lang="ts">`,
    `  import { ${importNames.join(', ')} } from '@phosphor-icons/svelte';`,
    `  type KuiEntry = { id: string; type: string; props: Record<string, any> };`,
    `  const iconMap: Record<string, unknown> = {`,
    mapEntries,
    `  };`,
    `  const kuiTree: Array<{ node: KuiEntry; children: KuiEntry[] }> = ${dataJson};`,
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
    `  {#if entry.props.href}<a class="kui-nav-pill" href={entry.props.href}>{entry.props.ctaLabel || entry.props.label || 'Open'}</a>{/if}`,
    `  {#if !entry.props.href && entry.props.action}<button type="button" class="kui-nav-pill" data-kui-action={entry.props.action}>{entry.props.label || entry.props.ctaLabel || entry.props.action}</button>{/if}`,
    `  {#if entry.props.primaryAction?.href}<a class="kui-nav-pill" href={entry.props.primaryAction.href}>{entry.props.primaryAction.label}</a>{/if}`,
    `  {#if Array.isArray(entry.props.slides)}`,
    `    <div class="kui-slides" aria-roledescription="carousel">`,
    `      {#each entry.props.slides as slide, si (si)}`,
    `        <div class="kui-glass kui-slide">`,
    `          {#if slide.badge}<span class="kui-badge">{slide.badge}</span>{/if}`,
    `          {#if slide.imageUrl}<img src={slide.imageUrl} alt={slide.title} loading="lazy" />{/if}`,
    `          <h4>{slide.title}</h4>`,
    `          {#if slide.subtitle}<p>{slide.subtitle}</p>{/if}`,
    `        </div>`,
    `      {/each}`,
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
    `<div class="kui-root" data-theme="${tokens.theme}" data-kui-target="sveltekit">`,
    `  {#each kuiTree as item (item.node.id)}`,
    `    <div`,
    `      class="kui-glass"`,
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
    tokens.cssStylesheet,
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
    `<a v-if="${expr}.props.href" class="kui-nav-pill" :href="${expr}.props.href">{{ ${expr}.props.ctaLabel || ${expr}.props.label || 'Open' }}</a>`,
    `<button v-if="!${expr}.props.href && ${expr}.props.action" type="button" class="kui-nav-pill" :data-kui-action="${expr}.props.action">{{ ${expr}.props.label || ${expr}.props.ctaLabel || ${expr}.props.action }}</button>`,
    `<a v-if="${expr}.props.primaryAction?.href" class="kui-nav-pill" :href="${expr}.props.primaryAction.href">{{ ${expr}.props.primaryAction.label }}</a>`,
    `<div v-if="Array.isArray(${expr}.props.slides)" class="kui-slides" aria-roledescription="carousel"><div v-for="(slide, si) in ${expr}.props.slides" :key="si" class="kui-glass kui-slide"><span v-if="slide.badge" class="kui-badge">{{ slide.badge }}</span><img v-if="slide.imageUrl" :src="slide.imageUrl" :alt="slide.title" loading="lazy" /><h4>{{ slide.title }}</h4><p v-if="slide.subtitle">{{ slide.subtitle }}</p></div></div>`,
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
    `import { ${importNames.join(', ')} } from '@phosphor-icons/vue';`,
    `type KuiEntry = { id: string; type: string; props: Record<string, any> };`,
    `const iconMap: Record<string, unknown> = {`,
    mapEntries,
    `};`,
    `const kuiTree: Array<{ node: KuiEntry; children: KuiEntry[] }> = ${dataJson};`,
    `</script>`,
    ``,
    `<template>`,
    `  <div class="kui-root" data-theme="${tokens.theme}" data-kui-target="nuxt">`,
    `    <div`,
    `      v-for="item in kuiTree"`,
    `      :key="item.node.id"`,
    `      class="kui-glass"`,
    `      :data-kui-component="item.node.type"`,
    `      :data-tone="${buildToneExpr('item.node.type', 'item.node.props')}"`,
    `      :data-layout="${buildSectionExpr('item.node.type', 'item.node.props', 'layout', "'bento'")}"`,
    `      :data-columns="${buildSectionExpr('item.node.type', 'item.node.props', 'columns', '3')}"`,
    `    >`,
    ...rootBody,
    `      <div`,
    `        v-for="child in item.children"`,
    `        :key="child.id"`,
    `        class="kui-glass"`,
    `        :data-kui-component="child.type"`,
    `        :data-tone="${buildToneExpr('child.type', 'child.props')}"`,
    `      >`,
    ...childBody,
    `      </div>`,
    `    </div>`,
    `  </div>`,
    `</template>`,
    ``,
    `<style scoped>`,
    tokens.cssStylesheet,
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
    `@if (${expr}.props['href']) { <a class="kui-nav-pill" [href]="${expr}.props['href']">{{ ${expr}.props['ctaLabel'] || ${expr}.props['label'] || 'Open' }}</a> }`,
    `@if (!${expr}.props['href'] && ${expr}.props['action']) { <button type="button" class="kui-nav-pill" [attr.data-kui-action]="${expr}.props['action']">{{ ${expr}.props['label'] || ${expr}.props['ctaLabel'] || ${expr}.props['action'] }}</button> }`,
    `@if (${expr}.props['primaryAction']?.href) { <a class="kui-nav-pill" [href]="${expr}.props['primaryAction'].href">{{ ${expr}.props['primaryAction'].label }}</a> }`,
    `@if (${expr}.props['slides']) { <div class="kui-slides" aria-roledescription="carousel">@for (slide of ${expr}.props['slides']; track $index) { <div class="kui-glass kui-slide">@if (slide.badge) { <span class="kui-badge">{{ slide.badge }}</span> }@if (slide.imageUrl) { <img [src]="slide.imageUrl" [alt]="slide.title" loading="lazy" /> }<h4>{{ slide.title }}</h4>@if (slide.subtitle) { <p>{{ slide.subtitle }}</p> }</div> }</div> }`,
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
    `import { ChangeDetectionStrategy, Component, signal } from '@angular/core';`,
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
    `    <div class="kui-root" data-theme="${tokens.theme}" data-kui-target="angular">`,
    `      @for (item of tree(); track item.node.id) {`,
    `        <div class="kui-glass" [attr.data-kui-component]="item.node.type" [attr.data-tone]="${buildToneExpr('item.node.type', 'item.node.props', true)}" [attr.data-layout]="${buildSectionExpr('item.node.type', 'item.node.props', 'layout', "'bento'", true)}" [attr.data-columns]="${buildSectionExpr('item.node.type', 'item.node.props', 'columns', '3', true)}">`,
    ...rootBody,
    `          @for (child of item.children; track child.id) {`,
    `            <div class="kui-glass" [attr.data-kui-component]="child.type" [attr.data-tone]="${buildToneExpr('child.type', 'child.props', true)}">`,
    ...childBody,
    `            </div>`,
    `          }`,
    `        </div>`,
    `      }`,
    `    </div>`,
    `  \`,`,
    `  styles: [\`${tokens.cssStylesheet.replace(/`/g, '\\`')}\`]`,
    `})`,
    `export class ${componentName}Component {`,
    `  readonly iconClassMap: Record<string, string> = {`,
    iconClassEntries,
    `  };`,
    `  readonly tree = signal<KuiRenderEntry[]>(${dataJson});`,
    `}`
  ].join('\n');
}

export function renderGenerativeUi(
  nodes: readonly KuiComponentNode[],
  options: RenderGenerativeUiOptions = {}
): RenderedGenerativeUi {
  const target = normalizeGenerativeUiTarget(options.target);
  const cleanComponentName = resolveSafeComponentName(options.componentName);
  const tokens = buildGenerativeUiThemeTokens(options.seed || 'konoha-runtime-ui', options.theme || 'dark');
  const tree = buildKuiTree(nodes);
  const usedIcons = collectUsedIcons(nodes);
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
    nodes: [...nodes],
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
