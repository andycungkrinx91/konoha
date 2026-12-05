/**
 * The upgrade-in-flight marker.
 *
 * Split out of `upgrade.ts`, which the type annotations pushed past the 700-line
 * cap. The marker is the one piece of the upgrade with no dependency on the
 * package-manager or install steps, so it moves cleanly.
 *
 * The marker exists so the next CLI start can tell the user what happened instead
 * of silently landing on a half-upgraded tree.
 */

const fs = require('fs');
const path = require('path');
const { SKILLS_DB_DIR } = require('../lib/paths');

const UPGRADE_PENDING_MARKER = path.join(SKILLS_DB_DIR, '.upgrade_pending.json');

/**
 * Write the marker before the install steps start.
 *
 * Written to a sibling temp file and renamed over the marker: a direct
 * truncate-then-write can leave a zero-byte marker if the process dies mid-write,
 * which reads back as "no upgrade in flight" and loses the recovery signal.
 */
function writeUpgradePendingMarker(cleanTarget: string): void {
  const tmp = `${UPGRADE_PENDING_MARKER}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ target: cleanTarget, startedAt: new Date().toISOString() }, null, 2) + '\n');
    fs.renameSync(tmp, UPGRADE_PENDING_MARKER);
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch { /* advisory */ }
  }
}

function clearUpgradePendingMarker(): void {
  try { fs.rmSync(UPGRADE_PENDING_MARKER, { force: true }); } catch { /* advisory */ }
}

function readUpgradePendingMarker(): { target?: string; startedAt?: string; [key: string]: unknown } | null {
  try {
    if (!fs.existsSync(UPGRADE_PENDING_MARKER)) return null;
    return JSON.parse(fs.readFileSync(UPGRADE_PENDING_MARKER, 'utf8'));
  } catch {
    return null;
  }
}

export { UPGRADE_PENDING_MARKER, writeUpgradePendingMarker, clearUpgradePendingMarker, readUpgradePendingMarker };