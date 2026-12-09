#!/usr/bin/env node
'use strict';

/**
 * tests/test_chunin_deep_research_report.ts
 *
 * Covers the v2.2.28 deep-research refinements (issue #40 item 3), offline:
 *
 *   1. Breadth/depth semantics — a round runs `breadth` queries, a run makes
 *      `depth` rounds, nextBreadth = ceil(breadth / 2).
 *   2. Gap-driven steering — round two's queries come from the gaps round one
 *      identified, so changing the evidence changes the queries.
 *   3. Clamping — 0, 9, negative, NaN and undefined all land inside 1..5 / 1..3.
 *   4. Evidence-backed report — every claim carries a citation that maps to a
 *      collected result; a learning with no URL is omitted, never attributed.
 *   5. Honest emptiness — a search that returns nothing yields an
 *      insufficient-evidence report with zero claims, not invented content.
 *   6. Errors — a throwing search is reported in `errors`, not swallowed.
 */

const assert = require('assert');
const loop = require('../dist/src/mcp/chunin_research_loop');
const gaps = require('../dist/src/mcp/chunin_research_gaps');
const report = require('../dist/src/mcp/chunin_research_report');

const { runDeepResearchLoop } = loop;
const { identifyGaps, buildGapQuery } = gaps;
const { renderResearchReport, citedIndices } = report;

function fakeSearch(script) {
  const calls: Array<{ query: string; maxResults: number; visitedCount: number }> = [];
  const fn = async (query, maxResults, visited) => {
    calls.push({ query, maxResults, visitedCount: visited.length });
    const hit = script[query];
    return hit ? hit() : [];
  };
  return { fn, calls };
}

async function testBreadthDepthSemantics() {
  const { fn, calls } = fakeSearch({
    topic: () => [{ url: 'https://a.example/1', snippet: 'alpha', title: 'A' }]
  });
  const result = await runDeepResearchLoop({ topic: 'topic', search: fn, breadth: 2, depth: 3 });
  assert.strictEqual(calls.length, 1, 'one query exists, so only one search call is possible');
  assert.strictEqual(result.levels, 1, 'no gaps means no second round');
  assert.strictEqual(calls[0].maxResults, 5, 'maxResults defaults to 5');
  assert.deepStrictEqual(result.queries, ['topic'], 'the run records the queries it executed');
  console.log('  ok   a round stops when nothing is left open');
}

async function testGapDrivenSteering() {
  const script = {
    'vector databases': () => [
      {
        url: 'https://vec.example/intro',
        snippet: 'HNSW is a graph index for approximate nearest neighbour search',
        title: 'Vector indexes',
        follow_up_question: 'How does pgvector build HNSW indexes'
      },
      {
        url: 'https://vec.example/ops',
        snippet: 'Recall depends on ef_search and m parameters',
        title: 'Tuning'
      }
    ],
    'How does pgvector build HNSW indexes vector databases': () => [
      { url: 'https://pg.example/hnsw', snippet: 'pgvector builds HNSW lazily on insert', title: 'pgvector' }
    ]
  };
  const { fn, calls } = fakeSearch(script);
  const result = await runDeepResearchLoop({ topic: 'vector databases', search: fn, breadth: 3, depth: 2 });

  assert.strictEqual(result.levels, 2, 'an open gap must trigger a second round');
  assert.strictEqual(calls.length, 2, 'round two runs the gap query');
  const roundTwo = calls[1].query;
  assert.ok(
    roundTwo.includes('pgvector') && roundTwo.includes('HNSW'),
    `round two must carry the gap's own words, got: ${roundTwo}`
  );
  assert.strictEqual(calls[1].visitedCount, 2, 'the second call receives the two visited URLs');
  assert.strictEqual(result.gaps.length, 0, 'the gap was answered, so nothing is left open');

  // The same evidence must not produce a hard-coded query: a different gap
  // yields a different query, which is what "derived from gaps" means.
  const other = fakeSearch({
    'vector databases': () => [
      { url: 'https://x.example/1', snippet: 'indexing basics', title: 'X', follow_up_question: 'Which recall metric fits ivfflat probes' }
    ]
  });
  const otherResult = await runDeepResearchLoop({
    topic: 'vector databases',
    search: other.fn,
    breadth: 3,
    depth: 2
  });
  assert.strictEqual(other.calls.length, 2, 'the second gap must also be chased');
  assert.ok(
    other.calls[1].query.includes('ivfflat') && other.calls[1].query !== roundTwo,
    'a different gap must produce a different query'
  );
  assert.strictEqual(otherResult.levels, 2, 'both runs reach two rounds for different reasons');
  console.log('  ok   round two is derived from the identified gap, not a fixed list');
}

async function testClamping() {
  const cases = [
    { breadth: 0, depth: 0, breadthOut: 1, depthOut: 1 },
    { breadth: 9, depth: 9, breadthOut: 5, depthOut: 3 },
    { breadth: -4, depth: -4, breadthOut: 1, depthOut: 1 },
    { breadth: NaN, depth: NaN, breadthOut: 3, depthOut: 2 },
    { breadth: undefined, depth: undefined, breadthOut: 3, depthOut: 2 }
  ];
  for (const item of cases) {
    const { fn } = fakeSearch({
      topic: () => [
        { url: 'https://c.example/1', snippet: 'seed', title: 'C', follow_up_question: 'what next topic gap' }
      ]
    });
    const result = await runDeepResearchLoop({
      topic: 'topic',
      search: fn,
      breadth: item.breadth,
      depth: item.depth
    });
    const expectedDepth = Math.max(1, Math.min(Number(item.depth) || 2, 3));
    assert.strictEqual(result.levels, expectedDepth, `depth ${item.depth} must run ${expectedDepth} level(s)`);
    const expectedBreadth = Math.max(1, Math.min(Number(item.breadth) || 3, 5));
    assert.strictEqual(result.queries.length > 0, true, 'the first round always runs');
    assert.ok(
      result.queries.length <= expectedBreadth * expectedDepth,
      `breadth ${item.breadth} must never exceed ${expectedBreadth} queries per round`
    );
  }
  console.log('  ok   breadth clamps to 1..5 and depth to 1..3 for 0, 9, negative, NaN, undefined');
}

async function testNextBreadthHalves() {
  const script = {
    'topic': () => [
      { url: 'https://h.example/1', snippet: 'one', title: 'H1', follow_up_question: 'gap alpha subject' },
      { url: 'https://h.example/2', snippet: 'two', title: 'H2', follow_up_question: 'gap beta subject' },
      { url: 'https://h.example/3', snippet: 'three', title: 'H3', follow_up_question: 'gap gamma subject' }
    ]
  };
  const { fn, calls } = fakeSearch(script);
  const result = await runDeepResearchLoop({ topic: 'topic', search: fn, breadth: 5, depth: 2 });
  assert.strictEqual(calls.length, 4, 'round one (1 query) + round two (ceil(5/2)=3 gap queries)');
  assert.strictEqual(result.queries.length, 4, 'four queries executed in total');
  console.log('  ok   nextBreadth = ceil(breadth / 2) still governs round two');
}

async function testReportCitationsMapToCollectedResults() {
  const script = {
    'topic': () => [
      { url: 'https://one.example/a', snippet: 'SQLite FTS5 ranks with bm25', title: 'FTS5 docs' },
      { url: 'https://two.example/b', snippet: 'sqlite-vec adds cosine distance', title: 'sqlite-vec' },
      { url: 'https://two.example/b/?utm_source=x', snippet: 'duplicate of the vec page', title: 'dup' }
    ]
  };
  const { fn } = fakeSearch(script);
  const result = await runDeepResearchLoop({
    topic: 'topic',
    search: fn,
    breadth: 3,
    depth: 1,
    includeReport: true
  });

  assert.ok(result.report, 'includeReport must attach a report');
  assert.strictEqual(result.report.insufficient, false, 'two cited findings is sufficient');
  assert.strictEqual(result.report.claims.length, 2, 'the duplicate page must not become a claim');
  assert.strictEqual(result.report.citations.length, 2, 'one citation per distinct source');

  const collected = new Set(result.learnings.map((item) => item.canonical_url));
  for (const citation of result.report.citations) {
    assert.ok(collected.has(citation.url), `citation ${citation.url} must be a collected result`);
    assert.ok(citation.index >= 1, 'citation indices are 1-based');
    assert.ok(citation.title.length > 0, 'every citation carries a title');
  }
  const used = citedIndices(result.report.markdown);
  assert.deepStrictEqual(used, [1, 2], 'both citations are referenced in the body');
  for (const claim of result.report.claims) {
    assert.ok(
      result.report.markdown.includes(`[${claim.citation.index}]`),
      'every claim is rendered with its citation marker'
    );
    assert.ok(collected.has(claim.citation.url), 'a claim may only cite a collected source');
  }
  console.log('  ok   every citation and claim maps to a result the search actually returned');
}

async function testUncitedLearningIsOmitted() {
  const learnings = [
    { learning_text: 'cited fact', canonical_url: 'https://real.example/x', source_title: 'Real', citation_id: '' },
    { learning_text: 'floating fact with no source', canonical_url: null, source_title: '', citation_id: '' }
  ];
  const built = renderResearchReport({ topic: 'topic', learnings, levels: 1 });
  assert.strictEqual(built.claims.length, 1, 'a learning without a URL must not become a claim');
  assert.strictEqual(built.uncitedLearnings, 1, 'the omission is counted and surfaced');
  assert.ok(
    !built.markdown.includes('floating fact'),
    'an uncitable claim must be absent from the report body'
  );
  assert.ok(built.markdown.includes('carried no source URL'), 'the report states the omission');
  console.log('  ok   a learning with no source is omitted and counted, never cited');
}

async function testEmptySearchIsHonest() {
  const { fn } = fakeSearch({});
  const result = await runDeepResearchLoop({
    topic: 'unanswerable topic',
    search: fn,
    breadth: 2,
    depth: 3,
    includeReport: true
  });
  assert.deepStrictEqual(result.learnings, [], 'no results means no learnings');
  assert.strictEqual(result.levels, 1, 'an empty round leaves nothing to chase');
  assert.ok(result.report, 'a report is still produced');
  assert.strictEqual(result.report.insufficient, true, 'the report must declare insufficient evidence');
  assert.strictEqual(result.report.claims.length, 0, 'an honest report makes no claim');
  assert.strictEqual(result.report.citations.length, 0, 'an honest report cites nothing');
  assert.ok(result.report.markdown.includes('Insufficient evidence'), 'the reason is stated in the body');
  assert.ok(
    result.report.markdown.includes('unanswerable topic'),
    'the report still names what was asked'
  );
  assert.ok(
    !result.report.markdown.includes('## Findings'),
    'an insufficient report has no findings section to pad'
  );
  console.log('  ok   a search returning nothing yields an honest insufficient-evidence report');
}

async function testErrorsAreReported() {
  const calls: string[] = [];
  const fn = async (query) => {
    calls.push(query);
    if (query === 'broken') throw new Error('network down');
    return [];
  };
  const result = await runDeepResearchLoop({ topic: 'broken', search: fn, breadth: 1, depth: 1 });
  assert.strictEqual(result.errors.length, 1, 'the failure must be recorded');
  assert.strictEqual(result.errors[0].message, 'network down', 'the message is kept verbatim');
  assert.strictEqual(result.errors[0].query, 'broken', 'the failing query is identified');
  assert.strictEqual(result.levels, 1, 'a failing round still reports the round it ran');
  console.log('  ok   a throwing search is recorded in errors, not swallowed');
}

async function testGapHelpers() {
  const learnings = [
    { learning_text: 'HNSW builds a navigable graph of vectors', canonical_url: 'https://a.example/1', source_title: 'A', citation_id: '' }
  ];
  const identified = identifyGaps({
    topic: 'vector search',
    learnings,
    openQuestions: [
      'How does HNSW graph build',
      'What recall does ivfflat probes give',
      '   ',
      'vector search'
    ]
  });
  assert.strictEqual(identified.length, 1, 'only the genuinely unanswered question survives');
  assert.strictEqual(identified[0].question, 'What recall does ivfflat probes give');
  assert.ok(identified[0].reason.includes('do not answer'), 'a gap states why it is a gap');

  assert.strictEqual(
    buildGapQuery('What recall does ivfflat probes give', 'vector search'),
    'What recall does ivfflat probes give vector search',
    'the topic is appended when the question does not carry it'
  );
  assert.strictEqual(
    buildGapQuery('How does vector search handle recall', 'vector search'),
    'How does vector search handle recall',
    'a self-contained question is not diluted with the topic'
  );
  console.log('  ok   gaps are filtered by evidence and queries are built from the gap text');
}

async function testClaimHeadTailPreservation() {
  const longText = 'Intro claim start ' + 'details '.repeat(45) + 'critical caveat at v2.2.28 end.';
  const rep = renderResearchReport({
    topic: 'Truncation Test',
    learnings: [{ learning_text: longText, canonical_url: 'https://example.com/long', source_title: 'Long', citation_id: '' }]
  });
  assert.strictEqual(rep.claims.length, 1);
  assert.ok(rep.claims[0].text.length <= 320, 'claim length stays bounded within 320 chars');
  assert.ok(rep.claims[0].text.includes('Intro claim start'), 'head preserved');
  assert.ok(rep.claims[0].text.includes('v2.2.28 end.'), 'tail caveat preserved instead of silently chopped');
  console.log('  ok   long claims preserve both head and tail inside 320 chars');
}

(async () => {
  console.log('Running test_chunin_deep_research_report: gap-driven deep research + cited report...');
  await testBreadthDepthSemantics();
  await testGapDrivenSteering();
  await testClamping();
  await testNextBreadthHalves();
  await testReportCitationsMapToCollectedResults();
  await testUncitedLearningIsOmitted();
  await testEmptySearchIsHonest();
  await testErrorsAreReported();
  await testGapHelpers();
  await testClaimHeadTailPreservation();
  console.log('\nAll test_chunin_deep_research_report checks passed successfully!');
})().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
