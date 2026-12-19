import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  buildOwnerAlert,
  OWNER_ALERT_MAX_LENGTH,
  OWNER_ALERT_POLICY,
  ownerAlertDelivery,
  type OwnerAlertInput,
} from './owner-alert';

/** One input per alarm (with both reasons or directions where the wording differs). */
const SAMPLES: readonly OwnerAlertInput[] = [
  { alarm: 'ladder_shadow_failed' },
  { alarm: 'source_broken', sourceId: 'src-a', sourceName: 'Football Data', reason: 'shape' },
  {
    alarm: 'source_broken',
    sourceId: 'src-a',
    sourceName: 'Football Data',
    reason: 'invalid_config',
  },
  {
    alarm: 'source_broken',
    sourceId: 'src-a',
    sourceName: 'API-Football odds: Premier League (on trial until its switch is on)',
    reason: 'pages_missing',
  },
  { alarm: 'source_stale', sourceId: 'src-b', sourceName: 'OpenLigaDB', daysUnchanged: 2 },
  { alarm: 'budget_low', creditKey: 'theoddsapi' },
  { alarm: 'alias_suspicious', count: 2, examples: ['salzburg -> FC Salzburg Frauen (women)'] },
  { alarm: 'budget_exhausted', creditKey: 'theoddsapi' },
  { alarm: 'budget_projection', creditKey: 'theoddsapi', daysUntilEmpty: 3.4 },
  { alarm: 'unauthorized', creditKey: 'theoddsapi' },
  { alarm: 'unexpected_cost', creditKey: 'theoddsapi', cost: 30, expected: 10 },
  {
    alarm: 'rate_limit_low',
    creditKey: 'SCRAPER_SECRET_API_FOOTBALL',
    remaining: 600,
    limit: 7500,
  },
  { alarm: 'sms_receipt_rejected', smsId: '0b0c7f5e-3c55-4a8e-9d36-3f1b6a5a8e11' },
  { alarm: 'sms_balance_drift', institution: 'telebirr', direction: 'credited_more_than_arrived' },
  { alarm: 'sms_balance_drift', institution: 'cbe', direction: 'missed_incoming' },
  { alarm: 'payout_float_low', institution: 'telebirr' },
  { alarm: 'sms_gateway_silent' },
  { alarm: 'sms_account_silent', account: 'telebirr:0911000001' },
  { alarm: 'sms_handset_heartbeat_missed', account: 'telebirr:0911000001' },
  { alarm: 'sms_handset_battery_low', account: 'telebirr:0911000001' },
  { alarm: 'sms_review_backlog' },
  { alarm: 'manual_payout_waiting' },
  { alarm: 'manual_payout_claim_idle' },
  { alarm: 'collection_account_changed', account: 'cbe:1000123456789', change: 'requested' },
  { alarm: 'collection_account_changed', account: 'cbe:1000123456789', change: 'approved' },
  { alarm: 'collection_account_changed', account: 'cbe:1000123456789', change: 'edited' },
  { alarm: 'collection_account_changed', account: 'cbe:1000123456789', change: 'deleted' },
  { alarm: 'market_family_moved', family: 'htft_ou', move: 'suspend', week: '2026-W45' },
  { alarm: 'market_family_moved', family: 'htft_ou', move: 'return', week: '2026-W48' },
  { alarm: 'market_family_moved', family: 'htft_ou', move: 'off', week: '2026-W52' },
  { alarm: 'service_down', service: 'Chapa', minutesDown: 3, detail: null },
  { alarm: 'service_down', service: 'mr-r', minutesDown: 47, detail: 'HTTP 502' },
  { alarm: 'service_recovered', service: 'Chapa', minutesDown: 12, downSinceMs: 1_795_000_000_000 },
  { alarm: 'manual_deposit_credited', intentId: 'i-1', amountEtb: '6,000.00', provider: 'chapa' },
  { alarm: 'apifootball_renewal_due', endDate: '2026-12-06', daysLeft: 5, ended: false },
  { alarm: 'apifootball_renewal_due', endDate: '2027-01-06', daysLeft: 1, ended: false },
  { alarm: 'apifootball_renewal_due', endDate: '2027-02-06', daysLeft: -2, ended: true },
  {
    alarm: 'result_overdue',
    eventId: 'e-1',
    gameId: '48213',
    match: 'Parma SRL v Fiorentina SRL',
    hoursSinceKickoff: 3,
    openBets: 2,
  },
  {
    alarm: 'result_overdue',
    eventId: 'e-2',
    gameId: '123456',
    match: 'Mamelodi Sundowns (W) v Copper Belts (W) and a much longer name',
    hoursSinceKickoff: 48,
    openBets: 120,
  },
  {
    alarm: 'result_board_overruled',
    eventId: 'e-3',
    gameId: '48214',
    match: 'Testland Rovers v Mockville Athletic',
    board: 'mr-p',
    applied: '2-1',
    overruled: '1-1',
  },
  {
    alarm: 'result_board_overruled',
    eventId: 'e-4',
    gameId: '1234567890123456',
    match: 'Kickstart Karnataka FC (W) v Nita Football Academy (W) and a much longer name',
    board: 'mr-p',
    applied: '10-10',
    overruled: '12-11',
  },
];

/** Words of a request or an obligation, wherever they stand. */
const REQUEST_WORDS =
  /\b(please|should|must|need|needs|needed|action|urgent|asap|make sure|todo)\b/i;

/** Verbs that open an instruction ("Check the key", "Top up the credits"). */
const IMPERATIVE_STARTS = new Set([
  'check',
  'fix',
  'restart',
  'investigate',
  'contact',
  'call',
  'ensure',
  'verify',
  'try',
  'retry',
  'click',
  'open',
  'log',
  'go',
  'consider',
  'run',
  'update',
  'replace',
  'rotate',
  'top',
  'review',
  'approve',
  'reply',
  'wait',
]);

/** The first word of every sentence of a message. */
const sentenceStarts = (message: string): string[] =>
  message.split(/(?<=[.:;])\s+/).map((sentence) => sentence.split(/\s+/)[0]?.toLowerCase() ?? '');

// eslint-disable-next-line no-control-regex
const abnormal = (text: string): boolean => /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(text);

describe('buildOwnerAlert', () => {
  it('keeps every message to one plain line of at most 160 characters', () => {
    expect(OWNER_ALERT_MAX_LENGTH).toBe(160);
    for (const input of SAMPLES) {
      const { message } = buildOwnerAlert(input);
      expect(message.length, message).toBeLessThanOrEqual(OWNER_ALERT_MAX_LENGTH);
      expect(message.length, message).toBeGreaterThan(20);
      expect(abnormal(message), message).toBe(false);
      expect(message, message).toBe(message.trim());
    }
  });

  it('says what was done and never what to do', () => {
    for (const input of SAMPLES) {
      const { message } = buildOwnerAlert(input);
      expect(message, message).not.toMatch(REQUEST_WORDS);
      for (const start of sentenceStarts(message)) {
        expect(IMPERATIVE_STARTS.has(start), `${start}: ${message}`).toBe(false);
      }
      expect(message, message).not.toContain('?');
      expect(message, message).not.toContain('!');
    }
  });

  it('says what was done for the alarms that act', () => {
    const text = (input: OwnerAlertInput) => buildOwnerAlert(input).message;
    expect(text({ alarm: 'budget_exhausted', creditKey: 'k' })).toBe(
      'Bookmaker odds credits are used up: odds reads are stopped until the 1st.',
    );
    expect(text({ alarm: 'budget_low', creditKey: 'k' })).toMatch(/read less often/);
    expect(
      text({ alarm: 'alias_suspicious', count: 7, examples: ['salzburg -> FC Salzburg Frauen'] }),
    ).toBe(
      '7 team link(s) look wrong (another side or another club), e.g. salzburg -> FC Salzburg ' +
        'Frauen. Nothing was changed; they are listed under Feed → Aliases.',
    );
    expect(text({ alarm: 'unauthorized', creditKey: 'k' })).toMatch(
      /reads with that key are stopped/,
    );
    expect(
      text({ alarm: 'source_broken', sourceId: 's', sourceName: 'Football Data', reason: 'shape' }),
    ).toBe(
      'Football Data: its pages no longer read as before. Nothing from them is stored; the league runs on its other sources.',
    );
    expect(
      text({ alarm: 'source_broken', sourceId: 's', sourceName: 'Odds', reason: 'pages_missing' }),
    ).toBe(
      'Odds: pages left unread, so matches on them get no prices and stay closed. The pages read are used.',
    );
    expect(text({ alarm: 'sms_receipt_rejected', smsId: 'x' })).toMatch(/stays credited/);
    expect(text({ alarm: 'ladder_shadow_failed' })).toMatch(/nothing was changed/);
  });

  it('gives a stable key of the alarm name and its subject', () => {
    const key = (input: OwnerAlertInput) => buildOwnerAlert(input).key;
    expect(key({ alarm: 'ladder_shadow_failed' })).toBe('ladder_shadow_failed');
    expect(key({ alarm: 'source_broken', sourceId: 'a', sourceName: 'A', reason: 'shape' })).toBe(
      'source_broken|a',
    );
    // The same condition under another name or reason keeps its key; another subject does not.
    expect(
      key({
        alarm: 'source_broken',
        sourceId: 'a',
        sourceName: 'Renamed',
        reason: 'invalid_config',
      }),
    ).toBe('source_broken|a');
    expect(
      key({ alarm: 'source_broken', sourceId: 'b', sourceName: 'A', reason: 'shape' }),
    ).not.toBe('source_broken|a');
    // Low and exhausted are different alarms of one credit key: the worse one is not held back.
    expect(key({ alarm: 'budget_low', creditKey: 'k' })).not.toBe(
      key({ alarm: 'budget_exhausted', creditKey: 'k' }),
    );
    // Day counts and costs are in the message, not the key.
    expect(key({ alarm: 'source_stale', sourceId: 'a', sourceName: 'A', daysUnchanged: 2 })).toBe(
      key({ alarm: 'source_stale', sourceId: 'a', sourceName: 'A', daysUnchanged: 9 }),
    );
    const keys = SAMPLES.map(key);
    expect(new Set(keys).size).toBe(keys.length - 2); // the three source_broken samples share one
  });

  it('carries no personal data: no ids of SMS, phones or amounts', () => {
    const { message, key } = buildOwnerAlert({
      alarm: 'sms_receipt_rejected',
      smsId: '0b0c7f5e-3c55-4a8e-9d36-3f1b6a5a8e11',
    });
    expect(message).not.toMatch(/\d{5,}/);
    expect(message).not.toContain('0b0c7f5e');
    // One key for every contradicted SMS: a summary, never a text per deposit (owner, 20 Nov).
    expect(key).toBe('sms_receipt_rejected');
  });

  it('texts only the important alarms, and money alarms at most every few hours', () => {
    const minute = 60_000;
    const hour = 60 * minute;
    for (const alarm of [
      'sms_handset_heartbeat_missed',
      'sms_handset_battery_low',
      'sms_review_backlog',
      'manual_payout_claim_idle',
    ] as const) {
      expect(OWNER_ALERT_POLICY[alarm].send, alarm).toBe(false);
    }
    for (const alarm of [
      'sms_gateway_silent',
      'sms_account_silent',
      'manual_payout_waiting',
      'payout_float_low',
      'sms_receipt_rejected',
      'sms_balance_drift',
    ] as const) {
      expect(OWNER_ALERT_POLICY[alarm].send, alarm).toBe(true);
      expect(OWNER_ALERT_POLICY[alarm].repeatMs, alarm).toBeGreaterThanOrEqual(6 * hour);
    }
    // A configured interval only ever lengthens the alarm's own window.
    expect(ownerAlertDelivery({ alarm: 'sms_gateway_silent' }, 3 * minute)).toEqual({
      send: true,
      intervalMs: 6 * hour,
      telegramOnly: false,
    });
    expect(ownerAlertDelivery({ alarm: 'sms_gateway_silent' }, 12 * hour).intervalMs).toBe(
      12 * hour,
    );
    expect(ownerAlertDelivery({ alarm: 'sms_review_backlog' }, 30 * minute).send).toBe(false);
  });

  it('says once a day on Telegram how much money waits to be credited', () => {
    const line = {
      alarm: 'money_not_credited',
      date: '2026-11-23',
      count: 3,
      amountEtb: '1250.00',
      oldestDate: '2026-11-20',
    } as const;
    expect(buildOwnerAlert(line)).toEqual({
      key: 'money_not_credited|2026-11-23',
      message:
        'Money not credited: 3 payment(s), ETB 1250.00, the oldest from 2026-11-20. Open Money not credited in the back office.',
    });
    expect(ownerAlertDelivery(line, 30 * 60_000)).toMatchObject({ send: true, telegramOnly: true });
  });

  it('tells of the API-Football payment once a day on Telegram, never its amount', () => {
    const due = (daysLeft: number, ended = false) =>
      buildOwnerAlert({ alarm: 'apifootball_renewal_due', endDate: '2026-12-06', daysLeft, ended });
    expect(due(5)).toEqual({
      key: 'apifootball_renewal_due|2026-12-06',
      message:
        'API-Football subscription payment is due on 2026-12-06, in 5 days. Without it the leagues lose their fixtures, results and prices.',
    });
    expect(due(1).message).toContain('2026-12-06, tomorrow.');
    expect(due(0).message).toContain('2026-12-06, today.');
    expect(due(-1, true).message).toBe(
      'The API-Football subscription is not active (end date 2026-12-06): the leagues lose their fixtures, results and prices until it is paid.',
    );
    for (const message of [due(5).message, due(-1, true).message]) {
      expect(message).not.toMatch(/ETB|USD|\$|€|price of|plan|\d+\.\d\d/i);
    }
    expect(
      ownerAlertDelivery(
        { alarm: 'apifootball_renewal_due', endDate: '2026-12-06', daysLeft: 5, ended: false },
        30 * 60_000,
      ),
    ).toEqual({ send: true, intervalMs: 20 * 3_600_000, telegramOnly: true });
  });

  it('repeats a service-down alert every 15 minutes on Telegram only, then says it works again', () => {
    const minute = 60_000;
    const down = {
      alarm: 'service_down' as const,
      service: 'Chapa',
      minutesDown: 18,
      detail: 'payment initiation fails',
    };
    // Exactly 15 minutes, even when OWNER_ALERT_MIN_INTERVAL_MINUTES is longer.
    expect(ownerAlertDelivery(down, 30 * minute)).toEqual({
      send: true,
      intervalMs: 15 * minute,
      telegramOnly: true,
    });
    expect(buildOwnerAlert(down)).toEqual({
      key: 'service_down|Chapa',
      message:
        'Chapa is down for 18 min: payment initiation fails. Repeated every 15 min until it works again.',
    });
    const back = {
      alarm: 'service_recovered' as const,
      service: 'Chapa',
      minutesDown: 42,
      downSinceMs: 1_795_000_000_000,
    };
    expect(buildOwnerAlert(back)).toEqual({
      key: 'service_recovered|Chapa|1795000000000',
      message: 'Chapa works again, after 42 min down.',
    });
    expect(ownerAlertDelivery(back, 30 * minute).telegramOnly).toBe(true);
  });

  it("tells on Telegram, once per match, that API-Football's score settled it over a board's (R27)", () => {
    const input = {
      alarm: 'result_board_overruled',
      eventId: 'e-3',
      gameId: '48214',
      match: 'Testland Rovers v Mockville Athletic',
      board: 'mr-p',
      applied: '2-1',
      overruled: '1-1',
    } as const;
    expect(buildOwnerAlert(input)).toEqual({
      key: 'result_board_overruled|e-3',
      message:
        "Testland Rovers v Mockville Athletic (game 48214) settled 2-1 on API-Football's score; mr-p said 1-1. API-Football decides when they differ.",
    });
    expect(ownerAlertDelivery(input, 30 * 60_000)).toEqual({
      send: true,
      intervalMs: 30 * 60_000,
      telegramOnly: true,
    });
  });

  it('uses the singular for one day', () => {
    expect(
      buildOwnerAlert({ alarm: 'source_stale', sourceId: 'a', sourceName: 'A', daysUnchanged: 1 })
        .message,
    ).toMatch(/for 1 day\./);
  });

  it('holds the length limit, one line and the key shape for any names', () => {
    const textArb = fc.string({ unit: 'binary', maxLength: 400 });
    const inputArb: fc.Arbitrary<OwnerAlertInput> = fc.oneof(
      fc.record({
        alarm: fc.constant('source_broken' as const),
        sourceId: textArb,
        sourceName: textArb,
        reason: fc.constantFrom('shape' as const, 'invalid_config' as const),
      }),
      fc.record({
        alarm: fc.constant('source_stale' as const),
        sourceId: textArb,
        sourceName: textArb,
        daysUnchanged: fc.oneof(fc.integer({ min: -5, max: 10_000 }), fc.double({ noNaN: false })),
      }),
      fc.record({
        alarm: fc.constant('budget_projection' as const),
        creditKey: textArb,
        daysUntilEmpty: fc.double({ noNaN: false }),
      }),
      fc.record({
        alarm: fc.constant('unexpected_cost' as const),
        creditKey: textArb,
        cost: fc.double({ noNaN: false }),
        expected: fc.integer({ min: 0, max: 1_000_000 }),
      }),
      fc.record({
        alarm: fc.constant('sms_balance_drift' as const),
        institution: textArb,
        direction: fc.constantFrom(
          'credited_more_than_arrived' as const,
          'missed_incoming' as const,
        ),
      }),
      fc.record({ alarm: fc.constant('sms_receipt_rejected' as const), smsId: textArb }),
      fc.record({ alarm: fc.constant('payout_float_low' as const), institution: textArb }),
      fc.record({ alarm: fc.constant('sms_account_silent' as const), account: textArb }),
      fc.record({ alarm: fc.constant('sms_handset_heartbeat_missed' as const), account: textArb }),
      fc.record({ alarm: fc.constant('sms_handset_battery_low' as const), account: textArb }),
    );
    fc.assert(
      fc.property(inputArb, (input) => {
        const { key, message } = buildOwnerAlert(input);
        expect(Array.from(message).length).toBeLessThanOrEqual(OWNER_ALERT_MAX_LENGTH);
        expect(abnormal(message)).toBe(false);
        expect(message).toBe(message.trim());
        expect(message.length).toBeGreaterThan(0);
        expect(abnormal(key)).toBe(false);
        expect(key.startsWith(input.alarm)).toBe(true);
        // The same input always gives the same alert.
        expect(buildOwnerAlert(input)).toEqual({ key, message });
      }),
      { numRuns: 300 },
    );
  });
});
