import type { RouterConfig } from '../ports.ts';

export const POLICY_NAMES = [
  'always-cloud',
  'firebase-default',
  'cascade-no-learning',
  'bank-no-gates',
  'vote-only',
  'ratchet-no-shadow',
  'ratchet',
  'inattentive',
] as const;
export type PolicyName = (typeof POLICY_NAMES)[number];
export const POLICIES: Record<
  PolicyName,
  { config: RouterConfig; agent: 'attentive' | 'inattentive' }
> = {
  'always-cloud': preset('always-cloud', false, false, false, false, false, 'model', 'cloud-only'),
  'firebase-default': preset(
    'firebase-default',
    false,
    false,
    false,
    false,
    false,
    'model',
    'prefer-device',
  ),
  'cascade-no-learning': preset('cascade-no-learning', false, true, false, true, true),
  'bank-no-gates': preset('bank-no-gates', true, false, false, false, false),
  'vote-only': preset('vote-only', true, false, false, false, false, 'vote'),
  'ratchet-no-shadow': preset('ratchet-no-shadow', true, true, true, true, false),
  ratchet: preset('ratchet', true, true, true, true, true),
  inattentive: { ...preset('inattentive', true, true, true, true, true), agent: 'inattentive' },
};

function preset(
  name: PolicyName,
  retrieval: boolean,
  trust: boolean,
  vote: boolean,
  validity: boolean,
  shadow: boolean,
  answerer: RouterConfig['answerer'] = 'model',
  route: RouterConfig['route'] = 'device-first',
): { config: RouterConfig; agent: 'attentive' } {
  return {
    config: { name, retrieval, gates: { trust, vote, validity }, shadow, answerer, route },
    agent: 'attentive',
  };
}
