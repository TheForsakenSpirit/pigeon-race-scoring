// Entry point: `node src/main.ts`. Configuration comes from the environment (see config.ts and
// README.md). Runs forever by default; with SIM_RACES=N it stops after N races and exits 0 if
// every result matched the oracle, no event was rejected and (with SIM_VERIFY on) at least one
// result was checked; 1 otherwise; 2 for a configuration error.

import { setTimeout as sleep } from 'node:timers/promises';
import { HttpClient } from './client.ts';
import { loadConfig } from './config.ts';
import { Runner, runPassed } from './runner.ts';
import { Season } from './season.ts';

const log = (line: string) => console.log(line);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    log(`${signal}: stopping`);
    process.exit(0);
  });
}

try {
  const cfg = loadConfig();
  const client = new HttpClient(cfg.baseUrl, cfg.requestTimeoutMs, log);
  const runner = new Runner(cfg, new Season(cfg.season), {
    client,
    sleep: (ms) => sleep(ms),
    now: () => Date.now(),
    log,
  });
  const summary = await runner.run();
  process.exitCode = runPassed(summary, cfg) ? 0 : 1;
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 2;
}
