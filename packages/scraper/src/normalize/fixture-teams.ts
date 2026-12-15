import { LEGAL_FORM_TOKENS, normalizeName, SPONSOR_PREFIX_TOKENS } from './name';
import {
  close,
  editDistanceAtMostOne,
  GENERIC,
  RESERVE,
  RESERVE_LAST,
  WOMEN,
  YOUTH,
} from './variant';

/**
 * One real match under two sources' names (owner, 14 Dec 2026: "why your slip's matches settled
 * late"): the boards (mr-p, mr-r) and API-Football write the same clubs their own way, so a board
 * match was not found among API-Football's fixtures and waited for the board's own late score.
 * Measured on 13 Dec 2026: of 200 mr-r matches, 89 found and 43 missed only over spelling:
 * "Real Betis B" / "Real Betis II", "Cercle Brugge (R)" / "Cercle Brugge II", "Piacenza Calcio" /
 * "Piacenza", "AD Ponte Barca" / "Ponte da Barca", "KS Cracovia" / "Cracovia Krakow", "Olympiacos" /
 * "Olympiakos", "HK Rangers FC U22" / "Hong Kong Rangers U22", "I.S.P.E" / "Ispe FC", a women's
 * side written "(Wom)", "(W)", "W" or not at all in a women's league. Pure: no I/O.
 *
 * A name is read as its side marks (women, an age group, a reserve side; a league's name adds its
 * own: "League 2 Women", "U21 Premier League 2") and its base (the club's own words: no side mark,
 * no club form such as FC, AD, SSD, Calcio at either end, no founding year). Two names are the same
 * team (`sameSide`) when the marks agree and the bases share every word of the shorter one, or two
 * thirds of all words, a word also counting when it is the initials of the other's words ("hk" for
 * "hong kong") or one letter apart (6+ letters). Two names are alike (`alikeSide`, a weaker test)
 * when they are the same team, or share a telling word, or one's base written together holds the
 * other's ("altoadigesudtirol" / "sudtirol").
 *
 * Two listings are the same match (`sameMatchTeams`): 'both' when both sides are the same team,
 * 'one' when one side is the same team and the other alike (a team does not play two matches at
 * once; the second test guards against two clubs of one name). Both fail closed: null.
 */

/** What a league's name says about all its teams. */
export interface LeagueMarks {
  women: boolean;
  /** An age group (15 to 23), or null. */
  age: number | null;
  youth: boolean;
}

/** A team name read for comparison. */
export interface NamedSide {
  women: boolean;
  age: number | null;
  /** An age group or a youth word ("Primavera", "Juvenil"). */
  youth: boolean;
  reserve: boolean;
  /** The club's own words (see the module notes); never empty for a non-empty name. */
  base: string[];
}

/** Club forms dropped at either end on top of N1b's (LEGAL_FORM_TOKENS). */
const CLUB_FORMS: ReadonlySet<string> = new Set([
  ...LEGAL_FORM_TOKENS,
  'ad',
  'cfc',
  'cs',
  'csd',
  'ec',
  'fa',
  'fbc',
  'gd',
  'gfk',
  'hnk',
  'kf',
  'kks',
  'ks',
  'ksv',
  'kvv',
  'nk',
  'rsc',
  'sad',
  'sd',
  'ss',
  'ssd',
  'su',
  'us',
  'usd',
  'asd',
  'calcio',
]);

/** Small words that tell nothing about a club. */
const CONNECTORS: ReadonlySet<string> = new Set([
  'al',
  'and',
  'da',
  'de',
  'del',
  'della',
  'di',
  'do',
  'e',
  'el',
  'i',
  'la',
  'las',
  'le',
  'les',
  'los',
  'of',
  'the',
  'y',
]);

const AGE = /^(1[5-9]|2[0-3])$/;
const AGE_TOKEN = /^(?:u|sub)(1[5-9]|2[0-3])$/;
const YEAR = /^(18[5-9]\d|19\d\d|20[0-3]\d)$/;
const LETTERS = /^\p{L}+$/u;
const isSingleLetter = (token: string): boolean => /^\p{L}$/u.test(token);

/** The last word of a reserve side: RESERVE_LAST's, and "r" ("Cercle Brugge (R)"). */
const isReserveEnd = (word: string): boolean => RESERVE_LAST.has(word) || word === 'r';

const NO_MARKS: LeagueMarks = { women: false, age: null, youth: false };

/** The side marks of a league's name ("Primera División Femenina", "Premier League U22"). */
export function leagueMarks(league: string | null | undefined): LeagueMarks {
  if (league === null || league === undefined) return NO_MARKS;
  const tokens = normalizeName(league).split(' ');
  let women = false;
  let age: number | null = null;
  let youth = false;
  tokens.forEach((t, i) => {
    if (WOMEN.has(t) || t === 'wsl' || t === 'nwsl') women = true;
    const m = AGE_TOKEN.exec(t);
    if (m !== null) age = Number(m[1]);
    if ((t === 'u' || t === 'sub' || t === 'under') && AGE.test(tokens[i + 1] ?? '')) {
      age = Number(tokens[i + 1]);
    }
    if (YOUTH.has(t)) youth = true;
  });
  return { women, age, youth: youth || age !== null };
}

/** Joins single letters at either end ("f c" -> "fc"); a name of single letters only is one word. */
function joinLetters(tokens: string[]): string[] {
  if (tokens.length > 1 && tokens.every(isSingleLetter)) return [tokens.join('')];
  const out = [...tokens];
  let run = 0;
  while (run < out.length && isSingleLetter(out[run]!)) run += 1;
  if (run >= 2) out.splice(0, run, out.slice(0, run).join(''));
  run = 0;
  while (run < out.length && isSingleLetter(out[out.length - 1 - run]!)) run += 1;
  if (run >= 2) out.splice(out.length - run, run, out.slice(out.length - run).join(''));
  return out;
}

/** Reads a team name (see the module notes); `league` adds the marks its league's name carries. */
export function nameSide(raw: string, league: LeagueMarks = NO_MARKS): NamedSide {
  const tokens = normalizeName(raw)
    .split(' ')
    .filter((t) => t !== '');
  let women = false;
  let age: number | null = null;
  let youth = false;
  let reserve = false;
  const words: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]!;
    const last = i === tokens.length - 1;
    // "w" only as the last word ("Athletic Club W"), never "W Connection".
    if ((t === 'w' ? last && tokens.length > 1 : WOMEN.has(t)) && tokens.length > 1) {
      women = true;
      continue;
    }
    const m = AGE_TOKEN.exec(t);
    if (m !== null) {
      age = Number(m[1]);
      continue;
    }
    if ((t === 'u' || t === 'sub' || t === 'under') && AGE.test(tokens[i + 1] ?? '')) {
      age = Number(tokens[i + 1]);
      i += 1;
      continue;
    }
    if (YOUTH.has(t) && tokens.length > 1) {
      youth = true;
      continue;
    }
    if (RESERVE.has(t) && tokens.length > 1) {
      reserve = true;
      continue;
    }
    words.push(t);
  }
  // A reserve side's mark ends a longer name: "Real Betis B", "Cercle Brugge (R)", "Chaves 2".
  while (words.length > 1 && isReserveEnd(words[words.length - 1]!)) {
    reserve = true;
    words.pop();
  }
  let base = joinLetters(words);
  const noYears = base.filter((t) => !YEAR.test(t) && !CONNECTORS.has(t));
  if (noYears.length > 0) base = noYears;
  for (;;) {
    const before = base.length;
    if (base.length > 2 && /^\p{N}+$/u.test(base[0]!) && CLUB_FORMS.has(base[1]!)) {
      base = base.slice(2);
    } else if (
      base.length > 1 &&
      (CLUB_FORMS.has(base[0]!) || SPONSOR_PREFIX_TOKENS.has(base[0]!))
    ) {
      base = base.slice(1);
    } else if (base.length > 1 && CLUB_FORMS.has(base[base.length - 1]!)) {
      base = base.slice(0, -1);
    }
    if (base.length === before) break;
  }
  const ageGroup = age ?? league.age;
  return {
    women: women || league.women,
    age: ageGroup,
    youth: youth || ageGroup !== null || league.youth,
    reserve,
    base: base.length > 0 ? base : words,
  };
}

/** The same side of a club: women's, youth (the same age when both say one) and reserve alike. */
function sameMarks(a: NamedSide, b: NamedSide): boolean {
  return (
    a.women === b.women &&
    a.youth === b.youth &&
    a.reserve === b.reserve &&
    (a.age === null || b.age === null || a.age === b.age)
  );
}

/**
 * Words of `x` found in `y` (each word of `y` used once): equal, the initials of a run of `y`'s
 * words ("hk" / "hong kong", the run then counts as one word of `y`), or one letter apart (6+).
 */
function alignWords(
  x: readonly string[],
  y: readonly string[],
): { shared: number; byInitials: number; nx: number; ny: number } {
  const xs = [...new Set(x)];
  const ys = [...new Set(y)];
  const usedX = xs.map(() => false);
  const usedY = ys.map(() => false);
  let shared = 0;
  let byInitials = 0;
  let nx = xs.length;
  let ny = ys.length;
  xs.forEach((t, i) => {
    const j = ys.findIndex((u, k) => !usedY[k] && u === t);
    if (j < 0) return;
    usedX[i] = true;
    usedY[j] = true;
    shared += 1;
  });
  /** A short word of one name standing for a run of the other's words. */
  const initials = (
    from: readonly string[],
    usedFrom: boolean[],
    to: readonly string[],
    usedTo: boolean[],
  ) => {
    let collapsed = 0;
    from.forEach((t, i) => {
      if (usedFrom[i] || t.length < 2 || t.length > 4 || !LETTERS.test(t)) return;
      for (let s = 0; s + t.length <= to.length; s += 1) {
        const run = to.slice(s, s + t.length);
        if (run.some((_, k) => usedTo[s + k]) || run.map((w) => w[0]).join('') !== t) continue;
        usedFrom[i] = true;
        run.forEach((_, k) => (usedTo[s + k] = true));
        shared += 1;
        byInitials += 1;
        collapsed += t.length - 1;
        return;
      }
    });
    return collapsed;
  };
  ny -= initials(xs, usedX, ys, usedY);
  nx -= initials(ys, usedY, xs, usedX);
  xs.forEach((t, i) => {
    if (usedX[i] || t.length < 6) return;
    const j = ys.findIndex((u, k) => !usedY[k] && u.length >= 6 && editDistanceAtMostOne(t, u));
    if (j < 0) return;
    usedX[i] = true;
    usedY[j] = true;
    shared += 1;
  });
  return { shared, byInitials, nx, ny };
}

/** The same club's name: every word of the shorter base, or two thirds of all words, shared. */
/**
 * A base that names no club by itself: no word, or only words every second club has ("United",
 * "Real") and small words ("Las", "The"). Such a name is the same as no name, itself included.
 */
export function namesNoClub(base: readonly string[]): boolean {
  return base.every((t) => GENERIC.has(t) || CONNECTORS.has(t));
}

function sameBase(x: readonly string[], y: readonly string[]): boolean {
  if (x.length === 0 || y.length === 0) return false;
  const { shared, byInitials, nx, ny } = alignWords(x, y);
  if (shared === 0) return false;
  // Initials alone ("lme" / "lavarian mortean esperia") only when they are the whole of both names:
  // "st etienne" is not "sporting toulon" because "st" could be its initials.
  if (byInitials === shared) return nx === 1 && ny === 1;
  if (shared === Math.min(nx, ny)) {
    // A base of words every second club has ("United", "Real") names no club by itself.
    return !namesNoClub(x.length <= y.length ? x : y);
  }
  return shared * 3 >= (nx + ny - shared) * 2;
}

/** The same team: the same side marks and the same base (see the module notes). */
export function sameSide(a: NamedSide, b: NamedSide): boolean {
  return sameMarks(a, b) && sameBase(a.base, b.base);
}

const telling = (t: string): boolean =>
  !GENERIC.has(t) && !CONNECTORS.has(t) && !/^\p{N}+$/u.test(t);

/**
 * Alike: women's or not alike, and the same base, or one base written together holding the other's
 * (5+ letters), or, unless they are siblings, a telling word (4+ letters) in both or two telling words
 * of 5+ letters close (a shared start of 5 letters, or one letter apart).
 */
export function alikeSide(a: NamedSide, b: NamedSide): boolean {
  if (a.women !== b.women) return false;
  if (sameBase(a.base, b.base)) return true;
  const cx = a.base.join('');
  const cy = b.base.join('');
  const [shorter, longer] = cx.length <= cy.length ? [cx, cy] : [cy, cx];
  if (shorter.length >= 5 && longer.includes(shorter)) return true;
  if (siblings(a.base, b.base)) return false;
  const x = a.base.filter(telling);
  const y = b.base.filter(telling);
  if (x.some((t) => t.length >= 4 && y.includes(t))) return true;
  return x.some((t) => t.length >= 5 && y.some((u) => u.length >= 5 && close(t, u)));
}

/** A word of one name standing for a word of the other: equal, close, its start ("atl"), its initial. */
const standsFor = (t: string, u: string): boolean =>
  t === u ||
  close(t, u) ||
  (t.length >= 3 && u.startsWith(t)) ||
  (u.length >= 3 && t.startsWith(u)) ||
  (t.length === 1 && u.startsWith(t)) ||
  (u.length === 1 && t.startsWith(u));

/**
 * Two clubs of one city or family: each name keeps a word of its own, one of them a word every
 * second club has ("Manchester City" / "Manchester United", "Real Madrid" / "Atletico Madrid").
 */
function siblings(x: readonly string[], y: readonly string[]): boolean {
  const restX = x.filter((t) => !y.some((u) => standsFor(t, u)));
  const restY = y.filter((u) => !x.some((t) => standsFor(t, u)));
  return restX.length > 0 && restY.length > 0 && [...restX, ...restY].some((t) => GENERIC.has(t));
}

/** A name's consonant skeleton: vowels and "h" dropped, repeats merged, without "al"/"el". */
function skeleton(side: NamedSide): string {
  return side.base
    .filter((t) => t !== 'al' && t !== 'el')
    .join('')
    .replace(/[aeiouyh]/g, '')
    .replace(/(.)\1+/g, '$1');
}

/**
 * The same team by sound, for a result looked up at an identical kickoff only: the consonants
 * agree ("Al Wej" / "Al-Wajj", "Al Ghota" / "Al Gottah", "Al Qala" / "Al Qalah"). Marks must agree.
 */
export function sameSideBySound(a: NamedSide, b: NamedSide): boolean {
  if (!sameMarks(a, b)) return false;
  const x = skeleton(a);
  const y = skeleton(b);
  return x.length >= 2 && x === y;
}

/** A listing's teams and league, as each source writes them. */
export interface TeamsListing {
  home: string;
  away: string;
  league?: string | null;
}

/** See the module notes: 'both', 'one' or null; home always against home. */
export function sameMatchTeams(a: TeamsListing, b: TeamsListing): 'both' | 'one' | null {
  const la = leagueMarks(a.league);
  const lb = leagueMarks(b.league);
  const ah = nameSide(a.home, la);
  const aa = nameSide(a.away, la);
  const bh = nameSide(b.home, lb);
  const ba = nameSide(b.away, lb);
  const home = sameSide(ah, bh);
  const away = sameSide(aa, ba);
  if (home && away) return 'both';
  if ((home && alikeSide(aa, ba)) || (away && alikeSide(ah, bh))) return 'one';
  return null;
}
