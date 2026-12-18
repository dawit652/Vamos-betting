import type { DeepPartial } from '../../fallback';
import type { Messages } from '../en';

// Tigrinya. UNREVIEWED: untranslated keys fall back to English (see ./index.ts).
export const common: DeepPartial<Messages['common']> = {
  app: {
    name: 'ናሁቤት',
    tagline: 'ቀሊል ናይ ስፖርት ውርርድ',
  },
  nav: {
    games: 'ጸወታታት',
    bingo: 'ቢንጎ',
    comingSoon: 'ብቐረባ ይመጽእ',
    comingSoonBody: '{name} ብቐረባ ናብ ናሁቤት ይመጽእ።',
  },
  demo: {
    banner: 'ናይ ፈተና ኩነታት – ናይ ሓቂ ገንዘብ ኣይጥቀመን።',
  },
  rg: {
    ageNotice: 'ንዕድመኦም 21 ን ልዕሊኡን ጥራይ። ብሓላፍነት ተወራረዱ።',
  },
  ticketCheck: {
    cashback: 'ተመላሺ ገንዘብ (cashback) {amount}።',
  },
  telegram: {
    join: 'ኣብ ቴሌግራም ተጸምበሩና',
  },
};
