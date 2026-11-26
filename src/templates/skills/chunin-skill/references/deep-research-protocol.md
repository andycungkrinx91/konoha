---
name: chunin-skill/deep-research-protocol
description: Detailed cache-first deep research loop, cited report schema, and Framer Marketplace REA SOP for Chunin.
---

# Chunin: Deep Research Loop & Report Schema Reference

## SOP 4: Cache-First Deep Research Loop (`src/mcp/chunin_knowledge.js`)
1. **Retrieve before searching**: Query local `chunin_knowledge` for top 5 references (hybrid FTS5 + vector + cross-encoder rerank). Seed `visitedUrls` and `learnings`. Skip only if `use_knowledge_cache: false`.
2. **Search net-new only**: Call `konoha.web_search` with `exclude_urls` set to retrieved canonical URLs and take top 3 net-new results. Canonicalization normalizes https, lowercase host, drops `utm_*`/`fbclid`/`gclid`, sorts query, removes trailing slash and `index.html`.
3. **Deduplicate before storing**: Drop learnings matching `content_hash`, known canonical URL, or `>= 0.90` mean-centered cosine similarity.
4. **Single batched write**: Embed surviving learnings via one `embedBatch` call and insert in one prepared transaction.
5. **Recurse**: `breadth` (default 3, max 5), `depth` (default 2, max 3), `nextBreadth = ceil(breadth / 2)`. Discard raw page bodies after extraction.
6. **Graceful degradation**: If semantic runtime is unavailable, fall back to FTS -> recent rows without failing.

## SOP 5: Cited Technical Intel Report Schema

```markdown
# Technical Intelligence Report: [Subject]

## Executive Summary
[2-4 sentence synthesis answering the core technical question]

## Key Findings & Verified Facts
- **[Finding Title]**: [Evidence-backed explanation with citation [1]]

## API & Specification Matrix
| Parameter / Feature | Supported Versions | Specification / Standard | Caveats |
|---|---|---|---|

## Implementation Code Patterns
\`\`\`[language]
// Minimal verified snippet from primary docs
\`\`\`

## Potential Pitfalls & Breaking Changes
- [Known incompatibilities, deprecations, security warnings]

## Citations & Primary Sources
1. [Source Title](https://example.com/spec) — [Authority], Accessed [YYYY-MM-DD].
```

## SOP 8: Playwright-Based Framer Marketplace REA (`framer_marketplace_rea.js`)
When Jonin requires visual/structural inspiration from Framer Marketplace, run `framer_marketplace_rea.js` using headless Playwright to extract layout hierarchy, typography, and motion patterns as structured JSON for `build_from_text`.
