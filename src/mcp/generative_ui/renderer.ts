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

function buildNextJsComponent(componentName: string, tree: readonly KuiTreeItem[], tokens: GenerativeUiThemeTokens, icons: readonly KuiIconName[]): string {
  const { importNames, mapEntries } = buildIconBinding(icons, '', '  ');
  const dataJson = serializeNodesSafeForEmbed(tree);
  return [
    `'use client';`,
    `import React from 'react';`,
    `import { ${importNames.join(', ')} } from '@phosphor-icons/react';`,
    ``,
    `const KUI_ICON_MAP: Record<string, React.ComponentType<{ size?: number; weight?: string }>> = {`,
    mapEntries,
    `};`,
    `const KUI_TREE = ${dataJson} as const;`,
    ``,
    `function renderNodeBody(node: { id: string; type: string; props: Record<string, any> }) {`,
    `  const p = node.props;`,
    `  const Icon = p.icon ? KUI_ICON_MAP[String(p.icon)] : undefined;`,
    `  return (`,
    `    <>`,
    `      {Icon ? <Icon size={18} weight="duotone" /> : null}`,
    `      {p.eyebrow ? <p className="kui-eyebrow">{p.eyebrow}</p> : null}`,
    `      {p.title ? <h3>{p.title}</h3> : null}`,
    `      {p.subtitle ? <p>{p.subtitle}</p> : null}`,
    `      {p.summary ? <p>{p.summary}</p> : null}`,
    `      {p.body ? <p>{p.body}</p> : null}`,
    `      {p.label ? <span>{p.label}</span> : null}`,
    `      {p.value ? <strong>{p.value}</strong> : null}`,
    `      {p.delta ? <span>{p.delta}</span> : null}`,
    `      {p.src ? <img src={p.src} alt={p.alt || ''} loading="lazy" /> : null}`,
    `      {p.href ? <a className="kui-nav-pill" href={p.href}>{p.ctaLabel || p.label || 'Open'}</a> : null}`,
    `      {Array.isArray(p.items) ? <ul>{p.items.map((it: { title: string; detail?: string }, i: number) => <li key={i}>{it.title}{it.detail ? \` — \${it.detail}\` : ''}</li>)}</ul> : null}`,
    `      {Array.isArray(p.columns) ? <table><thead><tr>{p.columns.map((c: string, i: number) => <th key={i}>{c}</th>)}</tr></thead><tbody>{(p.rows || []).map((r: string[], ri: number) => <tr key={ri}>{r.map((cell, ci) => <td key={ci}>{cell}</td>)}</tr>)}</tbody></table> : null}`,
    `    </>`,
    `  );`,
    `}`,
    ``,
    `export function ${componentName}() {`,
    `  return (`,
    `    <div className="kui-root" data-theme="${tokens.theme}" data-kui-target="nextjs">`,
    `      {KUI_TREE.map((item) => (`,
    `        <div key={item.node.id} className="kui-glass" data-kui-component={item.node.type}>`,
    `          {renderNodeBody(item.node as { id: string; type: string; props: Record<string, any> })}`,
    `          {item.children.map((child) => (`,
    `            <div key={child.id} className="kui-glass" data-kui-component={child.type}>`,
    `              {renderNodeBody(child as { id: string; type: string; props: Record<string, any> })}`,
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
    `  const iconMap: Record<string, unknown> = {`,
    mapEntries,
    `  };`,
    `  const kuiTree: Array<{ node: { id: string; type: string; props: Record<string, any> }; children: Array<{ id: string; type: string; props: Record<string, any> }> }> = ${dataJson};`,
    `</script>`,
    ``,
    `<div class="kui-root" data-theme="${tokens.theme}" data-kui-target="sveltekit">`,
    `  {#each kuiTree as item (item.node.id)}`,
    `    <div class="kui-glass" data-kui-component={item.node.type}>`,
    `      {#if item.node.props.icon && iconMap[item.node.props.icon]}`,
    `        <svelte:component this={iconMap[item.node.props.icon]} size={18} />`,
    `      {/if}`,
    `      {#if item.node.props.title}<h3>{item.node.props.title}</h3>{/if}`,
    `      {#if item.node.props.subtitle || item.node.props.summary || item.node.props.body}<p>{item.node.props.subtitle || item.node.props.summary || item.node.props.body}</p>{/if}`,
    `      {#if item.node.props.label}<span>{item.node.props.label}</span>{/if}`,
    `      {#if item.node.props.value}<strong>{item.node.props.value}</strong>{/if}`,
    `      {#if item.node.props.src}<img src={item.node.props.src} alt={item.node.props.alt || ''} loading="lazy" />{/if}`,
    `      {#if item.node.props.href}<a class="kui-nav-pill" href={item.node.props.href}>{item.node.props.ctaLabel || item.node.props.label || 'Open'}</a>{/if}`,
    `      {#each item.children as child (child.id)}`,
    `        <div class="kui-glass" data-kui-component={child.type}>`,
    `          {#if child.props.title}<h4>{child.props.title}</h4>{/if}`,
    `          {#if child.props.label}<span>{child.props.label}</span>{/if}`,
    `          {#if child.props.value}<strong>{child.props.value}</strong>{/if}`,
    `          {#if child.props.body || child.props.subtitle}<p>{child.props.body || child.props.subtitle}</p>{/if}`,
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

function buildNuxtComponent(tree: readonly KuiTreeItem[], tokens: GenerativeUiThemeTokens, icons: readonly KuiIconName[]): string {
  const { importNames, mapEntries } = buildIconBinding(icons, 'Ph', '  ');
  const dataJson = serializeNodesSafeForEmbed(tree);
  return [
    `<script setup lang="ts">`,
    `import { ${importNames.join(', ')} } from '@phosphor-icons/vue';`,
    `const iconMap: Record<string, unknown> = {`,
    mapEntries,
    `};`,
    `const kuiTree: Array<{ node: { id: string; type: string; props: Record<string, any> }; children: Array<{ id: string; type: string; props: Record<string, any> }> }> = ${dataJson};`,
    `</script>`,
    ``,
    `<template>`,
    `  <div class="kui-root" data-theme="${tokens.theme}" data-kui-target="nuxt">`,
    `    <div v-for="item in kuiTree" :key="item.node.id" class="kui-glass" :data-kui-component="item.node.type">`,
    `      <component :is="iconMap[item.node.props.icon]" v-if="item.node.props.icon && iconMap[item.node.props.icon]" :size="18" />`,
    `      <h3 v-if="item.node.props.title">{{ item.node.props.title }}</h3>`,
    `      <p v-if="item.node.props.subtitle || item.node.props.summary || item.node.props.body">{{ item.node.props.subtitle || item.node.props.summary || item.node.props.body }}</p>`,
    `      <span v-if="item.node.props.label">{{ item.node.props.label }}</span>`,
    `      <strong v-if="item.node.props.value">{{ item.node.props.value }}</strong>`,
    `      <img v-if="item.node.props.src" :src="item.node.props.src" :alt="item.node.props.alt || ''" loading="lazy" />`,
    `      <a v-if="item.node.props.href" class="kui-nav-pill" :href="item.node.props.href">{{ item.node.props.ctaLabel || item.node.props.label || 'Open' }}</a>`,
    `      <div v-for="child in item.children" :key="child.id" class="kui-glass" :data-kui-component="child.type">`,
    `        <h4 v-if="child.props.title">{{ child.props.title }}</h4>`,
    `        <span v-if="child.props.label">{{ child.props.label }}</span>`,
    `        <strong v-if="child.props.value">{{ child.props.value }}</strong>`,
    `        <p v-if="child.props.body || child.props.subtitle">{{ child.props.body || child.props.subtitle }}</p>`,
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
  return [
    `import { ChangeDetectionStrategy, Component, signal } from '@angular/core';`,
    `import '@phosphor-icons/web/regular';`,
    ``,
    `type KuiRenderEntry = { node: { id: string; type: string; props: Record<string, any> }; children: Array<{ id: string; type: string; props: Record<string, any> }> };`,
    ``,
    `@Component({`,
    `  selector: 'kui-generative-view',`,
    `  standalone: true,`,
    `  changeDetection: ChangeDetectionStrategy.OnPush,`,
    `  template: \``,
    `    <div class="kui-root" data-theme="${tokens.theme}" data-kui-target="angular">`,
    `      @for (item of tree(); track item.node.id) {`,
    `        <div class="kui-glass" [attr.data-kui-component]="item.node.type">`,
    `          @if (item.node.props['icon']) { <i [class]="iconClassMap[item.node.props['icon']] || 'ph ph-sparkle'" aria-hidden="true"></i> }`,
    `          @if (item.node.props['title']) { <h3>{{ item.node.props['title'] }}</h3> }`,
    `          @if (item.node.props['subtitle'] || item.node.props['summary'] || item.node.props['body']) { <p>{{ item.node.props['subtitle'] || item.node.props['summary'] || item.node.props['body'] }}</p> }`,
    `          @if (item.node.props['label']) { <span>{{ item.node.props['label'] }}</span> }`,
    `          @if (item.node.props['value']) { <strong>{{ item.node.props['value'] }}</strong> }`,
    `          @if (item.node.props['src']) { <img [src]="item.node.props['src']" [alt]="item.node.props['alt'] || ''" loading="lazy" /> }`,
    `          @if (item.node.props['href']) { <a class="kui-nav-pill" [href]="item.node.props['href']">{{ item.node.props['ctaLabel'] || item.node.props['label'] || 'Open' }}</a> }`,
    `          @for (child of item.children; track child.id) {`,
    `            <div class="kui-glass" [attr.data-kui-component]="child.type">`,
    `              @if (child.props['title']) { <h4>{{ child.props['title'] }}</h4> }`,
    `              @if (child.props['label']) { <span>{{ child.props['label'] }}</span> }`,
    `              @if (child.props['value']) { <strong>{{ child.props['value'] }}</strong> }`,
    `              @if (child.props['body'] || child.props['subtitle']) { <p>{{ child.props['body'] || child.props['subtitle'] }}</p> }`,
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
  const cleanComponentName = /^[A-Za-z][A-Za-z0-9]*$/.test(String(options.componentName || ''))
    ? String(options.componentName)
    : 'KonohaGenerativeView';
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
