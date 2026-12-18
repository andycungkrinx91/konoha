---
name: improve-codebase-architecture
description: Scan a codebase for deepening opportunities, present them as a visual HTML report, then grill through whichever one you pick.
disable-model-invocation: true
---

# Improve Codebase Architecture

Surface architectural friction and propose **deepening opportunities** — refactors that turn shallow modules into deep ones. The aim is testability and AI-navigability.

This workflow uses a consistent architecture vocabulary and respects existing records:

- Use clear structural terms (**module**, **interface**, **depth**, **seam**, **adapter**, **leverage**, **locality**) and core principles (the deletion test, "the interface is the test surface", "one adapter = hypothetical seam, two = real"). Keep terminology precise rather than drifting loosely between "component," "service," "API," or "boundary."
- Use the repository's existing domain terminology (from code, schemas, and canonical docs) to name good seams; ADRs in `docs/adr/` record decisions this review should not re-litigate.

## Process

### 1. Explore

**Scope before you scan — YAGNI.** Deepening a module pays off by making future changes to it easier, so put extra weight on the parts of the codebase that have recently changed. Decide *where* to look before you look:

- If the user named a direction — a module, a subsystem, a pain point — take it, and skip the inference below.
- Otherwise, walk back a good stretch of the commit history (`git log --oneline`) to find the codebase's hot spots — the files and areas that keep coming up — and let those paths pull your attention first. If the changes are scattered with no clear hot spot, widen the net.

Read the repository's domain glossary or canonical architecture docs (if present) and any ADRs in `docs/adr/` touching the target area first.

Then delegate read-only exploration to `@genin` (`genin-skill`) to walk the codebase. Don't follow rigid heuristics — explore organically and note where you experience friction:

- Where does understanding one concept require bouncing between many small modules?
- Where are modules **shallow** — interface nearly as complex as the implementation?
- Where have pure functions been extracted just for testability, but the real bugs hide in how they're called (no **locality**)?
- Where do tightly-coupled modules leak across their seams?
- Which parts of the codebase are untested, or hard to test through their current interface?

Apply the **deletion test** to anything you suspect is shallow: would deleting it concentrate complexity, or just move it? A "yes, concentrates" is the signal you want.

### 2. Present candidates as an HTML report

Write a self-contained HTML file to the OS temp directory so nothing lands in the repo. Resolve the temp dir from `$TMPDIR`, falling back to `/tmp` (or `%TEMP%` on Windows), and write to `<tmpdir>/architecture-review-<timestamp>.html` so each run gets a fresh file. Open it for the user — `xdg-open <path>` on Linux, `open <path>` on macOS, `start <path>` on Windows — and tell them the absolute path.

The report uses **Tailwind via CDN** for layout and styling, and **Mermaid via CDN** for diagrams where a graph/flow/sequence reliably communicates the structure. Mix Mermaid with hand-crafted CSS/SVG visuals — use Mermaid when relationships are graph-shaped (call graphs, dependencies, sequences), and hand-built divs/SVG when you want something more editorial (mass diagrams, cross-sections, collapse animations). Each candidate gets a **before/after visualisation**. Be visual.

For each candidate, render a card with:

- **Files** — which files/modules are involved
- **Problem** — why the current architecture is causing friction
- **Solution** — plain English description of what would change
- **Benefits** — explained in terms of locality and leverage, and how tests would improve
- **Before / After diagram** — side-by-side, custom-drawn, illustrating the shallowness and the deepening
- **Recommendation strength** — one of `Strong`, `Worth exploring`, `Speculative`, rendered as a badge

End the report with a **Top recommendation** section: which candidate you'd tackle first and why.

**Use the repository's canonical domain vocabulary and the structural vocabulary above (module, interface, depth, seam, adapter, leverage, locality).** For example, talk about "the Order intake module" — not "the FooBarHandler," and not "the Order service."

**ADR conflicts**: if a candidate contradicts an existing ADR, only surface it when the friction is real enough to warrant revisiting the ADR. Mark it clearly in the card (e.g. a warning callout: _"contradicts ADR-0007 — but worth reopening because…"_). Don't list every theoretical refactor an ADR forbids.

Use the report structure and diagram guidance above; no separate HTML scaffold is bundled with this skill.

Do NOT propose interfaces yet. After the file is written, ask the user: "Which of these would you like to explore?"

### 3. Decision interview loop

Once the user picks a candidate, run a structured decision interview to walk the decision tree with them — constraints, dependencies, the shape of the deepened module, what sits behind the seam, and what tests survive.

Keep domain terms and decision records aligned inline as decisions crystallize:

- **Naming a deepened module after a new concept?** Record the agreed term in the repository's canonical architecture or glossary doc (do not invent stray root files).
- **Sharpening a fuzzy term during the conversation?** Update that canonical doc right there so definitions stay singular.
- **User rejects the candidate with a load-bearing reason?** Offer an ADR using `kage-skill/architecture-analysis-and-adr`, framed as: _"Want me to record this as an ADR so future architecture reviews don't re-suggest it?"_ Only offer when the reason would actually be needed by a future explorer to avoid re-suggesting the same thing — skip ephemeral reasons ("not worth it right now") and self-evident ones.
- **Want to explore alternative interfaces for the deepened module?** Draft two distinct interface options side by side (via separate read-only analysis passes) and compare them on caller simplicity, test surface, and locality before committing.
