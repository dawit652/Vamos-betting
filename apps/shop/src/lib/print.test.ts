import { describe, expect, it } from 'vitest';
import {
  MAX_PAGE_MM,
  MIN_PAGE_MM,
  PAGE_SLACK_MM,
  receiptPageCss,
  receiptPageHeightMm,
  usesTicketLength,
} from './print';

describe('usesTicketLength', () => {
  it("is only on when the device chose the ticket's own length", () => {
    const root = (value?: string) =>
      ({ dataset: value === undefined ? {} : { printLength: value } }) as unknown as HTMLElement;
    expect(usesTicketLength(root())).toBe(false);
    expect(usesTicketLength(root('paper'))).toBe(false);
    expect(usesTicketLength(root('ticket'))).toBe(true);
  });
});

describe('receiptPageHeightMm', () => {
  it('is the content height in whole millimetres plus the slack', () => {
    // 4 inches (96 px each) = 101.6 mm, rounded up to 102.
    expect(receiptPageHeightMm(96 * 4)).toBe(Math.ceil(25.4 * 4) + PAGE_SLACK_MM);
    expect(receiptPageHeightMm(1000)).toBe(Math.ceil((1000 * 25.4) / 96) + PAGE_SLACK_MM);
  });

  it('never cuts the content: the page is always at least as tall as it', () => {
    for (let px = 0; px <= 4000; px += 37) {
      expect(receiptPageHeightMm(px)).toBeGreaterThanOrEqual(
        Math.min((px * 25.4) / 96, MAX_PAGE_MM),
      );
    }
  });

  it('stays within bounds and treats nonsense as an empty receipt', () => {
    expect(receiptPageHeightMm(0)).toBe(MIN_PAGE_MM);
    expect(receiptPageHeightMm(-5)).toBe(MIN_PAGE_MM);
    expect(receiptPageHeightMm(Number.NaN)).toBe(MIN_PAGE_MM);
    expect(receiptPageHeightMm(Number.POSITIVE_INFINITY)).toBe(MIN_PAGE_MM);
    expect(receiptPageHeightMm(10_000_000)).toBe(MAX_PAGE_MM);
  });
});

describe('receiptPageCss', () => {
  it('sets the default and the named page to the roll width, the height and no margins', () => {
    const css = receiptPageCss('80', 96 * 4);
    const h = receiptPageHeightMm(96 * 4);
    expect(css).toBe(
      `@page { size: 80mm ${h}mm; margin: 0; } @page receipt80 { size: 80mm ${h}mm; margin: 0; }`,
    );
    expect(receiptPageCss('58', 96)).toContain('@page receipt58 { size: 58mm ');
  });
});
