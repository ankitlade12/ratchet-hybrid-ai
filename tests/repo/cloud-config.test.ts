import { describe, expect, it } from 'vitest';
import {
  type AiLogicConfig,
  configUnchangedOutsideTelemetry,
  parseAiLogicConfig,
  planTelemetryUpdate,
  telemetryOff,
} from '../../scripts/ai-monitoring.ts';
import {
  alertsBudgetIntact,
  type Budget,
  findAlertsBudgets,
  findSpendCaps,
  GEMINI_API_SERVICE,
  parseBudgetPage,
  planSpendCap,
  spendCapOk,
  spendCapRequest,
} from '../../scripts/spend-cap.ts';

// Recorded shape of the AI Logic config on Nov 15 (getConfig): monitoring on at 100% sampling.
const CONFIG: AiLogicConfig = {
  name: 'projects/ratchet-hybrid-ai/locations/global/config',
  trafficFilter: { templateOnly: false, firebaseAuthRequired: false },
  telemetryConfig: { mode: 'ALL', samplingRate: 1 },
};
const withTelemetry = (telemetryConfig: AiLogicConfig['telemetryConfig']): AiLogicConfig => ({
  ...structuredClone(CONFIG),
  telemetryConfig,
});

describe('telemetryOff', () => {
  it('holds only for mode NONE', () => {
    expect(telemetryOff(withTelemetry({ mode: 'NONE', samplingRate: 1 }))).toBe(true);
  });

  it.each<[string, AiLogicConfig]>([
    ['mode ALL, as on Nov 15', CONFIG],
    ['mode MODE_UNSPECIFIED', withTelemetry({ mode: 'MODE_UNSPECIFIED' })],
    ['no telemetryConfig', { name: CONFIG.name, trafficFilter: CONFIG.trafficFilter }],
  ])('fails for %s', (_label, config) => {
    expect(telemetryOff(config)).toBe(false);
  });
});

describe('planTelemetryUpdate', () => {
  it('makes no change when monitoring is off', () => {
    expect(planTelemetryUpdate(withTelemetry({ mode: 'NONE', samplingRate: 1 }))).toBe('no-change');
  });

  it.each<[string, AiLogicConfig]>([
    ['mode ALL', CONFIG],
    ['no telemetryConfig', { name: CONFIG.name, trafficFilter: CONFIG.trafficFilter }],
  ])('updates a config with %s', (_label, config) => {
    expect(planTelemetryUpdate(config)).toBe('update');
  });
});

describe('configUnchangedOutsideTelemetry', () => {
  it('holds when only telemetryConfig differs', () => {
    const after = withTelemetry({ mode: 'NONE', samplingRate: 1 });
    expect(configUnchangedOutsideTelemetry(CONFIG, after)).toBe(true);
  });

  it('fails when trafficFilter differs', () => {
    const after = {
      ...withTelemetry({ mode: 'NONE' }),
      trafficFilter: { templateOnly: true, firebaseAuthRequired: false },
    };
    expect(configUnchangedOutsideTelemetry(CONFIG, after)).toBe(false);
  });

  it('fails when generativeLanguageConfig differs', () => {
    const after = {
      ...withTelemetry({ mode: 'NONE' }),
      generativeLanguageConfig: { obfuscatedApiKey: 'fixture' },
    };
    expect(configUnchangedOutsideTelemetry(CONFIG, after)).toBe(false);
  });
});

describe('parseAiLogicConfig', () => {
  it('reads the recorded getConfig output', () => {
    expect(parseAiLogicConfig(structuredClone(CONFIG))).toEqual(CONFIG);
  });

  it('refuses output it cannot read', () => {
    expect(() => parseAiLogicConfig({ ...CONFIG, telemetryConfig: { mode: 1 } })).toThrow(
      /config output/,
    );
    expect(() => parseAiLogicConfig([CONFIG])).toThrow(/config output/);
  });
});

// Budget fixtures carry plain-word names: the live budgets are found at run time by their
// properties, and no real ID is written down.
const THIS_PROJECT = 'projects/591120156735';
const cap = (
  name: string,
  overrides: { units?: string; nanos?: number; currencyCode?: string; outputState?: string } = {},
): Budget => ({
  name,
  displayName: 'Ratchet Gemini API spend cap 25 USD',
  budgetFilter: {
    projects: [THIS_PROJECT],
    services: [GEMINI_API_SERVICE],
    creditTypesTreatment: 'EXCLUDE_ALL_CREDITS',
    calendarPeriod: 'MONTH',
  },
  amount: {
    specifiedAmount: {
      currencyCode: overrides.currencyCode ?? 'USD',
      units: overrides.units ?? '25',
      ...(overrides.nanos === undefined ? {} : { nanos: overrides.nanos }),
    },
  },
  thresholdRules: [0.5, 0.8, 1].map((thresholdPercent) => ({
    thresholdPercent,
    spendBasis: 'CURRENT_SPEND',
  })),
  notificationsRule: { enableProjectLevelRecipients: true },
  spendCap: {
    inputState: 'CONFIGURED',
    outputState: overrides.outputState ?? 'CONFIGURED',
    reconciling: false,
  },
});
// The alerts-only budget as the Budget API listed it on Nov 15, under a fixture name.
const ALERTS: Budget = {
  name: 'fixture-alerts',
  displayName: 'fixture alerts budget',
  budgetFilter: {
    projects: [THIS_PROJECT],
    creditTypesTreatment: 'INCLUDE_ALL_CREDITS',
    calendarPeriod: 'MONTH',
  },
  amount: { specifiedAmount: { currencyCode: 'USD', units: '25' } },
  thresholdRules: [0.5, 0.9, 1].map((thresholdPercent) => ({
    thresholdPercent,
    spendBasis: 'CURRENT_SPEND',
  })),
  notificationsRule: {},
};
const alerts = (name: string, changes: Partial<Budget> = {}): Budget => ({
  ...structuredClone(ALERTS),
  name,
  ...changes,
});
const names = (budgets: readonly Budget[]) => budgets.map((budget) => budget.name);

describe('spendCapRequest', () => {
  it('asks for a 25 USD monthly cap on the Gemini API for this project only', () => {
    expect(spendCapRequest()).toEqual({
      displayName: 'Ratchet Gemini API spend cap 25 USD',
      budgetFilter: {
        projects: ['projects/591120156735'],
        services: ['services/AEFD-7695-64FA'],
        creditTypesTreatment: 'EXCLUDE_ALL_CREDITS',
        calendarPeriod: 'MONTH',
      },
      amount: { specifiedAmount: { currencyCode: 'USD', units: '25' } },
      thresholdRules: [
        { thresholdPercent: 0.5, spendBasis: 'CURRENT_SPEND' },
        { thresholdPercent: 0.8, spendBasis: 'CURRENT_SPEND' },
        { thresholdPercent: 1, spendBasis: 'CURRENT_SPEND' },
      ],
      notificationsRule: { enableProjectLevelRecipients: true },
      spendCap: { inputState: 'CONFIGURED' },
    });
  });
});

describe('spendCapOk', () => {
  it('holds for a configured cap of exactly 25 USD', () => {
    expect(spendCapOk(cap('fixture-cap'))).toBe(true);
    expect(spendCapOk(cap('fixture-cap', { nanos: 0 }))).toBe(true);
  });

  it.each<[string, Budget]>([
    ['25.5 USD (nanos 500000000)', cap('fixture-cap', { nanos: 500_000_000 })],
    ['20 USD', cap('fixture-cap', { units: '20' })],
    ['25 EUR', cap('fixture-cap', { currencyCode: 'EUR' })],
    ['a cap already enforced', cap('fixture-cap', { outputState: 'ENFORCED' })],
  ])('fails for %s', (_label, budget) => {
    expect(spendCapOk(budget)).toBe(false);
  });
});

describe('findSpendCaps', () => {
  it("finds this project's Gemini API caps and nothing else", () => {
    const elsewhere = cap('fixture-other-service');
    elsewhere.budgetFilter = { ...elsewhere.budgetFilter, services: ['services/fixture-service'] };
    const otherProject = cap('fixture-other-project');
    otherProject.budgetFilter = { ...otherProject.budgetFilter, projects: ['projects/1'] };
    const budgets = [ALERTS, cap('fixture-cap'), elsewhere, otherProject];
    expect(names(findSpendCaps(budgets))).toEqual(['fixture-cap']);
  });
});

describe('planSpendCap', () => {
  it('creates the cap when only the alerts-only budget exists, as on Nov 15', () => {
    expect(planSpendCap([ALERTS])).toBe('create');
  });

  it('makes no change with exactly one cap that is right', () => {
    expect(planSpendCap([ALERTS, cap('fixture-cap')])).toBe('no-change');
  });

  it.each<[string, Budget[]]>([
    ['a cap of a different amount', [ALERTS, cap('fixture-cap', { units: '20' })]],
    ['two caps', [ALERTS, cap('fixture-cap'), cap('fixture-cap-2')]],
  ])('reports a conflict for %s', (_label, budgets) => {
    expect(planSpendCap(budgets)).toBe('conflict');
  });
});

describe('the alerts-only budget', () => {
  it('is found by its properties: 25 USD, all services, alerts at 50, 90 and 100%, no cap', () => {
    expect(names(findAlertsBudgets([ALERTS, cap('fixture-cap')]))).toEqual(['fixture-alerts']);
  });

  it.each<[string, Budget]>([
    ['a spend cap', alerts('fixture-near', { spendCap: { outputState: 'CONFIGURED' } })],
    [
      'the alerts at 50, 80 and 100%',
      alerts('fixture-near', {
        thresholdRules: [0.5, 0.8, 1].map((p) => ({ thresholdPercent: p })),
      }),
    ],
    [
      'a services filter',
      alerts('fixture-near', {
        budgetFilter: { projects: [THIS_PROJECT], services: [GEMINI_API_SERVICE] },
      }),
    ],
    [
      '25.5 USD',
      alerts('fixture-near', {
        amount: { specifiedAmount: { currencyCode: 'USD', units: '25', nanos: 500_000_000 } },
      }),
    ],
  ])('is not a budget with %s', (_label, budget) => {
    expect(findAlertsBudgets([budget])).toEqual([]);
  });

  it('is intact only when exactly one such budget exists', () => {
    expect(alertsBudgetIntact([ALERTS, cap('fixture-cap')])).toBe(true);
    expect(alertsBudgetIntact([cap('fixture-cap')])).toBe(false);
    expect(alertsBudgetIntact([ALERTS, alerts('fixture-alerts-2')])).toBe(false);
    expect(
      alertsBudgetIntact([alerts('fixture-near', { spendCap: { outputState: 'CONFIGURED' } })]),
    ).toBe(false);
  });
});

describe('parseBudgetPage', () => {
  it('reads a recorded list page and its next-page token', () => {
    const page = { budgets: [ALERTS, cap('fixture-cap')], nextPageToken: 'fixture-token' };
    expect(parseBudgetPage(structuredClone(page))).toEqual(page);
  });

  it('reads a last page, which has no token', () => {
    expect(parseBudgetPage({ budgets: [ALERTS] })).toEqual({
      budgets: [ALERTS],
      nextPageToken: '',
    });
    expect(parseBudgetPage({})).toEqual({ budgets: [], nextPageToken: '' });
  });

  it('refuses output it cannot read', () => {
    expect(() => parseBudgetPage({ budgets: [{ ...ALERTS, thresholdRules: 0.5 }] })).toThrow(
      /budgets output/,
    );
  });
});
