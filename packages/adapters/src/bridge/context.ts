import { randomUUID } from 'crypto';
import type { Server } from 'node:http';

export interface SidecarInfo {
  [key: string]: unknown;
}

export interface CascadeEntry {
  id: string;
  lastUsed: number;
}

/**
 * Shared mutable state for the embedded, headless Konoha bridge.
 *
 * The external konoha-bridge project is an Antigravity IDE extension and is not
 * started through this context; it owns its own HTTP server on port 1313.
 * The embedded bridge keeps only the fields consumed by its HTTP server,
 * sidecar, and Cascade.
 */
export interface BridgeContext {
  /** Identity for Metadata proto payloads. */
  sessionId: string;
  /** Assigned by file_tools_mcp.js from bridges.json. */
  bridgeConfig: unknown;
  server: Server | null;
  /** Consumed by sidecar/discovery.js. */
  sidecarInfo: SidecarInfo | null;
  sidecarInfoTimestamp: number;
  SIDECAR_CACHE_TTL: number;
  /** Consumed by handlers/openai.js. */
  lastResponseTimestamp: number;
  MIN_REQUEST_INTERVAL_MS: number;
  lastUserMessageHash: string;
  lastUserMessageTimestamp: number;
  DEDUP_WINDOW_MS: number;
  /** Consumed by sidecar/cascade.js. */
  isWorkspaceSwitching: boolean;
  activeCascades: Map<string, CascadeEntry>;
  cascadePromises: Map<string, Promise<string>>;
}

export function createContext(): BridgeContext {
  return {
    sessionId: randomUUID() + Date.now().toString(),
    bridgeConfig: null,
    server: null,
    sidecarInfo: null,
    sidecarInfoTimestamp: 0,
    SIDECAR_CACHE_TTL: 300000, // 5 minutes (discovery is expensive on Windows)
    lastResponseTimestamp: 0,
    MIN_REQUEST_INTERVAL_MS: 200, // 200ms cooldown between responses
    lastUserMessageHash: '',
    lastUserMessageTimestamp: 0,
    DEDUP_WINDOW_MS: 1000, // 1s dedup window
    isWorkspaceSwitching: false,
    activeCascades: new Map(),
    cascadePromises: new Map(),
  };
}
