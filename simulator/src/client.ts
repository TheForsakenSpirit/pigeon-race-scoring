// HTTP to the app: POST /events and GET /races/{race_id}/results, with built-in fetch only.
//
// Network errors, timeouts and 5xx are retried with exponential backoff until they succeed (the
// brief: the sender repeats a request after an error or a timeout, and the app deduplicates).
// A 4xx is never retried: the app rejected the event as unusable, which means a bug in the
// simulator, so it is logged and dropped.

import { setTimeout as sleep } from 'node:timers/promises';
import type { SimEvent } from './events.ts';
import type { ResultRow } from './expected.ts';

export type PostOutcome = { ok: true; status: number } | { ok: false; status: number; body: string };

export type ResultsOutcome = { ok: true; rows: ResultRow[] } | { ok: false; status: number; body: string };

export interface Client {
  post(event: SimEvent): Promise<PostOutcome>;
  results(raceId: string): Promise<ResultsOutcome>;
}

const BACKOFF_START_MS = 250;
const BACKOFF_MAX_MS = 10_000;

export class HttpClient implements Client {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly log: (line: string) => void;
  /** Requests that were repeated after a network error, timeout or 5xx. */
  retries = 0;

  constructor(baseUrl: string, timeoutMs: number, log: (line: string) => void) {
    this.baseUrl = baseUrl;
    this.timeoutMs = timeoutMs;
    this.log = log;
  }

  async post(event: SimEvent): Promise<PostOutcome> {
    const body = JSON.stringify(event);
    const res = await this.request('POST', '/events', body);
    if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status };
    return { ok: false, status: res.status, body: res.text };
  }

  async results(raceId: string): Promise<ResultsOutcome> {
    const res = await this.request('GET', `/races/${encodeURIComponent(raceId)}/results`);
    if (res.status !== 200) return { ok: false, status: res.status, body: res.text };
    try {
      const rows = JSON.parse(res.text) as unknown;
      if (!Array.isArray(rows)) return { ok: false, status: res.status, body: `not an array: ${res.text}` };
      return {
        ok: true,
        rows: rows.map((r: { ring: string; speed_m_per_min: number }) => ({ ring: r.ring, speed_m_per_min: r.speed_m_per_min })),
      };
    } catch {
      return { ok: false, status: res.status, body: `invalid JSON: ${res.text}` };
    }
  }

  /** Sends until there is a non-5xx answer. */
  private async request(method: 'GET' | 'POST', path: string, body?: string): Promise<{ status: number; text: string }> {
    for (let attempt = 0; ; attempt++) {
      let problem: string;
      try {
        const res = await fetch(`${this.baseUrl}${path}`, {
          method,
          body,
          headers: body === undefined ? undefined : { 'content-type': 'application/json' },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const text = await res.text();
        if (res.status < 500) return { status: res.status, text };
        problem = `HTTP ${res.status} ${text.slice(0, 200)}`;
      } catch (err) {
        problem = describe(err);
      }
      this.retries++;
      const wait = Math.min(BACKOFF_MAX_MS, BACKOFF_START_MS * 2 ** attempt);
      // Quiet for the first couple of retries; after that, every retry is worth a line.
      if (attempt >= 2) this.log(`retry ${method} ${path} in ${wait} ms (attempt ${attempt + 1}): ${problem}`);
      await sleep(wait);
    }
  }
}

function describe(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as { cause?: { code?: string; message?: string } }).cause;
    return cause?.code ?? cause?.message ?? `${err.name}: ${err.message}`;
  }
  return String(err);
}
