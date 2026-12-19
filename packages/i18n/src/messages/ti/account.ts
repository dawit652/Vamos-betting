import type { DeepPartial } from '../../fallback';
import type { Messages } from '../en';

// Tigrinya. UNREVIEWED: untranslated keys fall back to English (see ./index.ts).
export const account: DeepPartial<Messages['account']> = {
  payments: {},
  wallet: {
    tx: {
      cashback: 'ተመላሺ ገንዘብ (cashback)',
    },
  },
  myBets: {
    cashback: 'ተመላሺ ገንዘብ (cashback) {amount}',
  },
};
