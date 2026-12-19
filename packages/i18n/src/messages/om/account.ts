import type { DeepPartial } from '../../fallback';
import type { Messages } from '../en';

// Afaan Oromoo. UNREVIEWED: untranslated keys fall back to English (see ./index.ts).
export const account: DeepPartial<Messages['account']> = {
  payments: {},
  wallet: {
    tx: {
      cashback: 'Maallaqa deebii (cashback)',
    },
  },
  myBets: {
    cashback: 'Maallaqa deebii (cashback) {amount}',
  },
};
