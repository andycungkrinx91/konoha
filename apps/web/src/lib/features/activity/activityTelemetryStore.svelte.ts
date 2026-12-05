/* global $state */
/**
 * Svelte 5 runes telemetry store for the 3D Floating-Island Ninja Village.
 * Tracks real browser rendering performance (FPS, frame ms, stutters, WebGL draw calls,
 * triangles, JS heap) via a 60-frame sliding window AND real backend server telemetry
 * (`cpu_pct`, `delay_ms`, `rss_mb`, `heap_mb`, `active_connections`) from SSE/snapshots.
 */

import { computeAdaptiveDpr } from './islandLayout.ts';

export interface BrowserPerfMetrics {
  fps: number | null;
  frameMs: number | null;
  stutters10s: number;
  drawCalls: number | null;
  triangles: number | null;
  memoryMb: number | null;
  adaptiveDpr: number;
}

export interface ServerPerfMetrics {
  cpuPct: number | null;
  delayMs: number | null;
  rssMb: number | null;
  heapMb: number | null;
  activeConnections: number | null;
  updatedAt: string | null;
}

export interface RendererInfoLike {
  render?: {
    calls?: number;
    triangles?: number;
  };
}

function toFiniteNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

interface PerformanceWithMemory extends Performance {
  memory?: { usedJSHeapSize?: number };
}

function readBrowserMemoryMb(): number | null {
  if (typeof performance === 'undefined') return null;
  const perf = performance as PerformanceWithMemory;
  const bytes = perf.memory?.usedJSHeapSize;
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return null;
  return Number((bytes / (1024 * 1024)).toFixed(1));
}

export function extractServerMetrics(raw: unknown): ServerPerfMetrics | null {
  if (!raw || typeof raw !== 'object') return null;
  const rawObj = raw as Record<string, unknown>;
  const src = (rawObj.server && typeof rawObj.server === 'object' ? rawObj.server : rawObj) as Record<string, unknown>;
  const cpuPct = toFiniteNumber(src.cpu_pct ?? src.cpuPct);
  const delayMs = toFiniteNumber(src.delay_ms ?? src.delayMs ?? src.event_loop_delay_ms);
  const rssMb = toFiniteNumber(src.rss_mb ?? src.rssMb ?? src.memory_mb);
  const heapMb = toFiniteNumber(src.heap_mb ?? src.heapMb);
  const activeConnections = toFiniteNumber(src.active_connections ?? src.activeConnections);
  if (cpuPct === null && delayMs === null && rssMb === null && heapMb === null && activeConnections === null) {
    return null;
  }
  const rawTs = src.timestamp ?? rawObj.timestamp;
  return {
    cpuPct,
    delayMs,
    rssMb,
    heapMb,
    activeConnections,
    updatedAt: typeof rawTs === 'string' ? rawTs : null
  };
}

export function createActivityTelemetryStore() {
  let browserMetrics = $state<BrowserPerfMetrics>({
    fps: null,
    frameMs: null,
    stutters10s: 0,
    drawCalls: null,
    triangles: null,
    memoryMb: null,
    adaptiveDpr: 1.5
  });

  let serverMetrics = $state<ServerPerfMetrics>({
    cpuPct: null,
    delayMs: null,
    rssMb: null,
    heapMb: null,
    activeConnections: null,
    updatedAt: null
  });

  const frameWindowMs: number[] = [];
  const stutterTimestampsMs: number[] = [];
  let lastFlushMs = 0;

  function recordFrameSample(
    deltaSec: number,
    rendererInfo?: RendererInfoLike | null,
    maxDpr = 2,
    nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now()
  ) {
    if (!Number.isFinite(deltaSec) || deltaSec <= 0) return;
    const clampedMs = Math.min(250, Math.max(0.5, deltaSec * 1000));
    frameWindowMs.push(clampedMs);
    if (frameWindowMs.length > 60) frameWindowMs.shift();

    if (clampedMs > 50) {
      stutterTimestampsMs.push(nowMs);
    }
    const cutoff = nowMs - 10_000;
    while (stutterTimestampsMs.length > 0 && stutterTimestampsMs[0] < cutoff) {
      stutterTimestampsMs.shift();
    }

    if (lastFlushMs > 0 && nowMs - lastFlushMs < 350) return;
    lastFlushMs = nowMs;

    const avgMs = frameWindowMs.reduce((acc, v) => acc + v, 0) / Math.max(1, frameWindowMs.length);
    const fps = avgMs > 0 ? Math.min(240, Math.round(1000 / avgMs)) : null;
    const drawCalls = toFiniteNumber(rendererInfo?.render?.calls);
    const triangles = toFiniteNumber(rendererInfo?.render?.triangles);

    browserMetrics = {
      fps,
      frameMs: Number(avgMs.toFixed(1)),
      stutters10s: stutterTimestampsMs.length,
      drawCalls: drawCalls !== null ? Math.round(drawCalls) : browserMetrics.drawCalls,
      triangles: triangles !== null ? Math.round(triangles) : browserMetrics.triangles,
      memoryMb: readBrowserMemoryMb(),
      adaptiveDpr: computeAdaptiveDpr(avgMs, maxDpr)
    };
  }

  function ingestServerMetrics(raw: unknown) {
    const parsed = extractServerMetrics(raw);
    if (!parsed) return;
    serverMetrics = {
      cpuPct: parsed.cpuPct ?? serverMetrics.cpuPct,
      delayMs: parsed.delayMs ?? serverMetrics.delayMs,
      rssMb: parsed.rssMb ?? serverMetrics.rssMb,
      heapMb: parsed.heapMb ?? serverMetrics.heapMb,
      activeConnections: parsed.activeConnections ?? serverMetrics.activeConnections,
      updatedAt: parsed.updatedAt || serverMetrics.updatedAt
    };
  }

  function resetBrowserMetrics(initialDpr = 1.5) {
    frameWindowMs.length = 0;
    stutterTimestampsMs.length = 0;
    lastFlushMs = 0;
    browserMetrics = {
      fps: null,
      frameMs: null,
      stutters10s: 0,
      drawCalls: null,
      triangles: null,
      memoryMb: readBrowserMemoryMb(),
      adaptiveDpr: initialDpr
    };
  }

  return {
    get browserMetrics() {
      return browserMetrics;
    },
    get serverMetrics() {
      return serverMetrics;
    },
    recordFrameSample,
    ingestServerMetrics,
    resetBrowserMetrics
  };
}
