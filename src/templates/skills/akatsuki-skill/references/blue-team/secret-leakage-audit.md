# Secret & Credential Leakage Audit Reference

The Secret Leakage Audit workflow scans files, git commits, configuration templates, and environment definitions to prevent accidental leakage of sensitive API keys, private certificates, and authentication tokens.

## Source
- Primary: `https://www.skills.sh/agentsecops/secopsagentkit/secrets-gitleaks`
- Reference: `src/workflow/akatsuki/blue_workflows.ts` (Phase 3)

## When to Use
- Pre-Release Git Inspection: scan working tree and staged files for accidental `.env` inclusions.
- Config Template Sanitization: ensure configuration examples use placeholders rather than production credentials.
- Log & Output Masking: verify automated masking of keys, tokens, and authorization headers in terminal outputs.

## Konoha Secret Handling Invariants
1. Zero Plaintext Secrets: Sensitive secrets must be encrypted at rest via the AES-256-GCM Crypto Vault (`packages/kernel/src/crypto_vault.ts`).
2. Automatic Masking: Passwords, tokens, and session keys are redacted via `packages/primitives/src/secret_redaction.ts` (`redactSecrets`, `scrubExactSecrets`) across logs and CLI output.
3. Git & Secret Safety Guardrail: Always-on secret guardrails in `packages/primitives/src/guardrails.ts` (`checkCommandGuardrails`) and `packages/primitives/src/always_on_secret_guardrails.ts` intercept and decline commands attempting to stage or inspect `.env*` files.

## Audit Workflow
```bash
# 1. Verify working directory is free of uncommitted secret files
git status --ignored

# 2. Verify Crypto Vault and secret-perimeter guardrails
node tests/test_crypto_vault.ts
node tests/test_vault_perimeter_phase1.ts
```

## Fail-Closed Notes
- Unmasked credentials in repository source files constitute an immediate fail-closed gate block.
- Operators must revoke and rotate any leaked key immediately.
