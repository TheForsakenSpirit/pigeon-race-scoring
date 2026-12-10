import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runPassed } from '../src/runner.ts';

describe('runPassed (exit code of a finite run)', () => {
  const ok = { races: 10, checks: 12, mismatches: 0, rejected: 0 };

  it('passes when every check matched and nothing was rejected', () => {
    assert.equal(runPassed(ok, { verify: true }), true);
  });

  it('fails on a mismatch or a rejected event', () => {
    assert.equal(runPassed({ ...ok, mismatches: 1 }, { verify: true }), false);
    assert.equal(runPassed({ ...ok, rejected: 1 }, { verify: true }), false);
  });

  it('fails a verified run that compared no result at all', () => {
    assert.equal(runPassed({ ...ok, checks: 0 }, { verify: true }), false);
  });

  it('does not require checks when verification is off', () => {
    assert.equal(runPassed({ ...ok, checks: 0 }, { verify: false }), true);
  });
});
