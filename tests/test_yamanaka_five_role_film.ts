#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db.ts');

const assert = require('assert');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const fiveRoleFilm = require(path.join(ROOT, 'dist', 'src', 'workflow', 'yamanaka', 'five_role_film'));

async function main() {
  console.log('Running test_yamanaka_five_role_film.ts...');

  for (const id of ['yamanaka', 'yamanaka:ino', 'yamanaka:inoichi', 'yamanaka:sai', 'yamanaka:inojin']) {
    assert(fiveRoleFilm.YAMANAKA_VIDEO_SOULS[id], `missing soul ${id}`);
  }
  assert.strictEqual(fiveRoleFilm.YAMANAKA_VIDEO_SOULS['yamanaka:ino'].vision_api_allowed, false);

  const app = fiveRoleFilm.buildFiveRoleFilmGraph();
  const clean = await app.invoke(
    { threadId: 't_clean', soundLanguage: 'ja', translateTo: 'id' },
    { configurable: { thread_id: 't_clean' } }
  );
  assert.strictEqual(clean.deliveryStatus, 'delivered_pending_human_signoff');
  assert.strictEqual(clean.qaPassed, true);
  assert(clean.handoffs.length >= 4);

  const bad = await app.invoke(
    { threadId: 't_bad', soundLanguage: 'xx', translateTo: 'id' },
    { configurable: { thread_id: 't_bad' } }
  );
  assert.strictEqual(bad.deliveryStatus, 'failed_invalid_input');
  assert.strictEqual(bad.remediationAttempts, 0);

  const rem = await app.invoke(
    { threadId: 't_rem', soundLanguage: 'ja', translateTo: 'id', skipImagePrep: true, injectedDefectStage: 'audio' },
    { configurable: { thread_id: 't_rem' } }
  );
  assert.strictEqual(rem.remediationAttempts, 1);
  assert.strictEqual(rem.affectedStage, 'audio');
  assert.strictEqual(rem.deliveryStatus, 'delivered_pending_human_signoff');

  console.log('test_yamanaka_five_role_film.ts PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
