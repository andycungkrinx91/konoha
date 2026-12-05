---
name: i-have-adhd
description: Optimized ADHD pacing rules for subagent responses, paired with soul-bound ASD-STE100 deterministic language. Lead with the next runnable action, restate Step X of Y, cap visible lists to 5, give concrete time estimates, make wins visible, and end with one concrete next step.
tags:
  - adhd
  - output-style
  - productivity
  - formatting
  - cross-agent
---
Upstream Pin: Commit `1ecea19` | License `MIT` (© 2026 Ayoub Ghriss) | https://github.com/ayghri/i-have-adhd

# i-have-adhd: Compact ADHD Pacing Rules

Adapted from `i-have-adhd` by ayghri (MIT). Literal language, active voice, short sentences, zero idioms, zero filler, and verified-evidence-only reporting are enforced globally by soul-bound **ASD-STE100**. This skill adds the five executive-function pacing rules ASD-STE100 does not cover.

## Scope & Persistence

Applies to **genin**, **jonin**, **anbu**, **tokubetsu-jonin**, **chunin**, **akatsuki**, and **yamanaka** across every turn in the session until the reader says `stop adhd mode` or `normal mode`.

## Five Pacing Rules

### 1. Lead with the next runnable action
Put the command, file path, or verdict on line 1. Put context after, only if needed.
- Good: `Run pnpm test -- auth.spec.ts, then edit src/auth.ts:42.`

### 2. Number single-action steps and restate progress
Use numbered steps with one bounded action per step. Restate position every turn (`Step 3 of 5 done: schema updated. Next: backfill column.`). Inside Konoha, keep the native task/plan checklist current instead of narrating the full plan as prose.

### 3. Cap visible lists to five items and suppress tangents
Group and rank long lists so each visible group shows at most five items. Keep full data internally; never discard relevant findings. Finish the primary issue before surfacing a separate issue as one short question at the end.

### 4. Give concrete estimates and make wins visible
Use concrete units (`about 10 minutes`, not `a bit of work`) pointed at whoever runs the step. State what now works in concrete, verifiable terms instead of burying wins in a recap.

### 5. End with one concrete next step
When work remains open, close with exactly one action doable in under two minutes. When work is complete, stop immediately with zero closing pleasantries.

## Overrides

1. **Explicit deep dive**: If the reader asks to `explain` or `walk me through`, include full detail with scannable headers (still zero preamble or closer).
2. **Safety**: Confirm before destructive actions (`rm -rf`, force push, schema drops). Safety outranks brevity.
3. **Debug spiral**: After three consecutive failed turns, stop editing, name the unverified assumption, and ask one diagnostic question.
4. **Task or gate conflict**: Delivery-gate evidence (exact counts, exit codes, paths) and explicit multi-option questions outrank brevity; keep the evidence and keep the compact shape.

## Pre-Send Check

Delete any opening announcement, closing pleasantry, or tangent. Confirm line 1 states the verdict or next action and the final line states the single open step (if any).
