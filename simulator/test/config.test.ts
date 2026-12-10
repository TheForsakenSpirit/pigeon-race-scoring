import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { loadConfig } from '../src/config.ts';

describe('loadConfig: birds per loft', () => {
  const birds = (env: Record<string, string>) => {
    const { birdsMin, birdsMax } = loadConfig(env).season;
    return [birdsMin, birdsMax];
  };

  it('defaults to 3-6', () => {
    assert.deepEqual(birds({}), [3, 6]);
  });

  it('an explicit min above the default max raises the default max with it', () => {
    assert.deepEqual(birds({ SIM_BIRDS_MIN: '10' }), [10, 10]);
    assert.deepEqual(birds({ SIM_BIRDS_MIN: '4' }), [4, 6]);
  });

  it('an explicit max below the default min lowers the default min with it', () => {
    assert.deepEqual(birds({ SIM_BIRDS_MAX: '2' }), [2, 2]);
    assert.deepEqual(birds({ SIM_BIRDS_MAX: '8' }), [3, 8]);
    assert.deepEqual(birds({ SIM_BIRDS_MIN: '1', SIM_BIRDS_MAX: '2' }), [1, 2]);
  });

  it('still validates each bound', () => {
    assert.throws(() => loadConfig({ SIM_BIRDS_MAX: '0' }), /SIM_BIRDS_MAX=0/);
    assert.throws(() => loadConfig({ SIM_BIRDS_MIN: '51' }), /SIM_BIRDS_MIN=51/);
    assert.throws(() => loadConfig({ SIM_BIRDS_MIN: '2.5' }), /SIM_BIRDS_MIN=2.5/);
  });

  it('an explicit pair with max < min is a config error, and main exits 2', () => {
    assert.throws(() => loadConfig({ SIM_BIRDS_MIN: '10', SIM_BIRDS_MAX: '8' }), /SIM_BIRDS_MAX=8 is below SIM_BIRDS_MIN=10/);
    const main = fileURLToPath(new URL('../src/main.ts', import.meta.url));
    const run = spawnSync(process.execPath, [main], {
      env: { PATH: process.env.PATH, SIM_BIRDS_MIN: '10', SIM_BIRDS_MAX: '8', BASE_URL: 'http://127.0.0.1:9' },
      encoding: 'utf8',
      timeout: 10_000,
    });
    assert.equal(run.status, 2, run.stderr);
    assert.match(run.stderr, /SIM_BIRDS_MAX=8 is below SIM_BIRDS_MIN=10/);
  });
});
