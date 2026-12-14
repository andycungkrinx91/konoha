'use strict';

import { configAccess, swallow } from '@konoha/kernel';

export type WebVersionSource = 'cache' | 'remote' | 'offline' | 'skipped' | 'none';

export interface VersionStatusSnapshot {
  current_version: string;
  latest_version: string | null;
  update_available: boolean;
  checked_at: string | null;
  source: WebVersionSource;
  upgrade_command: string;
}

export interface WebVersionChecker {
  getSnapshot: () => VersionStatusSnapshot;
  refreshNow: (options?: { force?: boolean }) => Promise<VersionStatusSnapshot>;
  start: () => void;
  stop: () => void;
}

interface RegistryVersionCheckResult {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  checkedAt: string | null;
  source: WebVersionSource;
  upgradeCommand: string;
}

interface UpgradeRegistryLib {
  resolveInstalledVersion: () => string;
  getVersionCachePath: (cacheDir?: string) => string;
  readCachedVersionEntry: (cachePath: string) => { version: string; timestamp: number } | null;
  checkVersionUpdateStatus: (options?: Record<string, unknown>) => Promise<RegistryVersionCheckResult>;
}

interface CheckerState {
  cleanCurrent: string;
  registry: UpgradeRegistryLib;
  snapshot: VersionStatusSnapshot;
  stopped: boolean;
  activeSeq: number;
  inFlight: Promise<VersionStatusSnapshot> | null;
  inFlightForced: boolean;
  initialTimer: NodeJS.Timeout | null;
  pollTimer: NodeJS.Timeout | null;
  activeControllers: Set<AbortController>;
}

const INITIAL_CHECK_DELAY_MS = 50;
const POLL_INTERVAL_MS = 6 * 60 * 60 * 1000;
const REMOTE_TIMEOUT_MS = 5000;

function makeSnapshot(
  current: string,
  latest: string | null,
  updateAvailable: boolean,
  checkedAt: string | null,
  source: WebVersionSource
): VersionStatusSnapshot {
  return { current_version: current, latest_version: latest, update_available: updateAvailable, checked_at: checkedAt, source, upgrade_command: 'konoha upgrade' };
}

function buildInitialSnapshot(cleanCurrent: string, registry: UpgradeRegistryLib, semverCompare: (a: string, b: string) => number): VersionStatusSnapshot {
  const cached = registry.readCachedVersionEntry(registry.getVersionCachePath());
  if (!cached) return makeSnapshot(cleanCurrent, null, false, null, 'none');
  const cleanLatest = cached.version.replace(/^v+/, '');
  return makeSnapshot(cleanCurrent, cleanLatest, Boolean(cleanLatest && semverCompare(cleanLatest, cleanCurrent) > 0), new Date(cached.timestamp).toISOString(), 'cache');
}

async function runRefreshTask(state: CheckerState, force: boolean, mySeq: number, controller: AbortController): Promise<VersionStatusSnapshot> {
  try {
    const res = await state.registry.checkVersionUpdateStatus({
      currentVersion: state.cleanCurrent,
      bypassCache: force,
      forceRemote: force,
      timeoutMs: REMOTE_TIMEOUT_MS,
      signal: controller.signal
    });
    if (!state.stopped && mySeq === state.activeSeq) {
      state.snapshot = makeSnapshot(res.currentVersion, res.latestVersion, res.updateAvailable, res.checkedAt, res.source);
    }
  } catch (err) {
    swallow(err, 'web_version_checker:refresh');
  } finally {
    state.activeControllers.delete(controller);
    if (mySeq === state.activeSeq) { state.inFlight = null; state.inFlightForced = false; }
  }
  return { ...state.snapshot };
}

function refreshChecker(state: CheckerState, force: boolean): Promise<VersionStatusSnapshot> {
  if (state.stopped) return Promise.resolve({ ...state.snapshot });
  if (state.inFlight && (!force || state.inFlightForced)) return state.inFlight;
  if (force && state.inFlight) {
    for (const ctrl of state.activeControllers) ctrl.abort();
  }
  const mySeq = ++state.activeSeq;
  const controller = new AbortController();
  state.activeControllers.add(controller);
  state.inFlightForced = force;
  const task = runRefreshTask(state, force, mySeq, controller);
  state.inFlight = task;
  return task;
}

function startChecker(state: CheckerState): void {
  if (state.stopped || state.initialTimer || state.pollTimer) return;
  state.initialTimer = setTimeout(() => { state.initialTimer = null; void refreshChecker(state, false); }, INITIAL_CHECK_DELAY_MS);
  state.initialTimer.unref?.();
  state.pollTimer = setInterval(() => { void refreshChecker(state, false); }, POLL_INTERVAL_MS);
  state.pollTimer.unref?.();
}

function stopChecker(state: CheckerState): void {
  state.stopped = true;
  state.activeSeq += 1;
  if (state.initialTimer) { clearTimeout(state.initialTimer); state.initialTimer = null; }
  if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
  for (const ctrl of state.activeControllers) ctrl.abort();
  state.activeControllers.clear();
}

export function createWebVersionChecker(options: { currentVersion?: string } = {}): WebVersionChecker {
  const registry = configAccess.loadBinLib<UpgradeRegistryLib>('upgrade_registry');
  const { semverCompare } = configAccess.loadBinLib<{ semverCompare: (a: string, b: string) => number }>('upgrade_verify');
  const cleanCurrent = String(options.currentVersion || registry.resolveInstalledVersion()).trim().replace(/^v+/, '');
  const state: CheckerState = {
    cleanCurrent,
    registry,
    snapshot: buildInitialSnapshot(cleanCurrent, registry, semverCompare),
    stopped: false,
    activeSeq: 0,
    inFlight: null,
    inFlightForced: false,
    initialTimer: null,
    pollTimer: null,
    activeControllers: new Set<AbortController>()
  };
  return {
    getSnapshot: () => ({ ...state.snapshot }),
    refreshNow: (opts: { force?: boolean } = {}) => refreshChecker(state, Boolean(opts.force)),
    start: () => startChecker(state),
    stop: () => stopChecker(state)
  };
}
