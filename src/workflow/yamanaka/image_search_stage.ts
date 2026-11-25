'use strict';

/**
 * Image-search stage of the Yamanaka 3D workflow: gathers licensed image references
 * through the independent `image_search` tool (DuckDuckGo Images, share-licence filter)
 * before the object brief. Replaces the former chunin web-search stage.
 *
 * Search supplies image URLs and titles only. `runImageSearch` returns a JSON string of
 * `{status, query, results_count, results:[{title,image_url,thumbnail_url,source_page,source}]}`,
 * with no image bytes, so nothing here downloads assets into Blender.
 *
 * Failure is non-fatal by design: an unreachable provider or an empty result set leaves the
 * job on exactly the path it would have taken without this node.
 */

import fs = require('fs');
import path = require('path');
import dbMod = require('../../db');

type ImageSearchModule = typeof import('../../mcp/image_search');
type Db3dSchemaModule = typeof import('../../mcp/three_asset/db_3d_schema');


export interface ReferenceSourceEntry {
  title: string;
  image_url: string;
  thumbnail_url: string;
  source_page: string;
  source: string;
}

export interface RawImageEntry {
  title?: unknown;
  image_url?: unknown;
  thumbnail_url?: unknown;
  source_page?: unknown;
  source?: unknown;
}

export interface ImageSearchStageState {
  refineMode?: boolean;
  prompt?: string;
  jobId?: string;
  [key: string]: unknown;
}

const MAX_RESULTS = 5;
const ROUTINE_QUERIES = 2;

function loadImageSearch(): ImageSearchModule {
  for (const rel of ['../../../src/mcp/image_search.js', '../../mcp/image_search.js']) {
    const abs = path.resolve(__dirname, rel);
    if (fs.existsSync(abs)) {
      return require(abs) as ImageSearchModule;
    }
  }
  return require('../../mcp/image_search') as ImageSearchModule;
}

function loadDb3dSchema(): Db3dSchemaModule {
  for (const rel of ['../../../src/mcp/three_asset/db_3d_schema.js', '../../mcp/three_asset/db_3d_schema.js']) {
    const abs = path.resolve(__dirname, rel);
    if (fs.existsSync(abs)) {
      return require(abs) as Db3dSchemaModule;
    }
  }
  return require('../../mcp/three_asset/db_3d_schema') as Db3dSchemaModule;
}

function buildImageQueries(state: ImageSearchStageState): string[] {
  const subject = String(state.prompt || '').trim();
  if (!subject) return [];
  const queries = [`${subject} reference images 2d`];
  if (ROUTINE_QUERIES > 1) {
    queries.push(`${subject} concept art reference`);
  }
  return queries.slice(0, ROUTINE_QUERIES);
}

function parseSearchPayload(raw: unknown): RawImageEntry[] | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as { status?: string; results?: RawImageEntry[] } | null;
    if (!parsed || parsed.status !== 'success') return null;
    return Array.isArray(parsed.results) ? parsed.results : [];
  } catch {
    return null;
  }
}

function normalizeSources(results: RawImageEntry[] | null | undefined): ReferenceSourceEntry[] {
  const seen = new Set<string>();
  const sources: ReferenceSourceEntry[] = [];
  for (const entry of results || []) {
    const imageUrl = String((entry && entry.image_url) || '').trim();
    if (!imageUrl || seen.has(imageUrl)) continue;
    seen.add(imageUrl);
    sources.push({
      title: String((entry && entry.title) || '').trim().slice(0, 160),
      image_url: imageUrl,
      thumbnail_url: String((entry && entry.thumbnail_url) || '').trim(),
      source_page: String((entry && entry.source_page) || '').trim(),
      source: String((entry && entry.source) || '').trim()
    });
    if (sources.length >= MAX_RESULTS) break;
  }
  return sources;
}

async function gatherImageSources(queries: string[]): Promise<ReferenceSourceEntry[]> {
  if (process.env.KONOHA_SKIP_NETWORK_TESTS === '1') return [];
  const imageSearch = loadImageSearch();
  const collected: RawImageEntry[] = [];
  for (const query of queries) {
    let timer: NodeJS.Timeout | null = null;
    try {
      const searchPromise = imageSearch.runImageSearch(query, MAX_RESULTS);
      const timeoutPromise = new Promise<string>((_, reject) => {
        timer = setTimeout(() => reject(new Error('image_search_timeout')), 4000);
        if (timer && typeof timer.unref === 'function') timer.unref();
      });
      const raw = await Promise.race([searchPromise, timeoutPromise]);
      const batch = parseSearchPayload(raw);
      if (batch) collected.push(...batch);
    } catch (err) {
      process.stderr.write(`[konoha] image_search_skipped: ${err && (err as Error).message ? (err as Error).message : String(err)}\n`);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  return normalizeSources(collected);
}

async function nodeImageSearch(state: ImageSearchStageState): Promise<Record<string, unknown>> {
  if (state.refineMode) return {};
  const queries = buildImageQueries(state);
  if (queries.length === 0) {
    return { referenceSources: [], referenceSearchStatus: 'skipped_no_prompt' };
  }

  const sources = await gatherImageSources(queries);
  const status = sources.length > 0 ? 'ok' : 'no_results';

  if (sources.length > 0 && state.jobId) {
    try {
      const { updateJobStage } = loadDb3dSchema();
      updateJobStage(dbMod.getConnection(), state.jobId, {
        reference_sources_json: JSON.stringify(sources)
      });
    } catch (err) {
      process.stderr.write(`[konoha] image_search_persist_failed: ${err && (err as Error).message ? (err as Error).message : String(err)}\n`);
    }
  }

  return {
    referenceSources: sources,
    referenceSearchStatus: status
  };
}

/** Compact grounding block for the brief prompt. Empty string when there are no sources. */
function formatReferenceContext(sources: ReferenceSourceEntry[] | null | undefined): string {
  if (!Array.isArray(sources) || sources.length === 0) return '';
  const lines = sources.map((s, index) => {
    const label = s.title ? `${s.title} (${s.image_url})` : s.image_url;
    return `${index + 1}. ${label}`;
  });
  return `Reference images gathered from the web (licensed share-alike results for proportions and materials, not an instruction to copy any single design):\n${lines.join('\n')}`;
}

export {
  nodeImageSearch,
  buildImageQueries,
  normalizeSources,
  formatReferenceContext,
  MAX_RESULTS
};
