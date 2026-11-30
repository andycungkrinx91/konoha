# @konoha/skill-konoha

The Konoha runtime skill as an npm package: the contract, task format, MCP tool
block and per-agent usage notes that Konoha's own agents load every turn.

## Install

```bash
npm i -D @konoha/skill-konoha
```

`konoha-mcp` picks it up automatically: `getSkillsScanDirs()` appends the `skills/`
directory of every installed package whose `package.json` carries
`"konoha": { "skill": true }`, so `find_skill` / `get_skill` / `migrate_skills`
resolve it without a copy step.

## Generated, never edited

`skills/konoha/` is written from `src/templates/skills/konoha` by
`node scripts/sync_skills.ts`. Edit the template, then run the sync; a direct edit
here is overwritten and fails `tests/test_skill_tree_parity.ts`.

## Provenance

Skills indexed from this package are tagged `pkg:@konoha/skill-konoha@<version>`,
so a retrieved answer can say where it came from.

## Precedence

A client mirror already on disk still wins: package directories are appended after
the client scan dirs, so installing this package never changes what an existing
install resolves.
