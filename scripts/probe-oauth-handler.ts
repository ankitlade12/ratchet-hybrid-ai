// RED stub: the contract's names and types, with a substring check in the body, the way the
// research's shell probe read the Location header by eye.

export type OAuthHandlerState = 'registered' | 'missing' | 'unknown';

export function classifyOAuthLocation(location: string | null): OAuthHandlerState {
  if (location === null) return 'unknown';
  return location.includes('signin/identifier') ? 'registered' : 'missing';
}
