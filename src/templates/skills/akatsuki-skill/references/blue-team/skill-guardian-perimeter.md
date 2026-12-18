# Skill Guardian Perimeter Defense Reference

The Skill Guardian Perimeter Defense workflow evaluates skills, prompts, scripts, and agent extensions against a strict pattern engine to prevent destructive commands, reverse shells, and malicious tool invocations.

## Source
- Primary: `https://www.skills.sh/terminalskills/skills/security-audit`
- Reference: `src/workflow/kage-reviewer/skill_guardian.ts`
- Workflow: `src/workflow/akatsuki/blue_workflows.ts` (Phase 2)

## When to Use
- Skill Installation Defense: audit third-party skills before copying to live directories.
- Repository & Global Perimeter Verification: scan repository skill trees (`src/templates/skills/`, `.agents/skills/`) and global-only client mirrors under user home (`~/.agents/skills/`, `~/.cursor/skills/`, `~/.omp/skills/`). Never create or expect `.cursor/` or `.omp/` directories inside user projects.
- Prompt & Command Analysis: intercept destructive or obfuscated scripts before execution.

## Core Rules & Risk Scores
| Rule ID | Severity | Impact | Description |
|---|---|---|---|
| `DESTRUCTIVE_COMMAND` | Critical | 100 | Filesystem wipe (`rm -rf` root, disk format, mkfs) |
| `REVERSE_SHELL` | Critical | 100 | Socket-based reverse shell payloads and pty spawns |
| `REMOTE_CODE_EXECUTION_PIPE` | Critical | 70 | Untrusted remote script piped directly into shell |
| `CREDENTIAL_HARVESTING` | Critical | 80 | Unauthorized reads of SSH keys, shadow files, tokens |
| `ENV_EXFILTRATION` | High | 50 | Exfiltration of process environment variables |
| `OBFUSCATED_CODE_EXECUTION` | High | 60 | Eval with base64 decoding, hex payloads, char codes |

## Invariants
- Fail-Closed Threshold: Risk score must be strictly $\le 30$ and contain 0 Critical findings.
- Automatic Quarantine: Unsafe skills are rejected and never deployed to client agent locations.

## Audit Workflow
```bash
# 1. Run Akatsuki security centralization suite (covers Skill Guardian checks)
node tests/test_akatsuki_security_centralization.ts

# 2. Verify blue-skill templates remain free of instructional privileged patterns
node tests/test_blue_skill_privileged_patterns.ts
```
