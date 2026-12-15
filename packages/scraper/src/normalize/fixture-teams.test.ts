import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { leagueMarks, nameSide, namesNoClub, sameMatchTeams, sameSide } from './fixture-teams';

/** Board (mr-p, mr-r) and API-Football spellings of one match, as listed on 13 and 14 Dec 2026. */
const same = (a: string, b: string, la?: string, lb?: string) =>
  sameSide(nameSide(a, leagueMarks(la)), nameSide(b, leagueMarks(lb)));

describe('nameSide: side marks and the base', () => {
  it('reads women, age groups and reserve sides, and drops club forms and years', () => {
    expect(nameSide('Nita FA (Wom)')).toMatchObject({ women: true, base: ['nita'] });
    expect(nameSide('Kickstart Karnataka FC (W)')).toMatchObject({
      women: true,
      base: ['kickstart', 'karnataka'],
    });
    expect(nameSide('FC Kolos Kovalivka U21')).toMatchObject({
      age: 21,
      youth: true,
      base: ['kolos', 'kovalivka'],
    });
    expect(nameSide('Shabab Al Ahli Dubai FC U23')).toMatchObject({ age: 23 });
    expect(nameSide('Cercle Brugge KSV B')).toMatchObject({
      reserve: true,
      base: ['cercle', 'brugge'],
    });
    expect(nameSide('Cercle Brugge (R)')).toMatchObject({ reserve: true });
    expect(nameSide('Real Betis II')).toMatchObject({ reserve: true, base: ['real', 'betis'] });
    expect(nameSide('AC Crema 1908').base).toEqual(['crema']);
    expect(nameSide('SSD Virtus Chiserano Bergamo').base).toEqual([
      'virtus',
      'chiserano',
      'bergamo',
    ]);
    expect(nameSide('Piacenza Calcio').base).toEqual(['piacenza']);
    expect(nameSide('I.S.P.E').base).toEqual(['ispe']);
  });

  it('never reads "W Connection" as a women\'s side', () => {
    expect(nameSide('W Connection')).toMatchObject({ women: false, base: ['w', 'connection'] });
  });

  it('takes the marks a league name carries', () => {
    expect(leagueMarks('Primera División Femenina')).toMatchObject({ women: true });
    expect(leagueMarks('FA WSL')).toMatchObject({ women: true });
    expect(leagueMarks('U21 Premier League 2')).toMatchObject({ age: 21, youth: true });
    expect(leagueMarks('Premier League U22')).toMatchObject({ age: 22 });
    expect(leagueMarks('Serie D')).toEqual({ women: false, age: null, youth: false });
    expect(nameSide('Granada', leagueMarks('Primera División Femenina')).women).toBe(true);
  });
});

describe('sameSide: one team under two spellings', () => {
  it.each([
    ['Real Betis B', 'Real Betis II'],
    ['Cercle Brugge (R)', 'Cercle Brugge II'],
    ['Fatima', 'Fátima'],
    ['AD Ponte Barca', 'Ponte da Barca'],
    ['KS Cracovia', 'Cracovia Krakow'],
    ['KKS Lech Poznan', 'Lech Poznan'],
    ['Olympiacos Piraeus', 'Olympiakos Piraeus'],
    ['Al Tadamon', 'Al Tadhamon'],
    ['Jwayya FC', 'Jwaaya FC'],
    ['GFK Tikvesh', 'Tikveš'],
    ['Polissya Zhytomyr', 'Polessya'],
    ['HK Rangers FC U22', 'Hong Kong Rangers U22'],
    ['Rayo Ciudad Alcobendas', 'RC Alcobendas'],
    ['Lavarian Mortean Esperia', 'LME'],
    ['Myawady FC', 'Myawady'],
    ['Ispe FC', 'I.S.P.E'],
    ['Aquila', "L'Aquila"],
    ['Nita FA (Wom)', 'Nita FA (W)'],
    ['Birmingham City LFC (Wom)', 'Birmingham City W'],
  ])('%s = %s', (a, b) => {
    expect(same(a, b)).toBe(true);
    expect(same(b, a)).toBe(true);
  });

  it("a women's side without its mark in a women's league", () => {
    expect(
      same('Granada (Wom)', 'Granada', 'Primera Division - Women', 'Primera División Femenina'),
    ).toBe(true);
    expect(same('Granada (Wom)', 'Granada')).toBe(false);
  });

  it.each([
    ['Granada (Wom)', 'Granada'],
    ['Kolos Kovalivka U21', 'Kolos Kovalivka'],
    ['Kolos Kovalivka U21', 'Kolos Kovalivka U19'],
    ['Real Betis B', 'Real Betis'],
    ['Milan U23', 'Milan II'],
    ['Sparta Prague', 'Slavia Prague'],
    ['Real Madrid', 'Atletico Madrid'],
    ['Manchester City', 'Manchester United'],
    ['St Etienne', 'Sporting Toulon'],
    ['Esperance ST', 'ES Tunis'],
    ['United', 'Soy United'],
    ['JS Soualem', 'Riadi Salmi'],
  ])('%s is not %s', (a, b) => {
    expect(same(a, b)).toBe(false);
    expect(same(b, a)).toBe(false);
  });

  it('property: symmetric, and every name is its own spelling', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 30 }), fc.string({ maxLength: 30 }), (a, b) => {
        expect(same(a, b)).toBe(same(b, a));
      }),
    );
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Za-z]{3,12}( [A-Za-z]{3,12}){0,2}$/), (name) => {
        // A name of small or common words only names no club, not even itself.
        fc.pre(!namesNoClub(nameSide(name).base));
        expect(same(name, name)).toBe(true);
      }),
    );
    // fast-check's counterexample (15 Dec 2026): "Las" alone is a small word, no club.
    expect(namesNoClub(nameSide('Las').base)).toBe(true);
    expect(same('Las', 'Las')).toBe(false);
    expect(same('The United', 'The United')).toBe(false);
  });
});

describe("sameMatchTeams: one match under two sources' names", () => {
  it('both teams the same', () => {
    expect(
      sameMatchTeams(
        { home: 'KVV Zelzate', away: 'Cercle Brugge KSV B' },
        { home: 'Zelzate', away: 'Cercle Brugge II' },
      ),
    ).toBe('both');
  });

  it('one team the same and the other alike', () => {
    expect(
      sameMatchTeams(
        { home: 'Kickstart Karnataka FC (W)', away: 'Nita FA (W)' },
        { home: 'Kickstart FC India (Wom)', away: 'Nita FA (Wom)' },
      ),
    ).toBe('one');
    expect(
      sameMatchTeams(
        { home: 'FC Malaga City', away: 'Atletico Malagueno' },
        { home: 'Malaga City', away: 'Málaga II' },
      ),
    ).toBe('one');
    expect(
      sameMatchTeams(
        { home: 'Alto Adige Sud Tirol', away: 'Verona' },
        { home: 'Sudtirol', away: 'Hellas Verona' },
      ),
    ).toBe('one');
  });

  it('nothing for another opponent, the other side of a club, or home against away', () => {
    expect(
      sameMatchTeams(
        { home: 'Tainan City', away: 'Taiwan Leopard Cat' },
        { home: 'Tainan City', away: 'Tatung' },
      ),
    ).toBeNull();
    expect(
      sameMatchTeams(
        { home: 'JS Soualem', away: 'MCO Mouloudia Oujda' },
        { home: 'Riadi Salmi', away: 'Mouloudia Oujda' },
      ),
    ).toBeNull();
    expect(
      sameMatchTeams(
        { home: 'Kickstart FC', away: 'Nita FA' },
        { home: 'Kickstart FC India (Wom)', away: 'Nita FA (Wom)' },
      ),
    ).toBeNull();
    expect(
      sameMatchTeams(
        { home: 'Kolos Kovalivka U21', away: 'Zorya U21' },
        { home: 'Kolos Kovalivka', away: 'Zorya Luhansk' },
      ),
    ).toBeNull();
    expect(
      sameMatchTeams({ home: 'Levante B', away: 'Acero' }, { home: 'Acero', away: 'Levante II' }),
    ).toBeNull();
  });
});
