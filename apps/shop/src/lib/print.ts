/**
 * Printing a receipt on one sheet (owner, 2 Dec 2026: after the barcode and the payout code the
 * printer fed an empty sheet with the browser's "Nahubet" title at the top and the address at the
 * bottom, then cut). The print rules in globals.css give the page no margins, so the browser has no
 * room for its header and footer, and print only the receipt. This sets the page exactly as long
 * as what prints, so there is one page and no empty paper after it: the receipt is measured with
 * the print rules applied (`:root.printing` repeats them on screen for that one moment, without a
 * repaint), then `@page` gets that height and the browser prints.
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

/**
 * Prints the page's receipt on exactly one sheet as long as the receipt. Measuring is best effort:
 * if it fails the page still prints (margins 0, the driver's paper length).
 */
export function printReceipt(): void {
  try {
    const root = document.documentElement;
    root.classList.add('printing');
    let heightPx: number;
    try {
      heightPx = document.body.getBoundingClientRect().height;
    } finally {
      root.classList.remove('printing');
    }
    document.getElementById(STYLE_ID)?.remove();
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = receiptPageCss(receiptPaper(root, document), heightPx);
    document.head.appendChild(style);
  } catch {
    // Print anyway.
  }
  window.print();
}
