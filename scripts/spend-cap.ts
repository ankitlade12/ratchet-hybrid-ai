// The 25 USD spend cap on the Gemini API (D-22, Pitfall 2). A budget only sends alerts; a spend cap
// stops Gemini API usage on this project once the month's spend reaches it. The cap lags about 10
// minutes and the overage is still billed, so App Check and the key restriction stay the primary
// guards. The existing alerts-only budget is left as it is for its 50/90/100% emails, because a
// cap's own alerts are fixed at 50/80/100%.
//
//   node scripts/spend-cap.ts [--check]   list this project's budgets and check the cap
//   node scripts/spend-cap.ts --apply     create the cap if there is none, then check
//
// The billing account is read at run time and never printed, and the alerts-only budget is found
// by its properties, never by an ID. Output is counts, the cap's state and amount, and PASS or
// FAIL text: never a budget's name or any other field. Exit 3 leaves the decision to the user: a
// cap exists that is not exactly this one, or there are two.
import { isDeepStrictEqual } from 'node:util';
import { PROJECT_ID, PROJECT_NUMBER } from '../apps/web/src/platform/firebase-config.ts';
import {
  CloudError,
  enumText,
  field,
  gcloud,
  googleJson,
  isRecord,
  parseMode,
  retry,
  runMain,
} from './lib/cloud.ts';

export type Money = { currencyCode?: string; units?: string; nanos?: number };
export type ThresholdRule = { thresholdPercent?: number; spendBasis?: string };
// The Budget API's budget, with only the fields this script reads. The API leaves empty fields out.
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

// Google's public billing service ID for the Gemini API, the same for every billing account.
export const GEMINI_API_SERVICE = 'services/AEFD-7695-64FA';
const PROJECT_FILTER = `projects/${PROJECT_NUMBER}`;
const CAP_UNITS = '25';
const CAP_CURRENCY = 'USD';
// The Budget API requires exactly these for a spend cap.
const CAP_THRESHOLDS = [0.5, 0.8, 1];
// The alerts-only budget's emails.
const ALERT_THRESHOLDS = [0.5, 0.9, 1];
const BUDGETS_API = 'https://billingbudgets.googleapis.com/v1';
const RECONCILE_MS = 5 * 60_000;
const MAX_PAGES = 50;

export function spendCapRequest(): Budget {
  return {
    displayName: `Ratchet Gemini API spend cap ${CAP_UNITS} ${CAP_CURRENCY}`,
    budgetFilter: {
      projects: [PROJECT_FILTER],
      services: [GEMINI_API_SERVICE],
      creditTypesTreatment: 'EXCLUDE_ALL_CREDITS',
      calendarPeriod: 'MONTH',
    },
    amount: { specifiedAmount: { currencyCode: CAP_CURRENCY, units: CAP_UNITS } },
    thresholdRules: CAP_THRESHOLDS.map((thresholdPercent) => ({
      thresholdPercent,
      spendBasis: 'CURRENT_SPEND',
    })),
    notificationsRule: { enableProjectLevelRecipients: true },
    spendCap: { inputState: 'CONFIGURED' },
  };
}

// Exactly 25 USD in whole units: 25.5 is not 25.
function exactly25Usd(budget: Budget): boolean {
  const money = budget.amount?.specifiedAmount;
  return (
    money?.currencyCode === CAP_CURRENCY && money.units === CAP_UNITS && (money.nanos ?? 0) === 0
  );
}

function thresholdsAre(budget: Budget, percents: readonly number[]): boolean {
  const rules = budget.thresholdRules ?? [];
  const currentSpend = rules.every(
    (rule) => (rule.spendBasis ?? 'CURRENT_SPEND') === 'CURRENT_SPEND',
  );
  const found = rules.map((rule) => rule.thresholdPercent ?? Number.NaN).sort((a, b) => a - b);
  return currentSpend && isDeepStrictEqual(found, percents);
}

// The spend caps on the Gemini API for this project alone.
export function findSpendCaps(budgets: readonly Budget[]): Budget[] {
  return budgets.filter(
    (budget) =>
      budget.spendCap !== undefined &&
      isDeepStrictEqual(budget.budgetFilter?.projects, [PROJECT_FILTER]) &&
      (budget.budgetFilter?.services ?? []).includes(GEMINI_API_SERVICE),
  );
}

export function spendCapOk(budget: Budget): boolean {
  return budget.spendCap?.outputState === 'CONFIGURED' && exactly25Usd(budget);
}

// Creates only when there is no cap, and never edits or adds to one that exists.
export function planSpendCap(budgets: readonly Budget[]): CapPlan {
  const caps = findSpendCaps(budgets);
  if (caps.length === 0) return 'create';
  const [only] = caps;
  return caps.length === 1 && only !== undefined && spendCapOk(only) ? 'no-change' : 'conflict';
}

// The alerts-only budget, found by its properties: no cap, every service, 25 USD, and current-spend
// alerts at exactly 50, 90 and 100%.
export function findAlertsBudgets(budgets: readonly Budget[]): Budget[] {
  return budgets.filter(
    (budget) =>
      budget.spendCap === undefined &&
      (budget.budgetFilter?.services ?? []).length === 0 &&
      exactly25Usd(budget) &&
      thresholdsAre(budget, ALERT_THRESHOLDS),
  );
}

export function alertsBudgetIntact(budgets: readonly Budget[]): boolean {
  return findAlertsBudgets(budgets).length === 1;
}

const unreadable = () => new CloudError('unexpected budgets output');
const isString = (value: unknown): value is string => typeof value === 'string';
const isNumber = (value: unknown): value is number => typeof value === 'number';
const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';
const isList = (value: unknown): value is unknown[] => Array.isArray(value);
const isStrings = (value: unknown): value is string[] => isList(value) && value.every(isString);

// One optional field of outside data: absent, or of the expected type.
function pick<T>(value: unknown, key: string, is: (found: unknown) => found is T): T | undefined {
  const found = field(value, key);
  if (found === undefined) return undefined;
  if (!is(found)) throw unreadable();
  return found;
}

function parseBudget(value: unknown): Budget {
  if (!isRecord(value)) throw unreadable();
  const filter = pick(value, 'budgetFilter', isRecord);
  const amount = pick(value, 'amount', isRecord);
  const money = amount && pick(amount, 'specifiedAmount', isRecord);
  const rules = pick(value, 'thresholdRules', isList);
  const notifications = pick(value, 'notificationsRule', isRecord);
  const cap = pick(value, 'spendCap', isRecord);
  return {
    name: pick(value, 'name', isString),
    displayName: pick(value, 'displayName', isString),
    budgetFilter: filter && {
      projects: pick(filter, 'projects', isStrings),
      services: pick(filter, 'services', isStrings),
      creditTypesTreatment: pick(filter, 'creditTypesTreatment', isString),
      calendarPeriod: pick(filter, 'calendarPeriod', isString),
    },
    amount: amount && {
      specifiedAmount: money && {
        currencyCode: pick(money, 'currencyCode', isString),
        units: pick(money, 'units', isString),
        nanos: pick(money, 'nanos', isNumber),
      },
    },
    thresholdRules: rules?.map((rule) => ({
      thresholdPercent: pick(rule, 'thresholdPercent', isNumber),
      spendBasis: pick(rule, 'spendBasis', isString),
    })),
    notificationsRule: notifications && {
      enableProjectLevelRecipients: pick(notifications, 'enableProjectLevelRecipients', isBoolean),
    },
    spendCap: cap && {
      inputState: pick(cap, 'inputState', isString),
      outputState: pick(cap, 'outputState', isString),
      reconciling: pick(cap, 'reconciling', isBoolean),
    },
  };
}

// Reads one page of budgets.list. The last page has no nextPageToken.
export function parseBudgetPage(value: unknown): BudgetPage {
  if (!isRecord(value)) throw unreadable();
  return {
    budgets: (pick(value, 'budgets', isList) ?? []).map(parseBudget),
    nextPageToken: pick(value, 'nextPageToken', isString) ?? '',
  };
}

// Read at run time and never printed: the account also holds other projects' budgets.
function billingAccount(): string {
  const account = gcloud([
    'billing',
    'projects',
    'describe',
    PROJECT_ID,
    '--format=value(billingAccountName)',
  ]).trim();
  if (!/^billingAccounts\/[0-9A-F]{6}-[0-9A-F]{6}-[0-9A-F]{6}$/.test(account)) {
    throw new CloudError('the project has no readable billing account');
  }
  return account;
}

async function listBudgets(account: string): Promise<Budget[]> {
  const budgets: Budget[] = [];
  let pageToken = '';
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = new URL(`${BUDGETS_API}/${account}/budgets`);
    url.searchParams.set('scope', PROJECT_FILTER);
    url.searchParams.set('pageSize', '100');
    if (pageToken !== '') url.searchParams.set('pageToken', pageToken);
    const parsed = parseBudgetPage((await googleJson(url.href)).json);
    budgets.push(...parsed.budgets);
    pageToken = parsed.nextPageToken;
    if (pageToken === '') return budgets;
  }
  throw new CloudError(`the budget list did not end within ${MAX_PAGES} pages`);
}

function amountText(money: Money | undefined): string {
  if (money === undefined) return 'none';
  const units = money.units ?? '0';
  const nanos = money.nanos ?? 0;
  const fraction = nanos === 0 ? '' : `.${String(nanos).padStart(9, '0').replace(/0+$/, '')}`;
  const whole = /^\d{1,18}$/.test(units) ? units : 'unrecognized';
  return `${whole}${fraction} ${enumText(money.currencyCode, 'unset')}`;
}

function capLine(caps: readonly Budget[]): string {
  const [first] = caps;
  const state = first === undefined ? 'none' : enumText(first.spendCap?.outputState, 'unset');
  const amount = first === undefined ? 'none' : amountText(first.amount?.specifiedAmount);
  return `spend-cap: caps ${caps.length}, state ${state}, amount ${amount}`;
}

// Settled: the one cap is right and no longer reconciling.
function capSettled(budgets: readonly Budget[]): boolean {
  return (
    planSpendCap(budgets) === 'no-change' &&
    findSpendCaps(budgets).every((budget) => budget.spendCap?.reconciling !== true)
  );
}

async function check(account: string): Promise<number> {
  const budgets = await listBudgets(account);
  const caps = findSpendCaps(budgets);
  console.log(capLine(caps));
  const intact = alertsBudgetIntact(budgets);
  const alertsMatches = findAlertsBudgets(budgets).length;
  console.log(
    intact
      ? 'alerts-budget: intact'
      : `FAIL alerts-budget: ${alertsMatches} budgets match its properties, expected 1`,
  );
  const [only] = caps;
  const capOk = caps.length === 1 && only !== undefined && spendCapOk(only);
  if (!capOk) {
    console.log(
      `FAIL spend-cap: expected exactly one ${CAP_UNITS} ${CAP_CURRENCY} cap on the Gemini API in state CONFIGURED`,
    );
  }
  return capOk && intact ? 0 : 1;
}

async function apply(account: string): Promise<number> {
  const before = await listBudgets(account);
  const plan = planSpendCap(before);
  if (plan === 'no-change') {
    console.log('apply: no change');
    return check(account);
  }
  if (plan === 'conflict') {
    console.log(capLine(findSpendCaps(before)));
    console.log('FAIL spend-cap conflict');
    return 3;
  }
  await googleJson(`${BUDGETS_API}/${account}/budgets`, {
    method: 'POST',
    body: spendCapRequest(),
  });
  const { done } = await retry(
    () => listBudgets(account),
    capSettled,
    RECONCILE_MS,
    (budgets, wait) => {
      const line = capLine(findSpendCaps(budgets));
      console.error(`retry: ${line}; next in ${Math.ceil(wait / 1000)} s`);
    },
  );
  if (!done) console.log('spend-cap: the cap had not settled after 5 minutes');
  console.log('apply: changed');
  return check(account);
}

async function main(argv: string[]): Promise<number> {
  const mode = parseMode(argv);
  if (mode === null) {
    console.error('usage: node scripts/spend-cap.ts [--check | --apply]');
    return 1;
  }
  const account = billingAccount();
  return mode === 'apply' ? apply(account) : check(account);
}

if (import.meta.main) runMain('spend-cap', main);
