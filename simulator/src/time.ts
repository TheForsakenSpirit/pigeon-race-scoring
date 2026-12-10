// Time helpers. All simulated times are epoch milliseconds in whole seconds.

export const SECOND = 1_000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/**
 * ISO 8601 UTC in the brief's form, `2026-06-01T07:12:30Z`. Milliseconds are written only when
 * they are not zero (the simulator never produces them).
 */
export function iso(ms: number): string {
  const s = new Date(ms).toISOString();
  return s.endsWith('.000Z') ? `${s.slice(0, -5)}Z` : s;
}

/** Rounds to whole seconds. */
export function toSecond(ms: number): number {
  return Math.round(ms / SECOND) * SECOND;
}

/** `2026-06-01 07:12Z`, for logs. */
export function shortTime(ms: number): string {
  return `${iso(ms).slice(0, 16).replace('T', ' ')}Z`;
}
