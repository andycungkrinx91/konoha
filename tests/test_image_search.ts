#!/usr/bin/env node
'use strict';

/**
 * Independent DuckDuckGo image_search tool (`src/mcp/image_search.ts`).
 *
 * Asserts the mandated URL format is preserved verbatim, results parse into the
 * image-shaped payload, and failures are reported without throwing.
 */

const assert = require('assert');

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => unknown) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL ${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function run() {
  console.log('image_search tool');
  const imageSearch = require('../dist/src/mcp/image_search');

  await test('buildImagesUrl preserves the mandated DuckDuckGo Images format', () => {
    const url = imageSearch.buildImagesUrl('forest background 2d');
    assert.strictEqual(
      url,
      'https://duckduckgo.com/?q=forest+background+2d&iar=images&iaf=license%3AShare&t=h_',
      `unexpected URL format: ${url}`
    );
  });

  await test('extractVqd reads the token from the page shell and buildResultsUrl keeps the format', () => {
    const vqd = imageSearch.extractVqd('<script>vqd=4-214250139896959451267803449242449047067&i=...</script>');
    assert.strictEqual(vqd, '4-214250139896959451267803449242449047067');
    assert.strictEqual(
      imageSearch.buildResultsUrl('forest background 2d', 'vqd-1'),
      'https://duckduckgo.com/i.js?l=us-en&o=json&q=forest+background+2d&vqd=vqd-1&f=,,,&iaf=license%3AShare&p=1'
    );
    assert.strictEqual(imageSearch.extractVqd('no token here'), null);
  });

  await test('parseIjsResults maps the i.js JSON into image results', () => {
    const payload = JSON.stringify([
      { title: 'Forest', image: 'https://img.example/a.jpg', thumbnail: 'https://img.example/a_t.jpg', url: 'https://page.example/a', width: 800, height: 600 },
      { title: 'Dup', image: 'https://img.example/a.jpg' },
      { title: 'No image' }
    ]);
    const results = imageSearch.parseIjsResults(payload, 5);
    assert.strictEqual(results.length, 1);
    assert.strictEqual(results[0].image_url, 'https://img.example/a.jpg');
    assert.strictEqual(results[0].thumbnail_url, 'https://img.example/a_t.jpg');
    assert.strictEqual(results[0].source_page, 'https://page.example/a');
    assert.strictEqual(imageSearch.parseIjsResults('not json', 5).length, 0);
  });

  await test('parseImageTiles extracts image results from tile HTML', () => {
    const html = `
      <div class="tile tile--img"><div><div>
        <img src="https://external-content.duckduckgo.com/iu/?u=https%3A%2F%2Fexample.com%2Fa.jpg" class="tile--image tile--img__image">
        <div class="tile--img__title">Forest background</div>
      </div></div></div>
      <div class="tile tile--img"><div><div>
        <img src="https://external-content.duckduckgo.com/iu/?u=https%3A%2F%2Fexample.com%2Fb.jpg" class="tile--image tile--img__image">
        <div class="tile--img__title">Forest 2d</div>
      </div></div></div>`;
    const results = imageSearch.parseImageTiles(html, 5);
    assert.strictEqual(results.length, 2);
    assert.strictEqual(results[0].image_url, 'https://external-content.duckduckgo.com/iu/?u=https%3A%2F%2Fexample.com%2Fa.jpg');
    assert.strictEqual(results[0].title, 'Forest background');
    assert.strictEqual(results[0].source, 'DuckDuckGo Images');
  });

  await test('parseImageTiles dedupes and caps at num', () => {
    const tiles = Array.from({ length: 8 }, (_, i) => `
      <div class="tile tile--img"><div><div>
        <img src="https://x.example/${i}.jpg" class="tile--img__image">
        <div class="tile--img__title">T${i}</div>
      </div></div></div>`).join('');
    const results = imageSearch.parseImageTiles(tiles + tiles, 5);
    assert.strictEqual(results.length, 5);
    assert.strictEqual(new Set(results.map((r) => r.image_url)).size, 5);
  });

  await test('runImageSearch rejects an empty query without throwing', async () => {
    const res = JSON.parse(await imageSearch.runImageSearch(''));
    assert.strictEqual(res.status, 'error');
    assert.ok(res.message);
  });

  await test('runImageSearch returns a success payload in deterministic-mock mode', async () => {
    const prevOffline = process.env.KONOHA_OFFLINE_SEARCH;
    process.env.KONOHA_OFFLINE_SEARCH = '1';
    try {
      const res = JSON.parse(await imageSearch.runImageSearch('forest background 2d', 5));
      assert.strictEqual(res.status, 'success');
      assert.ok(res.results_count >= 1 && res.results_count <= 5);
      for (const r of res.results) {
        assert.ok(r.image_url.startsWith('https://'), 'image_url must be absolute');
        assert.strictEqual(r.source, 'DuckDuckGo Images');
      }
    } finally {
      if (prevOffline === undefined) delete process.env.KONOHA_OFFLINE_SEARCH;
      else process.env.KONOHA_OFFLINE_SEARCH = prevOffline;
    }
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
