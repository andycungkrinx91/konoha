'use strict';

import { countTiktoken } from '../../token_sampler';
import { getConfigValue } from '../../config_access';

const ALLOWED_CEILINGS = [8192, 16384, 32768, 65536];

export interface CheckBudgetResult {
  tokensUsed: number;
  totalUsed: number;
  budgetExceeded: boolean;
  maxBudget: number;
}

function normalizeTokenBudget(budget?: unknown): number {
  const candidate = budget != null ? Number(budget) : null;
  const envBudget = process.env.KONOHA_TURN_BUDGET ? Number(process.env.KONOHA_TURN_BUDGET) : null;
  const b = Number(candidate || envBudget || getConfigValue('turn_budget', 8192));

  if (isNaN(b) || b <= 0) return 8192;
  if (b <= 100) return b;
  if (ALLOWED_CEILINGS.includes(b)) return b;

  for (const ceiling of ALLOWED_CEILINGS) {
    if (b <= ceiling) return ceiling;
  }
  return 65536;
}

function estimateTokens(payload: unknown): number {
  if (payload == null) return 0;
  if (typeof payload === 'string') {
    return countTiktoken(payload);
  }
  if (typeof payload === 'object') {
    try {
      return countTiktoken(JSON.stringify(payload));
    } catch {
      return 0;
    }
  }
  return countTiktoken(String(payload));
}

function checkBudget(currentUsed?: number, delta = 0, budget?: unknown): CheckBudgetResult {
  const total = (currentUsed || 0) + (delta || 0);
  const maxBudget = normalizeTokenBudget(budget);
  return {
    tokensUsed: delta,
    totalUsed: total,
    budgetExceeded: total >= maxBudget,
    maxBudget
  };
}

export {
  ALLOWED_CEILINGS,
  normalizeTokenBudget,
  estimateTokens,
  checkBudget
};
