#!/usr/bin/env node
'use strict';

require('./helpers/isolate_db');

const assert = require('assert');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const videoV4 = require(path.join(ROOT, 'dist', 'workflow', 'yamanaka', 'video_v4'));

const DUCKLING_SPEC = {
  title: 'Kawa no Chiisana Ahiru (Little Duckling River Journey)',
  version: '4.0',
  biome: 'river_meadow',
  fps: 24,
  totalFrames: 576,
  aiImageGeneration: false,
  waterWakePhysics: true,
  characters: [
    { id: '01_mother_duck', name: 'Sora (Mother Duck)', species: 'mother_duck', sourceType: 'procedural_svg', pitchShift: 0.96 },
    { id: '02_duckling', name: 'Koko (Little Duckling)', species: 'duckling', sourceType: 'procedural_svg', pitchShift: 1.24 },
  ],
  shots: [
    { id: 1, name: 'morning_river_glide', a: 0, b: 144, light: 'day' },
    { id: 2, name: 'rapids_playful_splash', a: 144, b: 288, light: 'day' },
    { id: 3, name: 'mother_rescue_nudge', a: 288, b: 432, light: 'day' },
    { id: 4, name: 'golden_river_finale', a: 432, b: 576, light: 'golden' },
  ],
  cues: [
    { id: 's1_koko', speaker: '02_duckling', start: 0.8, end: 3.4 },
    { id: 's1_sora', speaker: '01_mother_duck', start: 3.8, end: 5.7 },
    { id: 's2_koko', speaker: '02_duckling', start: 7.0, end: 10.6 },
    { id: 's3_sora', speaker: '01_mother_duck', start: 12.6, end: 16.4 },
    { id: 's4_koko', speaker: '02_duckling', start: 18.6, end: 20.8 },
    { id: 's4_sora', speaker: '01_mother_duck', start: 21.1, end: 23.4 },
  ],
};

async function main() {
  console.log('Running test_yamanaka_video_v4.js...');

  for (const id of ['yamanaka', 'yamanaka:chunin', 'yamanaka:ino', 'yamanaka:inoichi', 'yamanaka:sai', 'yamanaka:inojin']) {
    assert(videoV4.YAMANAKA_V4_SOULS[id], `missing v4 soul ${id}`);
  }
  assert.strictEqual(videoV4.YAMANAKA_V4_SOULS['yamanaka:ino'].vision_api_allowed, false);

  const validRefs = [
    {
      role: 'mother_duck',
      title: 'File:Female mallard swimming in clear water.jpg',
      creator: 'Salwa Farwaneh Dameh',
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Female_mallard_swimming_in_clear_water.jpg',
      assetUrl: 'https://upload.wikimedia.org/wikipedia/commons/b/b7/Female_mallard_swimming_in_clear_water.jpg',
      license: 'CC0 1.0',
      attribution: 'None required (CC0 1.0); credited for provenance',
      editable: true,
      suitability: 'Unobstructed female mallard hen swimming',
    },
  ];
  assert.strictEqual(videoV4.validateChuninReferenceManifest(validRefs, ['mother_duck']).ok, true);
  assert.strictEqual(
    videoV4.validateChuninReferenceManifest([{ ...validRefs[0], license: 'CC BY-ND 4.0' }], ['mother_duck']).ok,
    false,
  );

  const valid = videoV4.validateStorySpecV4(DUCKLING_SPEC);
  assert.strictEqual(valid.ok, true, `Expected valid StorySpecV4: ${valid.problems.join('; ')}`);
  assert.strictEqual(valid.durationSeconds, 24);
  assert.deepStrictEqual(valid.speakers.sort(), ['01_mother_duck', '02_duckling']);

  const badSpec = { ...DUCKLING_SPEC, aiImageGeneration: true };
  assert.strictEqual(videoV4.validateStorySpecV4(badSpec).ok, false);

  const app = videoV4.buildYamanakaVideoV4Graph();
  const clean = await app.invoke(
    { threadId: 'v4_duck_clean', storySpec: DUCKLING_SPEC, references: validRefs, soundLanguage: 'ja', translateTo: 'id' },
    { configurable: { thread_id: 'v4_duck_clean' } },
  );
  assert.strictEqual(clean.deliveryStatus, 'delivered_pending_human_signoff');
  assert.strictEqual(clean.qaPassed, true);
  assert.strictEqual(clean.storyValidation.ok, true);
  assert.strictEqual(clean.stageStatus.chunin_reference_search, 'completed');
  assert.strictEqual(clean.referenceValidation.ok, true);
  assert(clean.handoffs.some((h) => h.source_agent === 'yamanaka:chunin' && h.target_agent === 'yamanaka'));
  assert(clean.handoffs.length >= 6);

  const badRefRun = await app.invoke(
    {
      threadId: 'v4_duck_bad_ref',
      storySpec: DUCKLING_SPEC,
      references: [{ ...validRefs[0], license: 'CC BY-ND 4.0' }],
      soundLanguage: 'ja',
      translateTo: 'id',
    },
    { configurable: { thread_id: 'v4_duck_bad_ref' } },
  );
  assert.strictEqual(badRefRun.deliveryStatus, 'failed_invalid_reference');
  assert.strictEqual(badRefRun.stageStatus.chunin_reference_search, 'failed');

  const badInput = await app.invoke(
    { threadId: 'v4_duck_bad', storySpec: badSpec, soundLanguage: 'ja', translateTo: 'id' },
    { configurable: { thread_id: 'v4_duck_bad' } },
  );
  assert.strictEqual(badInput.deliveryStatus, 'failed_invalid_input');
  assert.strictEqual(badInput.remediationAttempts, 0);

  const remShot = await app.invoke(
    {
      threadId: 'v4_duck_rem_shot',
      storySpec: DUCKLING_SPEC,
      soundLanguage: 'ja',
      translateTo: 'id',
      skipImagePrep: true,
      injectedDefectStage: 'render_shot',
      injectedTargetShot: 2,
    },
    { configurable: { thread_id: 'v4_duck_rem_shot' } },
  );
  assert.strictEqual(remShot.remediationAttempts, 1);
  assert.strictEqual(remShot.affectedStage, 'render_shot');
  assert.strictEqual(remShot.targetShot, 2);
  assert.strictEqual(remShot.deliveryStatus, 'delivered_pending_human_signoff');

  console.log('test_yamanaka_video_v4.js PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
