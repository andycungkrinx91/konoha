'use strict';

import crypto = require('node:crypto');
import fs = require('fs');
import path = require('path');
import {
  assertValidTaskLanguageContract,
  extractExplicitLanguagePreference,
  extractStatusLanguageMetadata,
  formatLanguageContractAnchor,
  resolveTaskLanguageContract,
  type SupportedTaskLanguage,
  type TaskLanguageContract
} from '@konoha/kernel';

export interface ResolvedBoundaryLanguageContext {
  contract: TaskLanguageContract;
  originalPrompt: string;
  originalPromptHash: string;
  anchor: string;
}

export interface BoundaryLanguageInput {
  status?: Record<string, unknown> | null;
  state?: object | null;
  incomingPrompt?: string | null;
  explicitLanguage?: unknown;
  contextLabel?: string;
  allowAutoInit?: boolean;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function extractExplicitLanguageOption(source: unknown): string | null {
  if (typeof source === 'string') return source.trim() || null;
  if (!source || typeof source !== 'object') return null;
  const rec = source as Record<string, unknown>;
  const raw = rec.explicitLanguage ?? rec.explicit_language ?? rec.response_language ?? rec.responseLanguage ?? rec.language ?? rec.lang;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

function _verifyOriginalPromptAgainstHash(promptValue: string, expectedHash: string, contextLabel: string): void {
  if (sha256Hex(promptValue) !== expectedHash) {
    throw new Error(`[${contextLabel}] original_prompt mutation rejected: SHA-256 mismatch against locked contract`);
  }
}

export function enforceOrInitializeTaskLanguageContract(
  input: BoundaryLanguageInput
): ResolvedBoundaryLanguageContext | null {
  const label = input.contextLabel || 'workflow_boundary';
  const st = input.status && typeof input.status === 'object' ? input.status : null;
  const state = input.state && typeof input.state === 'object' ? (input.state as Record<string, unknown>) : null;

  const statusMeta = extractStatusLanguageMetadata(st, `${label}:status`);
  let stateContract: TaskLanguageContract | null = null;
  if (state && state.languageContract !== undefined && state.languageContract !== null) {
    const stateOrigPrompt = typeof state.originalPrompt === 'string' ? state.originalPrompt : undefined;
    stateContract = assertValidTaskLanguageContract(state.languageContract, stateOrigPrompt, `${label}:state`);
    if (typeof state.originalPromptHash === 'string' && state.originalPromptHash && state.originalPromptHash !== stateContract.original_prompt_hash) {
      throw new Error(`[${label}:state] originalPromptHash mismatch against state.languageContract`);
    }
  } else if (state && typeof state.originalPromptHash === 'string' && state.originalPromptHash) {
    if (!statusMeta) {
      throw new Error(`[${label}:state] originalPromptHash set without state.languageContract`);
    }
    if (state.originalPromptHash !== statusMeta.contract.original_prompt_hash) {
      throw new Error(`[${label}:state] originalPromptHash mismatch against status.language_contract`);
    }
  }

  if (statusMeta && stateContract) {
    if (
      stateContract.contract_hash !== statusMeta.contract.contract_hash ||
      stateContract.original_prompt_hash !== statusMeta.contract.original_prompt_hash ||
      stateContract.response_language !== statusMeta.contract.response_language
    ) {
      throw new Error(`[${label}] Language contract drift/tamper rejected between checkpoint state and status.json`);
    }
  }

  const locked = statusMeta ? statusMeta.contract : stateContract;
  const rawExplicit = extractExplicitLanguageOption(input.explicitLanguage)
    ?? extractExplicitLanguageOption(state?.explicitLanguage)
    ?? extractExplicitLanguageOption(state);

  if (locked) {
    if (st && typeof st.original_prompt === 'string') {
      _verifyOriginalPromptAgainstHash(st.original_prompt, locked.original_prompt_hash, `${label}:status_original_prompt`);
    }
    if (state && typeof state.originalPrompt === 'string' && state.originalPrompt.length > 0) {
      _verifyOriginalPromptAgainstHash(state.originalPrompt, locked.original_prompt_hash, `${label}:state_original_prompt`);
    }

    const explicitDriftPref = extractExplicitLanguagePreference(
      typeof input.incomingPrompt === 'string' && sha256Hex(input.incomingPrompt) !== locked.original_prompt_hash
        ? input.incomingPrompt
        : null,
      rawExplicit
    );
    if (explicitDriftPref !== null && explicitDriftPref !== locked.response_language) {
      throw new Error(
        `[${label}] Mid-workflow language drift rejected: contract locked to '${locked.response_language}' (${locked.contract_hash.slice(0, 8)}), received '${explicitDriftPref}'`
      );
    }

    const origPrompt = (st && typeof st.original_prompt === 'string')
      ? st.original_prompt
      : ((state && typeof state.originalPrompt === 'string') ? state.originalPrompt : '');

    if (st) {
      st.language_contract = locked;
      st.original_prompt_hash = locked.original_prompt_hash;
      if (typeof st.original_prompt !== 'string' && origPrompt) {
        st.original_prompt = origPrompt;
      }
    }
    return {
      contract: locked,
      originalPrompt: origPrompt,
      originalPromptHash: locked.original_prompt_hash,
      anchor: formatLanguageContractAnchor(locked)
    };
  }

  if (input.allowAutoInit === false) return null;

  const rawPrompt = typeof input.incomingPrompt === 'string' && input.incomingPrompt.length > 0
    ? input.incomingPrompt
    : (st && typeof st.original_prompt === 'string' && st.original_prompt.length > 0
      ? st.original_prompt
      : (st && typeof st.prompt === 'string' && st.prompt.length > 0
        ? st.prompt
        : (state && typeof state.originalPrompt === 'string' && state.originalPrompt.length > 0
          ? state.originalPrompt
          : (state && typeof state.prompt === 'string' ? state.prompt : ''))));

  const contract = resolveTaskLanguageContract({
    prompt: rawPrompt,
    explicitLanguage: rawExplicit
  });

  if (st) {
    st.original_prompt = rawPrompt;
    st.original_prompt_hash = contract.original_prompt_hash;
    st.language_contract = contract;
  }

  return {
    contract,
    originalPrompt: rawPrompt,
    originalPromptHash: contract.original_prompt_hash,
    anchor: formatLanguageContractAnchor(contract)
  };
}

export function buildLanguageStateFields(ctx: ResolvedBoundaryLanguageContext | null): {
  originalPrompt?: string;
  originalPromptHash?: string;
  languageContract?: TaskLanguageContract;
} {
  if (!ctx) return {};
  return {
    originalPrompt: ctx.originalPrompt,
    originalPromptHash: ctx.originalPromptHash,
    languageContract: ctx.contract
  };
}

export function resolveResponseLanguageFromContext(opts: {
  language?: unknown;
  languageContract?: unknown;
  taskDir?: string | null;
  status?: Record<string, unknown> | null;
} = {}): SupportedTaskLanguage {
  const fromExplicit = extractExplicitLanguagePreference(null, extractExplicitLanguageOption(opts.language));
  let lockedLang: SupportedTaskLanguage | null = null;

  if (opts.languageContract !== undefined && opts.languageContract !== null) {
    const valid = assertValidTaskLanguageContract(opts.languageContract, undefined, 'skill_context');
    lockedLang = valid.response_language;
  } else if (opts.status && typeof opts.status === 'object') {
    const meta = extractStatusLanguageMetadata(opts.status, 'skill_status');
    if (meta) lockedLang = meta.contract.response_language;
  } else if (opts.taskDir && typeof opts.taskDir === 'string') {
    const resolvedTaskDir = path.resolve(opts.taskDir);
    if (fs.existsSync(resolvedTaskDir) && fs.statSync(resolvedTaskDir).isDirectory()) {
      const taskDirReal = fs.realpathSync(resolvedTaskDir);
      const statusPath = path.join(taskDirReal, 'status.json');
      if (fs.existsSync(statusPath)) {
        const statusReal = fs.realpathSync(statusPath);
        if (path.dirname(statusReal) !== taskDirReal) {
          throw new Error('[skill_task_dir] status.json escapes taskDir boundary');
        }
        const raw = JSON.parse(fs.readFileSync(statusReal, 'utf8')) as Record<string, unknown>;
        const meta = extractStatusLanguageMetadata(raw, 'skill_task_dir');
        if (meta) lockedLang = meta.contract.response_language;
      }
    }
  }

  if (lockedLang && fromExplicit && fromExplicit !== lockedLang) {
    throw new Error(`[skill_context] Explicit language '${fromExplicit}' conflicts with locked contract response_language '${lockedLang}'`);
  }
  return lockedLang || fromExplicit || 'en';
}
