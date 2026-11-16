// RED stub: the contract's names and types, with the research's first draft in the bodies: the
// alerts budget's 50/90/100% thresholds on the cap, a cap check that reads only the state, any
// budget with a cap counted as ours, and no conflict detection.

export type Money = { currencyCode?: string; units?: string; nanos?: number };
export type ThresholdRule = { thresholdPercent?: number; spendBasis?: string };
export type Budget = {
  name?: string;
  displayName?: string;
  budgetFilter?: {
    projects?: string[];
    services?: string[];
    creditTypesTreatment?: string;
    calendarPeriod?: string;
  };
  amount?: { specifiedAmount?: Money };
  thresholdRules?: ThresholdRule[];
  notificationsRule?: { enableProjectLevelRecipients?: boolean };
  spendCap?: { inputState?: string; outputState?: string; reconciling?: boolean };
};
export type BudgetPage = { budgets: Budget[]; nextPageToken: string };
export type CapPlan = 'create' | 'no-change' | 'conflict';

export const GEMINI_API_SERVICE = 'services/AEFD-7695-64FA';

export function spendCapRequest(): Budget {
  return {
    displayName: 'Ratchet Gemini API spend cap 25 USD',
    budgetFilter: { projects: ['projects/591120156735'], services: [GEMINI_API_SERVICE] },
    amount: { specifiedAmount: { currencyCode: 'USD', units: '25' } },
    thresholdRules: [0.5, 0.9, 1].map((thresholdPercent) => ({ thresholdPercent })),
    spendCap: { inputState: 'CONFIGURED' },
  };
}

export function findSpendCaps(budgets: readonly Budget[]): Budget[] {
  return budgets.filter((budget) => budget.spendCap !== undefined);
}

export function spendCapOk(budget: Budget): boolean {
  return budget.spendCap?.outputState === 'CONFIGURED';
}

export function planSpendCap(budgets: readonly Budget[]): CapPlan {
  return findSpendCaps(budgets).length === 0 ? 'create' : 'no-change';
}

export function findAlertsBudgets(budgets: readonly Budget[]): Budget[] {
  return budgets.filter((budget) => budget.spendCap === undefined);
}

export function alertsBudgetIntact(budgets: readonly Budget[]): boolean {
  return findAlertsBudgets(budgets).length > 0;
}

export function parseBudgetPage(_value: unknown): BudgetPage {
  return { budgets: [], nextPageToken: '' };
}
