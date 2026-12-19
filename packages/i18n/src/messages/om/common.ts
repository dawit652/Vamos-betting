import type { DeepPartial } from '../../fallback';
import type { Messages } from '../en';

// Afaan Oromoo. UNREVIEWED: untranslated keys fall back to English (see ./index.ts).
export const common: DeepPartial<Messages['common']> = {
  app: {
    name: 'Nahubet',
    tagline: 'Qabsiisa ispoortii salphaa',
  },
  nav: {
    games: 'Taphoota',
    bingo: 'Biingoo',
    comingSoon: 'Dhiyootti ni dhufa',
    comingSoonBody: '{name} dhiyootti Nahubet irratti ni dhufa.',
  },
  demo: {
    banner: 'Haala yaalii – maallaqa dhugaa hin fayyadamu.',
  },
  rg: {
    ageNotice: 'Umuriin 21 fi isaa ol qofa. Itti gaafatamummaan qabsiisaa.',
  },
  ticketCheck: {
    cashback: 'Maallaqa deebii (cashback) {amount}.',
  },
  telegram: {
    join: 'Telegiraama irratti nutti makamaa',
  },
};
