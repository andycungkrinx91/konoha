'use strict';

/**
 * .agents/plugins/konoha-mcp-guard/guard.ts
 *
 * Project-local TypeScript bridge exposing the Konoha-MCP-only guardrail for all
 * 8 supported harnesses inside the Konoha repository only.
 */

const fs = require('node:fs');
const path = require('node:path');

const repoRoot: string = path.resolve(__dirname, '..', '..', '..');
const guardrailCandidates: string[] = [
  path.join(repoRoot, 'dist', 'src', 'project_konoha_mcp_guardrail.js'),
  path.join(repoRoot, 'dist', 'project_konoha_mcp_guardrail.js'),
  path.join(repoRoot, 'src', 'project_konoha_mcp_guardrail.ts')
];
const resolvedGuardrail = guardrailCandidates.find((candidate) => fs.existsSync(candidate))
  || guardrailCandidates[0];

const {
  SUPPORTED_HARNESSES,
  createHarnessInterceptor,
  evaluateProjectMcpGuardrail,
  handleHarnessToolCall
} = require(resolvedGuardrail) as {
  SUPPORTED_HARNESSES: readonly string[];
  createHarnessInterceptor: (harness: string, defaults?: Record<string, unknown>) => unknown;
  evaluateProjectMcpGuardrail: unknown;
  handleHarnessToolCall: unknown;
};

const interceptors = Object.freeze(
  Object.fromEntries(
    SUPPORTED_HARNESSES.map((harness) => [
      harness,
      createHarnessInterceptor(harness, {
        projectRoot: repoRoot,
        throwOnDeny: harness === 'opencode'
      })
    ])
  )
);

module.exports = {
  SUPPORTED_HARNESSES,
  interceptors,
  evaluateProjectMcpGuardrail,
  handleHarnessToolCall,
  createHarnessInterceptor
};
