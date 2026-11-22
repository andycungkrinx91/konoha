const { countTiktoken } = require('../../token_sampler') as {
  countTiktoken: (text: string) => number;
};
const { getConfigValue } = require('../../config_access') as {
  getConfigValue: (key: string, fallback?: unknown) => unknown;
};

export const ALLOWED_CEILINGS: readonly number[] = [8192, 16384, 32768, 65536];

export function normalizeTokenBudget(budget: unknown): number {
  const candidate = budget != null ? Number(budget) : null;
  const envBudget = process.env.KONOHA_TURN_BUDGET ? Number(process.env.KONOHA_TURN_BUDGET) : null;
  const b = candidate || envBudget || (getConfigValue('turn_budget', 8192) as number);

  if (isNaN(b) || b <= 0) return 8192;
  if (b <= 100) return b;
  if (ALLOWED_CEILINGS.includes(b)) return b;

  for (const ceiling of ALLOWED_CEILINGS) {
    if (b <= ceiling) return ceiling;
  }
  return 65536;
}

export function estimateTokens(payload: unknown): number {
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

export interface BudgetCheck {
  tokensUsed: number;
  totalUsed: number;
  budgetExceeded: boolean;
  maxBudget: number;
}

export function checkBudget(
  currentUsed: number | null | undefined,
  delta: number | null | undefined,
  budget: unknown
): BudgetCheck {
  const total = (currentUsed || 0) + (delta || 0);
  const maxBudget = normalizeTokenBudget(budget);
  return {
    tokensUsed: delta as number,
    totalUsed: total,
    budgetExceeded: total >= maxBudget,
    maxBudget,
  };
}
