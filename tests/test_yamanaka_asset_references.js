'use strict';

/**
 * Asset-reference stage tests: licence policy, entry validation, the art-stage handoff and
 * the shipped duck docket. No network and no model call: everything here is a pure function
 * over the docket, so the suite is deterministic.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const {
  MIN_SUITABILITY_CHARS,
  buildArtStageHandoff,
  formatAssetContext,
  loadAssetDocket,
  nodeAssetReferences,
  normalizeLicense,
  validateAssetReference
} = require('../dist/src/workflow/yamanaka/asset_reference_stage');

const DOCKET_PATH = path.join(__dirname, '..', 'src', 'workflow', 'yamanaka', 'references', 'duck-art-docket.json');

function baseEntry(overrides = {}) {
  return {
    role: 'mother_duck',
    title: 'Female mallard swimming in clear water',
    creator: 'Salwa Farwaneh Dameh',
    sourceUrl: 'https://commons.wikimedia.org/wiki/File:Female_mallard_swimming_in_clear_water.jpg',
    assetUrl: 'https://upload.wikimedia.org/wikipedia/commons/b/b7/Female_mallard_swimming_in_clear_water.jpg',
    license: 'CC0 1.0',
    attribution: '',
    editable: true,
    resolution: '2048x1536',
    suitability: 'Female mallard, swimming, unobstructed, usable as a cutout at animation scale.',
    ...overrides
  };
}

let count = 0;
function check(label, fn) {
  fn();
  count += 1;
}

// --- licence normalisation ---------------------------------------------------
check('CC0 spellings normalise to one key', () => {
  for (const spelling of ['CC0 1.0', 'cc0', 'CC0', 'Creative Commons Zero, Public Domain Dedication']) {
    assert.strictEqual(normalizeLicense(spelling), 'cc0-1.0', `failed for "${spelling}"`);
  }
});

check('public domain and CC BY spellings normalise', () => {
  assert.strictEqual(normalizeLicense('Public domain'), 'public-domain');
  assert.strictEqual(normalizeLicense('Public domain (U.S. federal government work)'), 'public-domain');
  assert.strictEqual(normalizeLicense('CC BY 4.0'), 'cc-by-4.0');
  assert.strictEqual(normalizeLicense('CC BY-SA 3.0'), 'cc-by-sa-3.0');
});

check('rejected licences still normalise, so the policy can name them', () => {
  assert.strictEqual(normalizeLicense('CC BY-ND 4.0'), 'cc-by-nd-4.0');
  assert.strictEqual(normalizeLicense('CC BY-NC 4.0'), 'cc-by-nc-4.0');
});

check('an unknown licence does not normalise', () => {
  assert.strictEqual(normalizeLicense('All rights reserved'), null);
  assert.strictEqual(normalizeLicense(''), null);
});

// --- single entry validation -------------------------------------------------
check('a clean CC0 entry validates', () => {
  const result = validateAssetReference(baseEntry());
  assert.strictEqual(result.ok, true, `unexpected errors: ${result.errors.join('; ')}`);
  assert.strictEqual(result.value.licenseKey, 'cc0-1.0');
  assert.strictEqual(result.value.attributionRequired, false);
  assert.strictEqual(result.value.shareAlike, false);
});

check('every required field is reported at once, not one per run', () => {
  const result = validateAssetReference({ role: 'mother_duck' });
  assert.strictEqual(result.ok, false);
  for (const field of ['title', 'creator', 'sourceUrl', 'assetUrl', 'license', 'suitability']) {
    assert.ok(
      result.errors.some((error) => error.includes(field)),
      `"${field}" is missing from the errors: ${result.errors.join('; ')}`
    );
  }
});

check('a non-http asset URL is refused', () => {
  const result = validateAssetReference(baseEntry({ assetUrl: 'file:///tmp/duck.jpg' }));
  assert.strictEqual(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes('assetUrl')));
});

check('an entry that is not marked editable is refused', () => {
  const result = validateAssetReference(baseEntry({ editable: false }));
  assert.strictEqual(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes('editable')));
});

check('a no-derivatives licence is refused with the reason', () => {
  const result = validateAssetReference(baseEntry({ license: 'CC BY-ND 4.0' }));
  assert.strictEqual(result.ok, false);
  assert.ok(
    result.errors.some((error) => error.includes('rejected') && error.includes('no-derivatives')),
    `got: ${result.errors.join('; ')}`
  );
});

check('a non-commercial licence is refused', () => {
  const result = validateAssetReference(baseEntry({ license: 'CC BY-NC 4.0' }));
  assert.strictEqual(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes('non-commercial')));
});

check('an attribution licence fails without an attribution string', () => {
  const result = validateAssetReference(baseEntry({ license: 'CC BY 4.0', attribution: '' }));
  assert.strictEqual(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes('attribution')));
});

check('an attribution licence passes once the attribution is present', () => {
  const result = validateAssetReference(
    baseEntry({ license: 'CC BY 4.0', attribution: '"Female mallard" by Salwa Farwaneh Dameh, CC BY 4.0' })
  );
  assert.strictEqual(result.ok, true, `unexpected errors: ${result.errors.join('; ')}`);
  assert.strictEqual(result.value.attributionRequired, true);
});

check('share-alike is flagged so the derived artwork inherits it', () => {
  const result = validateAssetReference(
    baseEntry({ license: 'CC BY-SA 3.0', attribution: '"Female Mallard swimming, side" by Joe Mabel, CC BY-SA 3.0' })
  );
  assert.strictEqual(result.ok, true, `unexpected errors: ${result.errors.join('; ')}`);
  assert.strictEqual(result.value.shareAlike, true);
});

check('a suitability note too short to review is refused', () => {
  const result = validateAssetReference(baseEntry({ suitability: 'good ducks' }));
  assert.strictEqual(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes(String(MIN_SUITABILITY_CHARS))));
});

check('a role that is not lower_snake_case is refused', () => {
  const result = validateAssetReference(baseEntry({ role: 'Mother Duck!' }));
  assert.strictEqual(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes('lower_snake_case')));
});

// --- docket handoff ----------------------------------------------------------
check('the handoff promotes one asset per role and keeps alternates aside', () => {
  const handoff = buildArtStageHandoff({
    subject: 'duck',
    entries: [
      baseEntry(),
      baseEntry({ title: 'Mallard swimming with its reflection', kind: 'alternate', resolution: '9000x6000' }),
      baseEntry({
        role: 'duckling',
        title: 'Ducklings swimming',
        creator: 'Mike Budd / USFWS',
        license: 'Public domain'
      })
    ]
  });
  assert.strictEqual(handoff.status, 'ok');
  assert.deepStrictEqual(
    handoff.promoted.map((asset) => asset.role),
    ['mother_duck', 'duckling']
  );
  assert.strictEqual(handoff.promoted[0].title, 'Female mallard swimming in clear water');
  assert.strictEqual(handoff.alternates.length, 1, 'the alternate is not promoted');
});

check('a rejected entry lands in rejected with its errors and does not stop the rest', () => {
  const handoff = buildArtStageHandoff({
    entries: [baseEntry(), baseEntry({ role: 'hills', license: 'CC BY-ND 4.0' })]
  });
  assert.strictEqual(handoff.status, 'partial');
  assert.strictEqual(handoff.promoted.length, 1);
  assert.strictEqual(handoff.rejected.length, 1);
  assert.strictEqual(handoff.rejected[0].role, 'hills');
  assert.ok(handoff.rejected[0].errors.length > 0);
});

check('an empty docket reports empty rather than ok', () => {
  const handoff = buildArtStageHandoff({ entries: [] });
  assert.strictEqual(handoff.status, 'empty');
  assert.strictEqual(handoff.contextBlock, '');
});

check('the attribution manifest carries only the assets that require it', () => {
  const handoff = buildArtStageHandoff({
    entries: [
      baseEntry(),
      baseEntry({
        role: 'reeds',
        title: 'Kans Grass',
        license: 'CC BY 4.0',
        attribution: '"Kans Grass" by BhuyanBhaskar, CC BY 4.0'
      })
    ]
  });
  assert.strictEqual(handoff.attributionManifest.length, 1);
  assert.strictEqual(handoff.attributionManifest[0].role, 'reeds');
  assert.ok(handoff.attributionManifest[0].attribution.includes('BhuyanBhaskar'));
});

check('the context block states the licence position and the attribution duty', () => {
  const handoff = buildArtStageHandoff({
    entries: [
      baseEntry({
        role: 'reeds',
        title: 'Kans Grass',
        license: 'CC BY 4.0',
        attribution: '"Kans Grass" by BhuyanBhaskar, CC BY 4.0'
      })
    ]
  });
  assert.ok(handoff.contextBlock.includes('reeds: Kans Grass'));
  assert.ok(handoff.contextBlock.includes('CC BY 4.0'));
  assert.ok(handoff.contextBlock.includes('Attribution must ship'));
  assert.ok(
    handoff.contextBlock.includes('rather than reproducing any single photograph'),
    'the block must keep the art stage from copying one photo verbatim'
  );
});

check('share-alike assets are called out in the context block', () => {
  const handoff = buildArtStageHandoff({
    entries: [
      baseEntry({
        role: 'mother_duck',
        license: 'CC BY-SA 3.0',
        attribution: '"Female Mallard swimming, side" by Joe Mabel, CC BY-SA 3.0'
      })
    ]
  });
  assert.ok(handoff.contextBlock.includes('share-alike'), 'a share-alike asset must warn about licence inheritance');
  assert.strictEqual(handoff.shareAlikeWarnings.length, 1);
});

check('an empty handoff formats to an empty context block', () => {
  assert.strictEqual(formatAssetContext(new Map(), [], []), '');
});

// --- the shipped duck docket -------------------------------------------------
check('the shipped duck docket loads and validates', () => {
  const docket = loadAssetDocket(DOCKET_PATH);
  assert.strictEqual(docket.subject, 'duckling river scene base artwork');
  assert.ok(Array.isArray(docket.entries) && docket.entries.length >= 8, 'the docket keeps its researched entries');
});

check('the shipped docket promotes the recommended mother duck and duckling', () => {
  const handoff = buildArtStageHandoff(loadAssetDocket(DOCKET_PATH));
  const roles = handoff.promoted.map((asset) => asset.role);
  assert.ok(roles.includes('mother_duck'), 'mother_duck must be promoted');
  assert.ok(roles.includes('duckling'), 'duckling must be promoted');
  const mother = handoff.promoted.find((asset) => asset.role === 'mother_duck');
  assert.strictEqual(mother.licenseKey, 'cc0-1.0', 'the recommended mother duck is the CC0 female mallard');
  const duckling = handoff.promoted.find((asset) => asset.role === 'duckling');
  assert.strictEqual(duckling.licenseKey, 'public-domain', 'the recommended duckling is the USFWS public-domain plate');
});

check('the shipped docket refuses the no-derivatives entry it deliberately records', () => {
  const handoff = buildArtStageHandoff(loadAssetDocket(DOCKET_PATH));
  const rejectedRoles = handoff.rejected.map((entry) => entry.role);
  assert.ok(rejectedRoles.includes('reeds'), 'the CC BY-ND reeds entry must be rejected');
  assert.strictEqual(
    handoff.promoted.filter((asset) => asset.licenseKey === 'cc-by-nd-4.0').length,
    0,
    'no no-derivatives asset may reach the art stage'
  );
});

check('every promoted duck-docket asset is editable and licence-clean', () => {
  const handoff = buildArtStageHandoff(loadAssetDocket(DOCKET_PATH));
  for (const asset of handoff.promoted) {
    assert.strictEqual(asset.editable, true, `${asset.role} must be editable`);
    assert.ok(asset.licenseKey, `${asset.role} must resolve to a known licence`);
    assert.ok(!asset.licenseKey.includes('-nd-'), `${asset.role} must not carry a no-derivatives licence`);
    assert.ok(!asset.licenseKey.includes('-nc-'), `${asset.role} must not carry a non-commercial licence`);
  }
});

// --- graph node --------------------------------------------------------------
check('the node skips without a docket instead of failing', () => {
  const previous = process.env.KONOHA_ASSET_DOCKET;
  delete process.env.KONOHA_ASSET_DOCKET;
  try {
    const result = nodeAssetReferences({});
    assert.strictEqual(result.assetReferenceStatus, 'skipped_no_docket');
    assert.deepStrictEqual(result.assetReferences, []);
  } finally {
    if (previous !== undefined) process.env.KONOHA_ASSET_DOCKET = previous;
  }
});

check('the node hands the validated docket to the art stage', () => {
  const result = nodeAssetReferences({ assetDocketPath: DOCKET_PATH });
  assert.strictEqual(result.assetReferenceStatus, 'partial');
  assert.ok(result.assetReferences.length > 0, 'promoted assets reach the art stage');
  assert.ok(result.assetReferenceContext.includes('Base artwork references'));
  assert.strictEqual(result.assetReferenceRejected.length, 1, 'the recorded CC BY-ND entry is reported rejected');
});

check('an unreadable docket is non-fatal', () => {
  const result = nodeAssetReferences({ assetDocketPath: path.join(__dirname, 'does-not-exist.json') });
  assert.strictEqual(result.assetReferenceStatus, 'unreadable');
  assert.deepStrictEqual(result.assetReferences, []);
});

check('the node reads the env var, so a run can opt in without a state field', () => {
  const previous = process.env.KONOHA_ASSET_DOCKET;
  process.env.KONOHA_ASSET_DOCKET = DOCKET_PATH;
  try {
    const result = nodeAssetReferences({});
    assert.ok(result.assetReferences.length > 0);
  } finally {
    if (previous === undefined) delete process.env.KONOHA_ASSET_DOCKET;
    else process.env.KONOHA_ASSET_DOCKET = previous;
  }
});

// --- wiring guards -----------------------------------------------------------
check('the asset_references node sits between image_search and object_brief', () => {
  const graph = fs.readFileSync(path.join(__dirname, '..', 'src', 'workflow', 'yamanaka', 'graph.ts'), 'utf8');
  assert.ok(graph.includes("require('./asset_reference_stage')"), 'graph.ts must load the stage');
  assert.ok(graph.includes("addNode('asset_references'"), 'graph.ts must register the node');
  assert.ok(graph.includes("addEdge('image_search', 'asset_references')"), 'the node must run after the image search stage');
  assert.ok(graph.includes("addEdge('asset_references', 'object_brief')"), 'the node must feed the brief stage');
});

check('the brief stage passes the asset context to the brief prompt', () => {
  const brief = fs.readFileSync(path.join(__dirname, '..', 'src', 'workflow', 'yamanaka', 'brief_stage.ts'), 'utf8');
  assert.ok(brief.includes('state.assetReferenceContext'), 'the brief must receive the licence-checked asset context');
});

check('graph state declares the asset channels', () => {
  const state = fs.readFileSync(path.join(__dirname, '..', 'src', 'workflow', 'yamanaka', 'state_annotation.ts'), 'utf8');
  for (const channel of ['assetDocketPath', 'assetReferences', 'assetAttributionManifest', 'assetReferenceStatus', 'assetReferenceContext']) {
    assert.ok(state.includes(`${channel}:`), `state_annotation.ts must declare ${channel}`);
  }
});

console.log(`test_yamanaka_asset_references: ${count} checks passed`);
