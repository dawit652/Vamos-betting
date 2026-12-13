import { describe, expect, it } from 'vitest';
import { addisTime, etb, etbDeep, sanitize } from '../src/modules/agent/format';

/** How the agent MCP writes its answers: birr, Addis Ababa time, nothing private. */
describe('agent MCP answers', () => {
  it('writes santim as birr, exactly', () => {
    expect(etb(0n)).toBe('0.00');
    expect(etb('125050')).toBe('1250.50');
    expect(etb(-5n)).toBe('-0.05');
    expect(etb('100000000000000001')).toBe('1000000000000000.01');
    expect(etbDeep({ a: '1500', b: { c: ['-200', 'chapa'] }, n: 3, d: '2026-12-01' })).toEqual({
      a: '15.00',
      b: { c: ['-2.00', 'chapa'] },
      n: 3,
      d: '2026-12-01',
    });
  });

  it('gives the Addis Ababa time beside UTC', () => {
    expect(addisTime('2026-12-01T21:30:00.000Z')).toBe('2026-12-02 00:30');
  });

  it('leaves no email address or phone number, but keeps amounts, ids and dates', () => {
    expect(
      sanitize([
        'SMS from 0911223344 rejected',
        'payer +251 911 223 344 and 251911223344',
        'mail owner@example.com now',
        '912345678.00',
        'game 4821930',
        '2026-12-01T09:00:00.000Z',
        'nhb_agent_9123456789',
      ]),
    ).toEqual([
      'SMS from [phone] rejected',
      'payer [phone] and [phone]',
      'mail [email] now',
      '912345678.00',
      'game 4821930',
      '2026-12-01T09:00:00.000Z',
      'nhb_agent_9123456789',
    ]);
  });

  it('keeps ids whole even where their digits look like a phone number', () => {
    const id = 'ea833797-9112-2334-4f70-1958c64e9f4d';
    const key = `fx|0b0135aa-facd-4d50-9112-23344c34f482|${id}|2026-12-10`;
    expect(sanitize({ [id]: [id, key, `item ${id}: SMS from 0911223344`] })).toEqual({
      [id]: [id, key, `item ${id}: SMS from [phone]`],
    });
    // Only a whole UUID is an id: a phone number with dashes stays hidden.
    expect(sanitize('call 0911-2233-44 or 251-911-223-344')).toBe('call [phone] or [phone]');
  });

  it('leaves no URL and no board name in keys or values', () => {
    expect(
      sanitize({
        Hulusport: 'fetch https://mrx.example.trycloudflare.com/api/board failed',
        list: [
          'Narobet board stale',
          'Meribets and pissbett1 stale',
          'api.meribets.com 500',
          'http://10.0.0.5:8080/x?token=1 timed out',
        ],
      }),
    ).toEqual({
      'mr-x': 'fetch [url] failed',
      list: [
        'mr-z board stale',
        'mr-r and mr-p stale',
        expect.not.stringMatching(/meribets/i),
        '[url] timed out',
      ],
    });
  });
});
