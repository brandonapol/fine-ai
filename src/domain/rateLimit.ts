export type RateWindow = { readonly count: number; readonly resetAt: number };
export type RateState = ReadonlyMap<string, RateWindow>;

export type RateLimitOptions = { readonly limit: number; readonly windowMs: number };

export type RateDecision = {
  readonly allowed: boolean;
  readonly retryAfterMs: number;
  readonly state: RateState;
};

export const emptyRateState: RateState = new Map();

const prune = (state: RateState, now: number): Map<string, RateWindow> =>
  new Map([...state].filter(([, window]) => window.resetAt > now));

export const hitRateLimit = (
  state: RateState,
  key: string,
  now: number,
  options: RateLimitOptions,
): RateDecision => {
  const live = prune(state, now);
  const current = live.get(key);
  if (current === undefined) {
    live.set(key, { count: 1, resetAt: now + options.windowMs });
    return { allowed: true, retryAfterMs: 0, state: live };
  }
  if (current.count >= options.limit) {
    return { allowed: false, retryAfterMs: current.resetAt - now, state: live };
  }
  live.set(key, { count: current.count + 1, resetAt: current.resetAt });
  return { allowed: true, retryAfterMs: 0, state: live };
};

export const clearRateLimit = (state: RateState, key: string): RateState =>
  new Map([...state].filter(([entry]) => entry !== key));
