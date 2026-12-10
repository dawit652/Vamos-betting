import { describe, expect, it } from 'vitest';
import {
  MRZ1_HEALTH_CHECKS,
  MRZ1_HEALTH_RECHECK_MS,
  NAROBET_RETRY_DELAYS_MS,
  narobetAttempt,
  type NarobetAttemptDeps,
} from '../src/tasks/narobet';

/**
 * One failed call of mr-z1 is not an outage (owner, 11 Dec 2026: "down" alerts came while mr-z1 was
 * back within minutes): a failed read is tried again, and a /health problem right after a good read
 * counts only when it stays.
 */
function deps(reads: (Error | null)[], problems: (string | null)[]) {
  const slept: number[] = [];
  let readCalls = 0;
  let problemCalls = 0;
  const d: NarobetAttemptDeps = {
    read: async () => {
      const outcome = reads[Math.min(readCalls, reads.length - 1)];
      readCalls += 1;
      if (outcome) throw outcome;
    },
    problem: async () => {
      const p = problems[Math.min(problemCalls, problems.length - 1)] ?? null;
      problemCalls += 1;
      return p;
    },
    sleep: async (ms) => {
      slept.push(ms);
    },
    warn: () => {},
  };
  return { d, slept, reads: () => readCalls, checks: () => problemCalls };
}

describe('narobetAttempt', () => {
  it('a good read and a ready mr-z1: fine at once', async () => {
    const t = deps([null], [null]);
    expect(await narobetAttempt(t.d)).toBeNull();
    expect(t.slept).toEqual([]);
  });

  it('a read that fails once is tried again, and the failure is not reported', async () => {
    const t = deps([new Error('mr-z1: HTTP 503'), null], [null]);
    expect(await narobetAttempt(t.d)).toBeNull();
    expect(t.reads()).toBe(2);
    expect(t.slept).toEqual([NAROBET_RETRY_DELAYS_MS[0]]);
  });

  it('a read that fails every try throws its last error', async () => {
    const t = deps([new Error('first'), new Error('second'), new Error('last')], [null]);
    await expect(narobetAttempt(t.d)).rejects.toThrow('last');
    expect(t.reads()).toBe(NAROBET_RETRY_DELAYS_MS.length + 1);
    expect(t.checks()).toBe(0);
  });

  it('a short backoff in /health after a good read clears on a recheck', async () => {
    const t = deps([null], ['mr-z1 is held back', null]);
    expect(await narobetAttempt(t.d)).toBeNull();
    expect(t.slept).toEqual([MRZ1_HEALTH_RECHECK_MS]);
  });

  it('a problem that stays over every check is reported', async () => {
    const t = deps([null], ['mr-z1 is held back: paused']);
    expect(await narobetAttempt(t.d)).toBe('mr-z1 is held back: paused');
    expect(t.checks()).toBe(MRZ1_HEALTH_CHECKS);
  });
});
