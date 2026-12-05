import { describe, expect, it } from 'vitest';
import { HOUR_MS, KICKOFF_TOLERANCE_MS, MINUTE_MS } from '../constants';
import { placeholderKickoffs } from './placeholder';
import { fixtureObs, KICKOFF } from './testkit';

/** Round of `n` pairings: API-Football at one instant, football-data.org at `fdTime(i)`. */
function round(n: number, fdTime: (i: number) => number) {
  const af = [];
  const fd = [];
  for (let i = 0; i < n; i++) {
    const names = { homeTeamId: `home-${i}`, awayTeamId: `away-${i}` };
    af.push(fixtureObs({ source: 'af', upstream: 'api-sports', kickoff: KICKOFF, names }));
    fd.push(fixtureObs({ source: 'fd', upstream: 'football-data.org', kickoff: fdTime(i), names }));
  }
  return { af, fd };
}

describe('F1p a whole round at one instant is a placeholder (G4, 4 Dec 2026)', () => {
  it('a round another upstream lists at other times is time unknown, all of it', () => {
    // LaLiga round 16: football-data.org has Friday to Monday, API-Football all at one instant.
    const { af, fd } = round(10, (i) => KICKOFF - 30 * HOUR_MS + i * 7 * HOUR_MS);
    const extra = fixtureObs({
      source: 'af',
      upstream: 'api-sports',
      kickoff: KICKOFF,
      names: { homeTeamId: 'home-x', awayTeamId: 'away-x' },
    });
    const out = placeholderKickoffs([...af, ...fd, extra]);
    expect(out.size).toBe(11);
    for (const o of [...af, extra]) expect(out.has(o)).toBe(true);
    for (const o of fd) expect(out.has(o)).toBe(false);
  });

  it('a real common kickoff (the EFL on Saturday 15:00) is never one', () => {
    const { af, fd } = round(10, () => KICKOFF + KICKOFF_TOLERANCE_MS);
    expect(placeholderKickoffs([...af, ...fd]).size).toBe(0);
    // Half agreeing is enough to keep it.
    const half = round(6, (i) => (i < 3 ? KICKOFF : KICKOFF + 5 * HOUR_MS));
    expect(placeholderKickoffs([...half.af, ...half.fd]).size).toBe(0);
  });

  it('too small a group, too few compared, or another source of the same upstream: nothing', () => {
    const small = round(4, () => KICKOFF + 5 * HOUR_MS);
    expect(placeholderKickoffs([...small.af, ...small.fd]).size).toBe(0);
    const few = round(6, () => KICKOFF + 5 * HOUR_MS);
    expect(placeholderKickoffs([...few.af, ...few.fd.slice(0, 2)]).size).toBe(0);
    const same = round(6, () => KICKOFF + 5 * HOUR_MS);
    const sameUpstream = same.fd.map((o) => ({ ...o, upstream: 'api-sports' }));
    expect(placeholderKickoffs([...same.af, ...sameUpstream]).size).toBe(0);
  });

  it('the order of the observations does not matter; only scheduled fixtures count', () => {
    const { af, fd } = round(6, (i) => KICKOFF + (i + 1) * 30 * MINUTE_MS);
    const all = [...af, ...fd];
    expect(placeholderKickoffs([...all].reverse()).size).toBe(placeholderKickoffs(all).size);
    const postponed = af.map((o) => ({ ...o, obs: { ...o.obs, status: 'postponed' as const } }));
    expect(placeholderKickoffs([...postponed, ...fd]).size).toBe(0);
  });
});
