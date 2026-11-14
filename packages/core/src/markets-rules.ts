/**
 * Score-rule markets: the football markets beyond the original nine that settle from the half-time
 * and full-time (90-minute) scores alone (owner's decision of 14 Nov 2026, docs/plans/hulusport-feed.md:
 * every such market the Hulusport board offers). One declaration per market type: its name, its
 * selections, the kind of line it takes, and the rule that says which selections win for a score.
 * markets.ts merges them into MARKET_TYPES, selectionsFor, selectionLabel and resolveSelection.
 *
 * Periods: 'ft' the match (90 minutes), 'h1' the first half (the half-time score), 'h2' the second
 * half (full-time score minus half-time score). Every market of a half needs the half-time score.
 *
 * `cover` says how many selections win for every possible outcome: 1 for a partition, 2 for double
 * chance markets (each result is in two selections), null for a market that does not list every
 * outcome (correct scores without "any other score"), where some outcomes make every selection lose.
 *
 * NOTE: the Amharic (`am`) names and labels are working translations pending review by a native
 * speaker, as in markets.ts.
 */

export type MarketGroup = 'main' | 'goals' | 'halves' | 'teams' | 'combos' | 'scores';
type Period = 'ft' | 'h1' | 'h2';
type Side = 'home' | 'away';
type Outcome = '1' | 'X' | '2';
type Result = 'won' | 'lost' | 'void';

export interface Goals {
  home: number;
  away: number;
}

/** The scores a rule settles on; `ht` is null when the market does not need it. */
export interface RuleScore {
  ft: Goals;
  ht: Goals | null;
}

export interface RuleMarketSpec {
  name: { en: string; am: string };
  /** 'total': a half-point line ("2.5"); 'handicap3': a non-zero whole three-way handicap ("-1"). */
  line: 'none' | 'total' | 'handicap3';
  selections: readonly string[];
  needsHalfTime: boolean;
  /** The period the market is about, for display ('half_time' for the first half). */
  period: 'full_time' | 'half_time';
  cover: 1 | 2 | null;
  /** Highest overround (Σ 1/odds ÷ cover; for cover null the plain sum) of an acceptable book. */
  maxOverround: number;
  group: MarketGroup;
  sortOrder: number;
  /** Who wins; `line` is the parsed line (null without one). Never throws for a valid selection. */
  resolve: (selection: string, line: number | null, score: RuleScore) => Result;
}

// ---------------------------------------------------------------------------
// Scores

function goalsOf(score: RuleScore, period: Period): Goals {
  if (period === 'ft') return score.ft;
  const ht = score.ht;
  if (ht === null) throw new RangeError('the half-time score is required');
  if (period === 'h1') return ht;
  return { home: score.ft.home - ht.home, away: score.ft.away - ht.away };
}

const outcomeOf = (g: Goals): Outcome => (g.home > g.away ? '1' : g.home === g.away ? 'X' : '2');
const totalOf = (g: Goals): number => g.home + g.away;
const won = (yes: boolean): Result => (yes ? 'won' : 'lost');
const teamGoals = (g: Goals, side: Side): number => (side === 'home' ? g.home : g.away);
const otherGoals = (g: Goals, side: Side): number => (side === 'home' ? g.away : g.home);

// ---------------------------------------------------------------------------
// Selection parts: one combo selection is parts joined by '&' ("1&over", "1X&yes", "1/X&3").

const RESULT_CODES = ['1', 'X', '2'] as const;
const DC_CODES = ['1X', '12', 'X2'] as const;
const DC_COVERS: Readonly<Record<string, readonly Outcome[]>> = {
  '1X': ['1', 'X'],
  '12': ['1', '2'],
  X2: ['X', '2'],
};
const HTFT_CODES = RESULT_CODES.flatMap((a) => RESULT_CODES.map((b) => `${a}/${b}`));
const OU_CODES = ['over', 'under'] as const;
const YN = ['yes', 'no'] as const;

const combos = (...lists: ReadonlyArray<readonly string[]>): string[] =>
  lists.reduce<string[]>(
    (acc, list) => acc.flatMap((prefix) => list.map((x) => (prefix === '' ? x : `${prefix}&${x}`))),
    [''],
  );

const isOver = (total: number, line: number | null): boolean => total > (line as number);
const ouPart = (part: string, total: number, line: number | null): boolean =>
  part === (isOver(total, line) ? 'over' : 'under');
const resultPart = (part: string, g: Goals): boolean => part === outcomeOf(g);
const dcPart = (part: string, g: Goals): boolean =>
  DC_COVERS[part]?.includes(outcomeOf(g)) === true;
const bttsPart = (part: string, g: Goals): boolean =>
  (part === 'yes') === (g.home > 0 && g.away > 0);
const htftPart = (part: string, score: RuleScore): boolean =>
  part === `${outcomeOf(goalsOf(score, 'h1'))}/${outcomeOf(goalsOf(score, 'ft'))}`;

/** Exact goals with an open top bucket: '0', '1', ..., `${cap}+`. */
const exactCodes = (cap: number): string[] => [
  ...Array.from({ length: cap }, (_, n) => String(n)),
  `${cap}+`,
];
const exactPart = (part: string, n: number, cap: number): boolean =>
  part === (n >= cap ? `${cap}+` : String(n));

// ---------------------------------------------------------------------------
// Names

const PERIOD_PREFIX: Readonly<Record<Period, { en: string; am: string; code: string }>> = {
  ft: { en: '', am: '', code: '' },
  h1: { en: '1st Half - ', am: 'የመጀመሪያ አጋማሽ - ', code: 'ht_' },
  h2: { en: '2nd Half - ', am: 'ሁለተኛ አጋማሽ - ', code: '2h_' },
};
const TEAM = { home: { en: 'Home', am: 'የሜዳው ቡድን' }, away: { en: 'Away', am: 'የእንግዳው ቡድን' } };

const named = (period: Period, en: string, am: string) => ({
  en: `${PERIOD_PREFIX[period].en}${en}`,
  am: `${PERIOD_PREFIX[period].am}${am}`,
});

const base = (period: Period) => ({
  needsHalfTime: period !== 'ft',
  period: period === 'h1' ? ('half_time' as const) : ('full_time' as const),
});

// ---------------------------------------------------------------------------
// The market types

const specs: Record<string, RuleMarketSpec> = {};
const add = (code: string, spec: RuleMarketSpec): void => {
  if (Object.hasOwn(specs, code)) throw new Error(`duplicate rule market ${code}`);
  specs[code] = Object.freeze({ ...spec, selections: Object.freeze([...spec.selections]) });
};

// The order inside each group follows the board's own order of popularity.
let order = 100;
const next = (): number => (order += 1);

// Halves: the match markets of the original nine, for the first and second half.
for (const period of ['h1', 'h2'] as const) {
  const p = PERIOD_PREFIX[period].code;
  if (period === 'h2') {
    add(`${p}1x2`, {
      ...base(period),
      name: named(period, 'Result', 'ውጤት'),
      line: 'none',
      selections: RESULT_CODES,
      cover: 1,
      maxOverround: 1.3,
      group: 'halves',
      sortOrder: next(),
      resolve: (s, _l, sc) => won(resultPart(s, goalsOf(sc, period))),
    });
  }
  add(`${p}dc`, {
    ...base(period),
    name: named(period, 'Double Chance', 'ድርብ ዕድል'),
    line: 'none',
    selections: DC_CODES,
    cover: 2,
    maxOverround: 1.3,
    group: 'halves',
    sortOrder: next(),
    resolve: (s, _l, sc) => won(dcPart(s, goalsOf(sc, period))),
  });
  add(`${p}dnb`, {
    ...base(period),
    name: named(period, 'Draw No Bet', 'አቻ ከሆነ ገንዘብ ይመለሳል'),
    line: 'none',
    selections: ['1', '2'],
    cover: 1,
    maxOverround: 1.3,
    group: 'halves',
    sortOrder: next(),
    resolve: (s, _l, sc) => {
      const outcome = outcomeOf(goalsOf(sc, period));
      return outcome === 'X' ? 'void' : won(s === outcome);
    },
  });
  add(`${p}ou`, {
    ...base(period),
    name: named(period, 'Total Goals Over/Under', 'ጠቅላላ ጎል ከ በላይ/በታች'),
    line: 'total',
    selections: OU_CODES,
    cover: 1,
    maxOverround: 1.3,
    group: 'halves',
    sortOrder: next(),
    resolve: (s, l, sc) => won(ouPart(s, totalOf(goalsOf(sc, period)), l)),
  });
  add(`${p}eh`, {
    ...base(period),
    name: named(period, '3-Way Handicap', 'ባለሦስት ውጤት ሃንዲካፕ'),
    line: 'handicap3',
    selections: RESULT_CODES,
    cover: 1,
    maxOverround: 1.3,
    group: 'halves',
    sortOrder: next(),
    resolve: (s, l, sc) => {
      const g = goalsOf(sc, period);
      return won(s === outcomeOf({ home: g.home + (l as number), away: g.away }));
    },
  });
  add(`${p}btts`, {
    ...base(period),
    name: named(period, 'Both Teams To Score', 'ሁለቱም ቡድኖች ያገባሉ'),
    line: 'none',
    selections: YN,
    cover: 1,
    maxOverround: 1.3,
    group: 'halves',
    sortOrder: next(),
    resolve: (s, _l, sc) => won(bttsPart(s, goalsOf(sc, period))),
  });
}

// Odd/even of the total, for the match and each half.
for (const period of ['ft', 'h1', 'h2'] as const) {
  add(`${PERIOD_PREFIX[period].code}oe`, {
    ...base(period),
    name: named(period, 'Odd/Even Goals', 'ጎዶሎ/ጥንድ ጎል'),
    line: 'none',
    selections: ['odd', 'even'],
    cover: 1,
    maxOverround: 1.3,
    group: period === 'ft' ? 'goals' : 'halves',
    sortOrder: next(),
    resolve: (s, _l, sc) => won(s === (totalOf(goalsOf(sc, period)) % 2 === 1 ? 'odd' : 'even')),
  });
}

// Exact goals: the match up to 9+, the first half to 3+ or 2+, the second half to 2+.
for (const [code, period, cap] of [
  ['goals_exact', 'ft', 9],
  ['ht_goals_exact3', 'h1', 3],
  ['ht_goals_exact2', 'h1', 2],
  ['2h_goals_exact2', 'h2', 2],
] as const) {
  add(code, {
    ...base(period),
    name: named(period, `Exact Goals (${cap}+)`, `ትክክለኛ የጎል ብዛት (${cap}+)`),
    line: 'none',
    selections: exactCodes(cap),
    cover: 1,
    maxOverround: 1.3,
    group: period === 'ft' ? 'goals' : 'halves',
    sortOrder: next(),
    resolve: (s, _l, sc) => won(exactPart(s, totalOf(goalsOf(sc, period)), cap)),
  });
}

add('goal_range', {
  ...base('ft'),
  name: { en: 'Goal Range', am: 'የጎል ክልል' },
  line: 'none',
  selections: ['0-1', '2-3', '4-6', '7+'],
  cover: 1,
  maxOverround: 1.3,
  group: 'goals',
  sortOrder: next(),
  resolve: (s, _l, sc) => {
    const n = totalOf(sc.ft);
    return won(s === (n <= 1 ? '0-1' : n <= 3 ? '2-3' : n <= 6 ? '4-6' : '7+'));
  },
});

add('team_to_score', {
  ...base('ft'),
  name: { en: 'Which Team To Score', am: 'የትኛው ቡድን ያገባል' },
  line: 'none',
  selections: ['home_only', 'away_only', 'both', 'none'],
  cover: 1,
  maxOverround: 1.3,
  group: 'goals',
  sortOrder: next(),
  resolve: (s, _l, sc) => {
    const { home, away } = sc.ft;
    const outcome =
      home > 0 && away > 0 ? 'both' : home > 0 ? 'home_only' : away > 0 ? 'away_only' : 'none';
    return won(s === outcome);
  },
});

// Correct scores: the match (every score with at most 6 goals, no "other"), the first half (each
// side 0 to 2, no "other"), the second half (each side 0 to 2, plus "other").
const scoresUpTo = (keep: (h: number, a: number) => boolean, max: number): string[] => {
  const out: string[] = [];
  for (let h = 0; h <= max; h++)
    for (let a = 0; a <= max; a++) if (keep(h, a)) out.push(`${h}-${a}`);
  return out;
};
add('cs_max6', {
  ...base('ft'),
  name: { en: 'Correct Score (up to 6 goals)', am: 'ትክክለኛ ውጤት (እስከ 6 ጎል)' },
  line: 'none',
  selections: scoresUpTo((h, a) => h + a <= 6, 6),
  cover: null,
  maxOverround: 1.7,
  group: 'scores',
  sortOrder: next(),
  resolve: (s, _l, sc) => won(s === `${sc.ft.home}-${sc.ft.away}`),
});
add('ht_cs', {
  ...base('h1'),
  name: named('h1', 'Correct Score', 'ትክክለኛ ውጤት'),
  line: 'none',
  selections: scoresUpTo(() => true, 2),
  cover: null,
  maxOverround: 1.35,
  group: 'scores',
  sortOrder: next(),
  resolve: (s, _l, sc) => {
    const g = goalsOf(sc, 'h1');
    return won(s === `${g.home}-${g.away}`);
  },
});
add('2h_cs', {
  ...base('h2'),
  name: named('h2', 'Correct Score', 'ትክክለኛ ውጤት'),
  line: 'none',
  selections: [...scoresUpTo(() => true, 2), 'other'],
  cover: 1,
  maxOverround: 1.35,
  group: 'scores',
  sortOrder: next(),
  resolve: (s, _l, sc) => {
    const g = goalsOf(sc, 'h2');
    return won(s === (g.home <= 2 && g.away <= 2 ? `${g.home}-${g.away}` : 'other'));
  },
});

// Halves of the match as a whole.
const halfLabel = (score: RuleScore, pick: (g: Goals) => number): string => {
  const first = pick(goalsOf(score, 'h1'));
  const second = pick(goalsOf(score, 'h2'));
  return first > second ? 'h1' : second > first ? 'h2' : 'eq';
};
add('highest_half', {
  ...base('h2'),
  name: { en: 'Highest Scoring Half', am: 'ብዙ ጎል የተቆጠረበት አጋማሽ' },
  line: 'none',
  selections: ['h1', 'h2', 'eq'],
  cover: 1,
  maxOverround: 1.3,
  group: 'halves',
  sortOrder: next(),
  resolve: (s, _l, sc) => won(s === halfLabel(sc, totalOf)),
});
add('htft', {
  ...base('h2'),
  name: { en: 'Half-time/Full-time', am: 'የእረፍት/የሙሉ ሰዓት ውጤት' },
  line: 'none',
  selections: HTFT_CODES,
  cover: 1,
  maxOverround: 1.35,
  group: 'halves',
  sortOrder: next(),
  resolve: (s, _l, sc) => won(htftPart(s, sc)),
});
add('both_halves_over', {
  ...base('h2'),
  name: { en: 'Both Halves Over', am: 'ሁለቱም አጋማሾች ከ በላይ' },
  line: 'total',
  selections: YN,
  cover: 1,
  maxOverround: 1.3,
  group: 'halves',
  sortOrder: next(),
  resolve: (s, l, sc) =>
    won(
      (s === 'yes') ===
        (isOver(totalOf(goalsOf(sc, 'h1')), l) && isOver(totalOf(goalsOf(sc, 'h2')), l)),
    ),
});
add('both_halves_under', {
  ...base('h2'),
  name: { en: 'Both Halves Under', am: 'ሁለቱም አጋማሾች ከ በታች' },
  line: 'total',
  selections: YN,
  cover: 1,
  maxOverround: 1.3,
  group: 'halves',
  sortOrder: next(),
  resolve: (s, l, sc) =>
    won(
      (s === 'yes') ===
        (!isOver(totalOf(goalsOf(sc, 'h1')), l) && !isOver(totalOf(goalsOf(sc, 'h2')), l)),
    ),
});
add('btts_halves', {
  ...base('h2'),
  name: { en: 'Both Teams To Score 1st/2nd Half', am: 'ሁለቱም ቡድኖች ያገባሉ በመጀመሪያ/በሁለተኛ አጋማሽ' },
  line: 'none',
  selections: ['yes/yes', 'yes/no', 'no/yes', 'no/no'],
  cover: 1,
  maxOverround: 1.3,
  group: 'halves',
  sortOrder: next(),
  resolve: (s, _l, sc) => {
    const yn = (g: Goals) => (g.home > 0 && g.away > 0 ? 'yes' : 'no');
    return won(s === `${yn(goalsOf(sc, 'h1'))}/${yn(goalsOf(sc, 'h2'))}`);
  },
});

// "<Team> no bet": a win of that team gives the stake back.
for (const side of ['home', 'away'] as const) {
  const voidOn: Outcome = side === 'home' ? '1' : '2';
  add(`${side}_no_bet`, {
    ...base('ft'),
    name: { en: `${TEAM[side].en} No Bet`, am: `${TEAM[side].am} ካሸነፈ ገንዘብ ይመለሳል` },
    line: 'none',
    selections: side === 'home' ? ['X', '2'] : ['1', 'X'],
    cover: 1,
    maxOverround: 1.3,
    group: 'main',
    sortOrder: next(),
    resolve: (s, _l, sc) => {
      const outcome = outcomeOf(sc.ft);
      return outcome === voidOn ? 'void' : won(s === outcome);
    },
  });
}

// Team markets.
for (const side of ['home', 'away'] as const) {
  const t = TEAM[side];
  for (const period of ['ft', 'h1', 'h2'] as const) {
    const p = PERIOD_PREFIX[period].code;
    add(`${p}${side}_ou`, {
      ...base(period),
      name: named(period, `${t.en} Goals Over/Under`, `${t.am} ጎል ከ በላይ/በታች`),
      line: 'total',
      selections: OU_CODES,
      cover: 1,
      maxOverround: 1.3,
      group: 'teams',
      sortOrder: next(),
      resolve: (s, l, sc) => won(ouPart(s, teamGoals(goalsOf(sc, period), side), l)),
    });
    add(`${p}${side}_clean_sheet`, {
      ...base(period),
      name: named(period, `${t.en} Clean Sheet`, `${t.am} ጎል አይገባበትም`),
      line: 'none',
      selections: YN,
      cover: 1,
      maxOverround: 1.3,
      group: 'teams',
      sortOrder: next(),
      resolve: (s, _l, sc) => won((s === 'yes') === (otherGoals(goalsOf(sc, period), side) === 0)),
    });
  }
  add(`${side}_goals_exact`, {
    ...base('ft'),
    name: { en: `${t.en} Exact Goals`, am: `${t.am} ትክክለኛ የጎል ብዛት` },
    line: 'none',
    selections: exactCodes(3),
    cover: 1,
    maxOverround: 1.3,
    group: 'teams',
    sortOrder: next(),
    resolve: (s, _l, sc) => won(exactPart(s, teamGoals(sc.ft, side), 3)),
  });
  add(`${side}_oe`, {
    ...base('ft'),
    name: { en: `${t.en} Odd/Even Goals`, am: `${t.am} ጎዶሎ/ጥንድ ጎል` },
    line: 'none',
    selections: ['odd', 'even'],
    cover: 1,
    maxOverround: 1.3,
    group: 'teams',
    sortOrder: next(),
    resolve: (s, _l, sc) => won(s === (teamGoals(sc.ft, side) % 2 === 1 ? 'odd' : 'even')),
  });
  const halves = (sc: RuleScore) => [goalsOf(sc, 'h1'), goalsOf(sc, 'h2')] as const;
  const winsHalf = (g: Goals) => teamGoals(g, side) > otherGoals(g, side);
  add(`${side}_win_either_half`, {
    ...base('h2'),
    name: { en: `${t.en} To Win Either Half`, am: `${t.am} ከአጋማሾቹ አንዱን ያሸንፋል` },
    line: 'none',
    selections: YN,
    cover: 1,
    maxOverround: 1.3,
    group: 'teams',
    sortOrder: next(),
    resolve: (s, _l, sc) => won((s === 'yes') === halves(sc).some(winsHalf)),
  });
  add(`${side}_win_both_halves`, {
    ...base('h2'),
    name: { en: `${t.en} To Win Both Halves`, am: `${t.am} ሁለቱንም አጋማሾች ያሸንፋል` },
    line: 'none',
    selections: YN,
    cover: 1,
    maxOverround: 1.3,
    group: 'teams',
    sortOrder: next(),
    resolve: (s, _l, sc) => won((s === 'yes') === halves(sc).every(winsHalf)),
  });
  add(`${side}_score_both_halves`, {
    ...base('h2'),
    name: { en: `${t.en} To Score In Both Halves`, am: `${t.am} በሁለቱም አጋማሾች ያገባል` },
    line: 'none',
    selections: YN,
    cover: 1,
    maxOverround: 1.3,
    group: 'teams',
    sortOrder: next(),
    resolve: (s, _l, sc) => won((s === 'yes') === halves(sc).every((g) => teamGoals(g, side) > 0)),
  });
  add(`${side}_highest_half`, {
    ...base('h2'),
    name: { en: `${t.en} Highest Scoring Half`, am: `${t.am} ብዙ ያገባበት አጋማሽ` },
    line: 'none',
    selections: ['h1', 'h2', 'eq'],
    cover: 1,
    maxOverround: 1.3,
    group: 'teams',
    sortOrder: next(),
    resolve: (s, _l, sc) => won(s === halfLabel(sc, (g) => teamGoals(g, side))),
  });
}

// Combinations.
for (const period of ['ft', 'h1', 'h2'] as const) {
  const p = PERIOD_PREFIX[period].code;
  add(`${p}1x2_ou`, {
    ...base(period),
    name: named(period, 'Result & Total Goals', 'ውጤት እና ጠቅላላ ጎል'),
    line: 'total',
    selections: combos(RESULT_CODES, OU_CODES),
    cover: 1,
    maxOverround: 1.3,
    group: 'combos',
    sortOrder: next(),
    resolve: (s, l, sc) => {
      const [r, ou] = s.split('&') as [string, string];
      const g = goalsOf(sc, period);
      return won(resultPart(r, g) && ouPart(ou, totalOf(g), l));
    },
  });
  add(`${p}1x2_btts`, {
    ...base(period),
    name: named(period, 'Result & Both Teams To Score', 'ውጤት እና ሁለቱም ቡድኖች ያገባሉ'),
    line: 'none',
    selections: combos(RESULT_CODES, YN),
    cover: 1,
    maxOverround: 1.3,
    group: 'combos',
    sortOrder: next(),
    resolve: (s, _l, sc) => {
      const [r, yn] = s.split('&') as [string, string];
      const g = goalsOf(sc, period);
      return won(resultPart(r, g) && bttsPart(yn, g));
    },
  });
  add(`${p}dc_btts`, {
    ...base(period),
    name: named(period, 'Double Chance & Both Teams To Score', 'ድርብ ዕድል እና ሁለቱም ቡድኖች ያገባሉ'),
    line: 'none',
    selections: combos(DC_CODES, YN),
    cover: 2,
    maxOverround: 1.35,
    group: 'combos',
    sortOrder: next(),
    resolve: (s, _l, sc) => {
      const [dc, yn] = s.split('&') as [string, string];
      const g = goalsOf(sc, period);
      return won(dcPart(dc, g) && bttsPart(yn, g));
    },
  });
}
add('dc_ou', {
  ...base('ft'),
  name: { en: 'Double Chance & Total Goals', am: 'ድርብ ዕድል እና ጠቅላላ ጎል' },
  line: 'total',
  selections: combos(DC_CODES, OU_CODES),
  cover: 2,
  maxOverround: 1.35,
  group: 'combos',
  sortOrder: next(),
  resolve: (s, l, sc) => {
    const [dc, ou] = s.split('&') as [string, string];
    return won(dcPart(dc, sc.ft) && ouPart(ou, totalOf(sc.ft), l));
  },
});
add('ou_btts', {
  ...base('ft'),
  name: { en: 'Total Goals & Both Teams To Score', am: 'ጠቅላላ ጎል እና ሁለቱም ቡድኖች ያገባሉ' },
  line: 'total',
  selections: combos(OU_CODES, YN),
  cover: 1,
  maxOverround: 1.3,
  group: 'combos',
  sortOrder: next(),
  resolve: (s, l, sc) => {
    const [ou, yn] = s.split('&') as [string, string];
    return won(ouPart(ou, totalOf(sc.ft), l) && bttsPart(yn, sc.ft));
  },
});
for (const period of ['h1', 'h2'] as const) {
  add(`dc_${PERIOD_PREFIX[period].code}btts`, {
    ...base('h2'),
    name: {
      en: `Double Chance & ${period === 'h1' ? '1st' : '2nd'} Half Both Teams To Score`,
      am: `ድርብ ዕድል እና ${period === 'h1' ? 'በመጀመሪያ' : 'በሁለተኛ'} አጋማሽ ሁለቱም ቡድኖች ያገባሉ`,
    },
    line: 'none',
    selections: combos(DC_CODES, YN),
    cover: 2,
    maxOverround: 1.35,
    group: 'combos',
    sortOrder: next(),
    resolve: (s, _l, sc) => {
      const [dc, yn] = s.split('&') as [string, string];
      return won(dcPart(dc, sc.ft) && bttsPart(yn, goalsOf(sc, period)));
    },
  });
}
add('htft_ou', {
  ...base('h2'),
  name: { en: 'Half-time/Full-time & Total Goals', am: 'የእረፍት/የሙሉ ሰዓት ውጤት እና ጠቅላላ ጎል' },
  line: 'total',
  selections: combos(HTFT_CODES, OU_CODES),
  cover: 1,
  maxOverround: 1.5,
  group: 'combos',
  sortOrder: next(),
  resolve: (s, l, sc) => {
    const [htft, ou] = s.split('&') as [string, string];
    return won(htftPart(htft, sc) && ouPart(ou, totalOf(sc.ft), l));
  },
});
add('htft_ht_ou', {
  ...base('h2'),
  name: {
    en: 'Half-time/Full-time & 1st Half Total Goals',
    am: 'የእረፍት/የሙሉ ሰዓት ውጤት እና የመጀመሪያ አጋማሽ ጠቅላላ ጎል',
  },
  line: 'total',
  selections: combos(HTFT_CODES, OU_CODES),
  cover: 1,
  maxOverround: 1.5,
  group: 'combos',
  sortOrder: next(),
  resolve: (s, l, sc) => {
    const [htft, ou] = s.split('&') as [string, string];
    return won(htftPart(htft, sc) && ouPart(ou, totalOf(goalsOf(sc, 'h1')), l));
  },
});

// Every (half-time, full-time) score pair a match can produce, for the generated selection lists.
function* scorePairs(maxGoals: number): Generator<RuleScore & { ht: Goals }> {
  for (let fh = 0; fh <= maxGoals; fh++)
    for (let fa = 0; fa <= maxGoals; fa++)
      for (let hh = 0; hh <= fh; hh++)
        for (let ha = 0; ha <= fa; ha++)
          yield { ft: { home: fh, away: fa }, ht: { home: hh, away: ha } };
}
const htftGoalsCode = (sc: RuleScore): string => {
  const n = totalOf(sc.ft);
  return `${outcomeOf(goalsOf(sc, 'h1'))}/${outcomeOf(sc.ft)}&${n >= 5 ? '5+' : n}`;
};
const htftCsCode = (sc: RuleScore): string => {
  const ht = goalsOf(sc, 'h1');
  if (totalOf(ht) >= 4) return '4+ 4+';
  const ft = totalOf(sc.ft) >= 4 ? '4+' : `${sc.ft.home}-${sc.ft.away}`;
  return `${ht.home}-${ht.away} ${ft}`;
};
const generated = (code: (sc: RuleScore) => string): string[] => {
  const seen = new Set<string>();
  for (const sc of scorePairs(7)) seen.add(code(sc));
  return [...seen];
};
add('htft_goals', {
  ...base('h2'),
  name: { en: 'Half-time/Full-time & Exact Goals', am: 'የእረፍት/የሙሉ ሰዓት ውጤት እና ትክክለኛ የጎል ብዛት' },
  line: 'none',
  selections: generated(htftGoalsCode),
  cover: 1,
  maxOverround: 1.6,
  group: 'combos',
  sortOrder: next(),
  resolve: (s, _l, sc) => won(s === htftGoalsCode(sc)),
});
add('htft_cs', {
  ...base('h2'),
  name: { en: 'Half-time/Full-time Correct Score', am: 'የእረፍት/የሙሉ ሰዓት ትክክለኛ ውጤት' },
  line: 'none',
  selections: generated(htftCsCode),
  cover: 1,
  maxOverround: 1.85,
  group: 'scores',
  sortOrder: next(),
  resolve: (s, _l, sc) => won(s === htftCsCode(sc)),
});

/** Every rule market code, written out so the type system knows each one (checked below). */
export const RULE_MARKET_CODES = [
  '2h_1x2',
  'ht_dc',
  'ht_dnb',
  'ht_ou',
  'ht_eh',
  'ht_btts',
  '2h_dc',
  '2h_dnb',
  '2h_ou',
  '2h_eh',
  '2h_btts',
  'oe',
  'ht_oe',
  '2h_oe',
  'goals_exact',
  'ht_goals_exact3',
  'ht_goals_exact2',
  '2h_goals_exact2',
  'goal_range',
  'team_to_score',
  'cs_max6',
  'ht_cs',
  '2h_cs',
  'highest_half',
  'htft',
  'both_halves_over',
  'both_halves_under',
  'btts_halves',
  'home_no_bet',
  'away_no_bet',
  'home_ou',
  'home_clean_sheet',
  'ht_home_ou',
  'ht_home_clean_sheet',
  '2h_home_ou',
  '2h_home_clean_sheet',
  'home_goals_exact',
  'home_oe',
  'home_win_either_half',
  'home_win_both_halves',
  'home_score_both_halves',
  'home_highest_half',
  'away_ou',
  'away_clean_sheet',
  'ht_away_ou',
  'ht_away_clean_sheet',
  '2h_away_ou',
  '2h_away_clean_sheet',
  'away_goals_exact',
  'away_oe',
  'away_win_either_half',
  'away_win_both_halves',
  'away_score_both_halves',
  'away_highest_half',
  '1x2_ou',
  '1x2_btts',
  'dc_btts',
  'ht_1x2_ou',
  'ht_1x2_btts',
  'ht_dc_btts',
  '2h_1x2_ou',
  '2h_1x2_btts',
  '2h_dc_btts',
  'dc_ou',
  'ou_btts',
  'dc_ht_btts',
  'dc_2h_btts',
  'htft_ou',
  'htft_ht_ou',
  'htft_goals',
  'htft_cs',
] as const;
export type RuleMarketTypeCode = (typeof RULE_MARKET_CODES)[number];

{
  const listed = new Set<string>(RULE_MARKET_CODES);
  const built = Object.keys(specs);
  const missing = RULE_MARKET_CODES.filter((code) => !Object.hasOwn(specs, code));
  const extra = built.filter((code) => !listed.has(code));
  if (missing.length > 0 || extra.length > 0 || listed.size !== RULE_MARKET_CODES.length) {
    throw new Error(
      `rule markets out of sync: missing ${missing.join(',')} extra ${extra.join(',')}`,
    );
  }
}

export const RULE_MARKETS = Object.freeze(specs) as Readonly<
  Record<RuleMarketTypeCode, RuleMarketSpec>
>;

export function isRuleMarketType(type: string): type is RuleMarketTypeCode {
  return Object.hasOwn(RULE_MARKETS, type);
}

// ---------------------------------------------------------------------------
// Labels

type Label = { en: string; am: string };
const same = (text: string): Label => ({ en: text, am: text });
const join = (parts: Label[], sep = ' & '): Label => ({
  en: parts.map((p) => p.en).join(sep),
  am: parts.map((p) => p.am).join(sep),
});

function formatHandicap(value: number): string {
  if (value === 0) return '0';
  return value > 0 ? `+${value}` : String(value);
}

/** The label of one selection part (no '&'). */
function partLabel(
  part: string,
  teams: { home: string; away: string },
  line: string | null,
): Label {
  const { home, away } = teams;
  switch (part) {
    case '1':
      return same(home);
    case '2':
      return same(away);
    case 'X':
      return { en: 'Draw', am: 'አቻ' };
    case '1X':
      return { en: `${home} or Draw`, am: `${home} ወይም አቻ` };
    case '12':
      return { en: `${home} or ${away}`, am: `${home} ወይም ${away}` };
    case 'X2':
      return { en: `Draw or ${away}`, am: `አቻ ወይም ${away}` };
    case 'over':
      return { en: `Over ${line ?? ''}`.trim(), am: `ከ${line ?? ''} በላይ` };
    case 'under':
      return { en: `Under ${line ?? ''}`.trim(), am: `ከ${line ?? ''} በታች` };
    case 'yes':
      return { en: 'Yes', am: 'አዎ' };
    case 'no':
      return { en: 'No', am: 'አይ' };
    case 'odd':
      return { en: 'Odd', am: 'ጎዶሎ' };
    case 'even':
      return { en: 'Even', am: 'ጥንድ' };
    case 'h1':
      return { en: '1st Half', am: 'የመጀመሪያ አጋማሽ' };
    case 'h2':
      return { en: '2nd Half', am: 'ሁለተኛ አጋማሽ' };
    case 'eq':
      return { en: 'Equal', am: 'እኩል' };
    case 'home_only':
      return { en: `Only ${home}`, am: `${home} ብቻ` };
    case 'away_only':
      return { en: `Only ${away}`, am: `${away} ብቻ` };
    case 'both':
      return { en: 'Both Teams', am: 'ሁለቱም ቡድኖች' };
    case 'none':
      return { en: 'No Goal', am: 'ጎል የለም' };
    case 'other':
      return { en: 'Any other score', am: 'ሌላ ውጤት' };
    default: {
      // Half-time/full-time results ("1/X") and yes/no pairs ("yes/no").
      if (/^[1X2]\/[1X2]$/.test(part) || /^(yes|no)\/(yes|no)$/.test(part)) {
        return join(
          part.split('/').map((x) => partLabel(x, teams, line)),
          ' / ',
        );
      }
      // Scores ("2-1"), score pairs ("1-0 2-1", "0-0 4+"), counts and ranges ("3", "5+", "2-3").
      return same(part);
    }
  }
}

/** The label of a selection of a rule market (validated by the caller). */
export function ruleSelectionLabel(
  type: RuleMarketTypeCode,
  selection: string,
  teams: { home: string; away: string },
  line: string | null,
): Label {
  const spec = RULE_MARKETS[type];
  if (spec.line === 'handicap3') {
    const handicap = Number(line);
    const homeLine = formatHandicap(handicap);
    const awayLine = formatHandicap(-handicap);
    if (selection === 'X') return { en: `Draw (${homeLine})`, am: `አቻ (${homeLine})` };
    return same(selection === '1' ? `${teams.home} (${homeLine})` : `${teams.away} (${awayLine})`);
  }
  return join(selection.split('&').map((part) => partLabel(part, teams, line)));
}
