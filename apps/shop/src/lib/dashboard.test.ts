import { describe, expect, it } from 'vitest';
import {
  dashboardPath,
  netVerdict,
  periodRange,
  rangeProblem,
  santimMinus,
  totalBreakdown,
} from './dashboard';

describe('sales dashboard periods (Addis Ababa calendar)', () => {
  // Wednesday 2 Dec 2026, 22:30 in Addis Ababa (19:30 UTC).
  const now = new Date('2026-12-02T19:30:00Z');

  it('runs today, Monday to today, and the 1st to today', () => {
    expect(periodRange('daily', now)).toEqual({ from: '2026-12-02', to: '2026-12-02' });
    expect(periodRange('weekly', now)).toEqual({ from: '2026-11-30', to: '2026-12-02' });
    expect(periodRange('monthly', now)).toEqual({ from: '2026-12-01', to: '2026-12-02' });
    // 21:30 UTC is already Thursday 3 Dec in Addis Ababa.
    expect(periodRange('daily', new Date('2026-12-02T21:30:00Z')).from).toBe('2026-12-03');
  });

  it('refuses what the API refuses', () => {
    expect(rangeProblem({ from: '2026-12-01', to: '2026-12-02' })).toBeNull();
    expect(rangeProblem({ from: '', to: '2026-12-02' })).toBe('missing');
    expect(rangeProblem({ from: '2026-12-03', to: '2026-12-02' })).toBe('order');
    expect(rangeProblem({ from: '2025-12-01', to: '2026-12-01' })).toBeNull(); // 366 days
    expect(rangeProblem({ from: '2025-11-30', to: '2026-12-01' })).toBe('too_long');
  });

  it('asks the cashier or the owner route, one shop only for an owner', () => {
    const range = { from: '2026-12-01', to: '2026-12-02' };
    expect(dashboardPath(false, range, 'x')).toBe(
      '/shop/desk/dashboard?from=2026-12-01&to=2026-12-02',
    );
    expect(dashboardPath(true, range, null)).toBe(
      '/shop/owner/dashboard?from=2026-12-01&to=2026-12-02',
    );
    expect(dashboardPath(true, range, 'shop-1')).toBe(
      '/shop/owner/dashboard?from=2026-12-01&to=2026-12-02&shopId=shop-1',
    );
  });

  it('subtracts santim exactly', () => {
    expect(santimMinus('100000000000000001', '2')).toBe('99999999999999999');
    expect(santimMinus('500', '1250')).toBe('-750');
  });
});

describe('dashboard totals', () => {
  const board = {
    confirmed: { count: 3, stake: '120000', potentialWin: '900000' },
    cancellations: { count: 1, amount: '5000' },
    cash: { deposits: 2, depositAmount: '30000', withdrawals: 1, withdrawalAmount: '7000' },
    payouts: { count: 1, amount: '40000' },
    totals: { in: '155000', out: '52000', net: '103000' },
  };

  it('names the parts of Total in and Total out when they add up exactly', () => {
    expect(totalBreakdown(board)).toEqual({
      in: [
        { key: 'stakes', amount: '120000' },
        { key: 'cancelled', amount: '5000' },
        { key: 'deposits', amount: '30000' },
      ],
      out: [
        { key: 'payouts', amount: '40000' },
        { key: 'cancelled', amount: '5000' },
        { key: 'withdrawals', amount: '7000' },
      ],
    });
  });

  it('adds beyond the safe integer range without rounding', () => {
    const big = {
      ...board,
      confirmed: { ...board.confirmed, stake: '9007199254740993' },
      totals: { in: '9007199254775993', out: '52000', net: '9007199254723993' },
    };
    expect(totalBreakdown(big)).not.toBeNull();
    expect(
      totalBreakdown({ ...big, totals: { ...big.totals, in: '9007199254775992' } }),
    ).toBeNull();
  });

  it('shows no breakdown when the parts do not add up', () => {
    expect(totalBreakdown({ ...board, totals: { ...board.totals, in: '155001' } })).toBeNull();
    expect(totalBreakdown({ ...board, totals: { ...board.totals, out: '51999' } })).toBeNull();
  });

  it('calls a positive net profit, a negative one loss and zero nothing', () => {
    expect(netVerdict('1')).toBe('profit');
    expect(netVerdict('-1')).toBe('loss');
    expect(netVerdict('0')).toBeNull();
    expect(netVerdict('-9007199254740993')).toBe('loss');
  });
});
