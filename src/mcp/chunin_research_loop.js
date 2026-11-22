'use strict';

const { canonicalizeUrl } = require('../url_canonical');

function absorbResult(result, state, nextQueries) {
  const canonical = canonicalizeUrl(result && (result.url || result.link));
  const text = result && (result.snippet || result.description || result.learning_text);

  if (result && result.follow_up_question) {
    const question = String(result.follow_up_question).trim();
    if (question) {
      nextQueries.push(question);
      if (!state.followUpQuestions.includes(question)) state.followUpQuestions.push(question);
    }
  }

  if (canonical && state.visitedSet.has(canonical)) return;
  if (canonical) {
    state.visitedSet.add(canonical);
    state.visitedUrls.push(canonical);
  }
  if (text && String(text).trim()) {
    state.learnings.push({
      learning_text: String(text).trim(),
      canonical_url: canonical,
      source_title: (result && (result.title || result.source_title)) || '',
      citation_id: (result && result.citation_id) || ''
    });
  }
}

async function collectLevel({ queries, search, maxResults, state }) {
  const nextQueries = [];
  for (const query of queries) {
    let results = [];
    try {
      results = (await search(query, maxResults, state.visitedUrls.slice())) || [];
    } catch (_) {
      results = [];
    }
    for (const result of results) {
      absorbResult(result, state, nextQueries);
    }
  }
  return nextQueries;
}

async function runDeepResearchLoop({ topic, search, breadth = 3, depth = 2, maxResults = 5 } = {}) {
  const clampedBreadth = Math.max(1, Math.min(Number(breadth) || 3, 5));
  const clampedDepth = Math.max(1, Math.min(Number(depth) || 2, 3));
  const state = {
    learnings: [],
    followUpQuestions: [],
    visitedUrls: [],
    visitedSet: new Set()
  };
  let currentQueries = [topic];
  let currentBreadth = clampedBreadth;
  let levels = 0;

  for (let level = 0; level < clampedDepth; level++) {
    const nextQueries = await collectLevel({
      queries: currentQueries.slice(0, currentBreadth),
      search,
      maxResults,
      state
    });
    levels += 1;
    if (!nextQueries.length || level + 1 >= clampedDepth) break;
    currentBreadth = Math.ceil(currentBreadth / 2);
    currentQueries = nextQueries;
  }

  return {
    learnings: state.learnings,
    followUpQuestions: state.followUpQuestions,
    visitedUrls: state.visitedUrls,
    levels
  };
}

module.exports = {
  runDeepResearchLoop
};
