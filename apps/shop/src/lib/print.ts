/**
 * Printing a receipt on one sheet (owner, 2 Dec 2026: after the barcode and the payout code the
 * printer fed an empty sheet with the browser's "Nahubet" title at the top and the address at the
 * bottom, then cut). The print rules in globals.css give the page no margins, so the browser has no
 * room for its header and footer, and print only the receipt.
 *
 * Two ways to end the page, chosen per device on the Printer page (`data-print-length`):
 * - "paper" (the default): the app names no page size. The receipt prints from the top left of
 *   whatever paper the driver offers (80 x 297, 80 x 3276, A4 ...), so it is never centred on a
 *   taller sheet and its last lines never move to a second sheet. An `@page` size that differs from
 *   the driver's paper made exactly that: the small page sat in the middle of the big sheet and the
 *   payout code spilled onto a second one (owner, 2 Dec 2026, after the first one-page update).
 * - "ticket": the page is set exactly as long as what prints, for a driver that honours the page
 *   size and then cuts right after the ticket: the receipt is measured with the print rules
 *   applied (`:root.printing` repeats them on screen for that one moment, without a repaint), then
 *   `@page` gets that height and the browser prints.
 */

/** Millimetres per CSS pixel (CSS pixels are 1/96 inch). */
export const MM_PER_PX = 25.4 / 96;
/** Added below the receipt so a rounding difference never spills a line onto a second page. */
export const PAGE_SLACK_MM = 3;
/** Shortest and longest page set (thermal drivers take pages up to about 3 m). */
export const MIN_PAGE_MM = 40;
export const MAX_PAGE_MM = 3000;

export type ReceiptPaper = '58' | '80';

/** The page height for content `heightPx` tall: whole millimetres, plus the slack, within bounds. */
export function receiptPageHeightMm(heightPx: number): number {
  const content = Number.isFinite(heightPx) && heightPx > 0 ? heightPx : 0;
  const mm = Math.ceil(content * MM_PER_PX) + PAGE_SLACK_MM;
  return Math.min(Math.max(mm, MIN_PAGE_MM), MAX_PAGE_MM);
}

/** The `@page` rules for a receipt of `heightPx` on a `paper` mm roll, margins 0 (no header or footer). */
export function receiptPageCss(paper: ReceiptPaper, heightPx: number): string {
  const size = `size: ${paper}mm ${receiptPageHeightMm(heightPx)}mm; margin: 0;`;
  return `@page { ${size} } @page receipt${paper} { ${size} }`;
}

/** The roll this device prints on: its print settings first, else the receipt's own width. */
export function receiptPaper(root: HTMLElement, doc: Document): ReceiptPaper {
  const set = root.dataset.printPaper;
  if (set === '58' || set === '80') return set;
  return doc.querySelector('.receipt-58') !== null ? '58' : '80';
}

const STYLE_ID = 'receipt-page-size';

/** Whether this device sets the page as long as the ticket (else it prints on the driver's paper). */
export function usesTicketLength(root: HTMLElement): boolean {
  return root.dataset.printLength === 'ticket';
}

/**
 * Prints the page's receipt on one sheet. By default on the driver's own paper from the top left;
 * with this device's "ticket's own length" setting on a page as long as the receipt. Measuring is
 * best effort: if it fails the page still prints (margins 0, the driver's paper length).
 */
export function printReceipt(): void {
  try {
    const root = document.documentElement;
    // A page size set by an earlier print must not outlive the setting that asked for it.
    document.getElementById(STYLE_ID)?.remove();
    if (usesTicketLength(root)) {
      root.classList.add('printing');
      let heightPx: number;
      try {
        heightPx = document.body.getBoundingClientRect().height;
      } finally {
        root.classList.remove('printing');
      }
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = receiptPageCss(receiptPaper(root, document), heightPx);
      document.head.appendChild(style);
    }
  } catch {
    // Print anyway.
  }
  window.print();
}

/**
 * Prints a full page sheet (the fixture on A4): its own `@page` rules in globals.css, so a page
 * size an earlier receipt print set must not apply to it.
 */
export function printSheet(): void {
  document.getElementById(STYLE_ID)?.remove();
  window.print();
}
