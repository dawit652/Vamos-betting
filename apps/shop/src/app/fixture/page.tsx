'use client';

import type { CashierShopView, ShopFixtureResponse } from '@vamos/contracts';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { useFetch } from '@/components/hooks';
import { useSession } from '@/components/session';
import {
  dayWithWeekday,
  fixtureDays,
  fixtureLeagues,
  fixturePath,
  kickoffTime,
  oddsRows,
  type FixtureLeague,
} from '@/lib/fixture';
import { formatDateTime } from '@/lib/format';
import { receiptClass } from '@/lib/forms';
import { printReceipt, printSheet } from '@/lib/print';
import { TEXT } from '@/lib/text';
import { formatOddsMilli } from '@/lib/tickets';

/**
 * The fixture sheet (owner, 5 Dec 2026, from a competitor's shop app: "Download fixture"): a day's
 * matches with their Game ID and the odds of each pick code, for customers to write "Game ID
 * pick" on a slip. It prints on the receipt printer (this device's print settings) or on an A4
 * page, which the print dialog can also save as a PDF. The cashier can leave leagues out. What it
 * lists is what the shop can sell now (GET /shop/desk/fixture).
 */
export default function FixturePage() {
  const { session } = useSession();
  if (session === null || session.shop === null) return null;
  return <Fixture shop={session.shop} />;
}

type Layout = 'roll' | 'a4';
const LAYOUTS: readonly Layout[] = ['roll', 'a4'];

function Fixture({ shop }: { shop: CashierShopView }) {
  const router = useRouter();
  const days = useMemo(() => fixtureDays(new Date()), []);
  const [day, setDay] = useState(days[0] ?? '');
  const [layout, setLayout] = useState<Layout>('roll');
  /** The leagues left out of the print, by slug. */
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(() => new Set());
  const sheet = useFetch<ShopFixtureResponse>(fixturePath(day));
  const needsPassword = sheet.error === TEXT.passwordChangeRequired;
  useEffect(() => {
    if (needsPassword) router.replace('/password');
  }, [needsPassword, router]);

  const data = sheet.data !== null && sheet.data.day === day ? sheet.data : null;
  const leagues = useMemo(() => (data === null ? [] : fixtureLeagues(data.matches)), [data]);
  const printed = leagues.filter((league) => !leftOut.has(league.slug));
  const toggle = (slug: string) =>
    setLeftOut((before) => {
      const next = new Set(before);
      if (next.has(slug)) next.delete(slug);
      else next.add(slug);
      return next;
    });
  const chooseDay = (next: string) => {
    setDay(next);
    setLeftOut(new Set());
  };

  return (
    <>
      <div className="no-print">
        <h1>{TEXT.fixtureTitle}</h1>
        <p className="muted">{TEXT.fixtureIntro}</p>
        <div className="card fixture-controls">
          <div className="period-tabs" role="group" aria-label={TEXT.fixtureDay}>
            {days.map((d, index) => (
              <button
                key={d}
                type="button"
                aria-pressed={day === d}
                onClick={() => chooseDay(d)}
                data-testid={`fixture-day-${index}`}
              >
                {index === 0
                  ? TEXT.fixtureToday
                  : index === 1
                    ? TEXT.fixtureTomorrow
                    : dayWithWeekday(d)}
              </button>
            ))}
          </div>
          <div className="period-tabs" role="group" aria-label={TEXT.fixtureLayout}>
            {LAYOUTS.map((l) => (
              <button
                key={l}
                type="button"
                aria-pressed={layout === l}
                onClick={() => setLayout(l)}
                data-testid={`fixture-layout-${l}`}
              >
                {TEXT.fixtureLayouts[l]}
              </button>
            ))}
          </div>
          <div className="dash-bar">
            <button
              type="button"
              className="primary"
              onClick={() => (layout === 'roll' ? printReceipt() : printSheet())}
              disabled={printed.length === 0}
              data-testid="fixture-print"
            >
              {TEXT.fixturePrint}
            </button>
            <button
              type="button"
              onClick={sheet.reload}
              aria-busy={sheet.loading}
              data-testid="fixture-refresh"
            >
              {TEXT.fixtureRefresh}
            </button>
          </div>
          {data === null ? (
            sheet.error === null ? (
              <p className="muted" role="status">
                {TEXT.loading}
              </p>
            ) : (
              <p className="error" role="alert">
                {sheet.error}
              </p>
            )
          ) : data.matches.length === 0 ? (
            <p className="muted" data-testid="fixture-empty">
              {TEXT.fixtureEmpty}
            </p>
          ) : (
            <>
              {data.truncated ? <p className="muted">{TEXT.fixtureTruncated}</p> : null}
              <fieldset className="fixture-leagues" data-testid="fixture-leagues">
                <legend>{TEXT.fixtureLeagues}</legend>
                <div className="fixture-league-buttons">
                  <button type="button" onClick={() => setLeftOut(new Set())}>
                    {TEXT.fixtureAll}
                  </button>
                  <button
                    type="button"
                    onClick={() => setLeftOut(new Set(leagues.map((league) => league.slug)))}
                  >
                    {TEXT.fixtureNone}
                  </button>
                </div>
                {leagues.map((league) => (
                  <label key={league.slug}>
                    <input
                      type="checkbox"
                      checked={!leftOut.has(league.slug)}
                      onChange={() => toggle(league.slug)}
                    />
                    {`${league.title} (${league.matches.length})`}
                  </label>
                ))}
              </fieldset>
              {printed.length === 0 ? (
                <p className="error" role="alert">
                  {TEXT.fixtureNothingChosen}
                </p>
              ) : null}
            </>
          )}
        </div>
      </div>
      {data === null || printed.length === 0 ? null : layout === 'roll' ? (
        <RollSheet shop={shop} data={data} leagues={printed} />
      ) : (
        <PageSheet shop={shop} data={data} leagues={printed} />
      )}
    </>
  );
}

interface SheetProps {
  shop: CashierShopView;
  data: ShopFixtureResponse;
  leagues: readonly FixtureLeague[];
}

const teams = (match: FixtureLeague['matches'][number]) => `${match.home.en} v ${match.away.en}`;

/** The receipt-printer layout: a match in two or three short lines, the leagues as headings. */
function RollSheet({ shop, data, leagues }: SheetProps) {
  return (
    <div
      className={`${receiptClass(shop.receiptWidthMm)} fixture-roll`}
      data-testid="fixture-sheet"
    >
      <strong>{shop.name}</strong>
      <div>{TEXT.fixtureHeading}</div>
      <div>
        <strong>{dayWithWeekday(data.day)}</strong>
      </div>
      <div>
        {TEXT.fixtureReadAt} {formatDateTime(data.readAt)}
      </div>
      <hr />
      {leagues.map((league) => (
        <section key={league.slug} className="fixture-league">
          <div className="fixture-league-title">{league.title}</div>
          {league.matches.map((match) => (
            <div
              key={match.gameId}
              className="fixture-match"
              data-testid="fixture-match"
              data-game-id={match.gameId}
            >
              <div className="fixture-match-head">
                <strong>{match.gameId}</strong>
                <span>{kickoffTime(match.startTime)}</span>
              </div>
              <div>{teams(match)}</div>
              {oddsRows(data.picks, match.odds).map((row) => (
                <div key={row.map((p) => p.pick).join()} className="fixture-odds">
                  {row.map((p) => (
                    <span key={p.pick}>
                      {p.pick} <strong>{formatOddsMilli(p.oddsMilli)}</strong>
                    </span>
                  ))}
                </div>
              ))}
            </div>
          ))}
        </section>
      ))}
      <hr />
      <div>{TEXT.fixtureHowTo}</div>
      <div>{TEXT.fixtureLegend}</div>
      <div>{TEXT.fixturePrices}</div>
    </div>
  );
}

/** The A4 layout: one table, a row per match and a column per pick code. */
function PageSheet({ shop, data, leagues }: SheetProps) {
  return (
    <div className="fixture-page" data-testid="fixture-sheet">
      <div className="fixture-page-head">
        <strong>{`${shop.name} · ${TEXT.fixtureHeading} · ${dayWithWeekday(data.day)}`}</strong>
        <span>
          {TEXT.fixtureReadAt} {formatDateTime(data.readAt)}
        </span>
      </div>
      <table>
        <thead>
          <tr>
            <th>{TEXT.fixtureGameId}</th>
            <th>{TEXT.fixtureTime}</th>
            <th>{TEXT.fixtureMatch}</th>
            {data.picks.map((pick) => (
              <th key={pick} className="num">
                {pick}
              </th>
            ))}
          </tr>
        </thead>
        {leagues.map((league) => (
          <tbody key={league.slug}>
            <tr className="fixture-page-league">
              <th colSpan={3 + data.picks.length}>{league.title}</th>
            </tr>
            {league.matches.map((match) => (
              <tr key={match.gameId} data-testid="fixture-match" data-game-id={match.gameId}>
                <td>
                  <strong>{match.gameId}</strong>
                </td>
                <td>{kickoffTime(match.startTime)}</td>
                <td>{teams(match)}</td>
                {data.picks.map((pick, index) => (
                  <td key={pick} className="num">
                    {formatOddsMilli(match.odds[index] ?? null)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
      <p>{TEXT.fixtureHowTo}</p>
      <p>{TEXT.fixtureLegend}</p>
      <p>{TEXT.fixturePrices}</p>
    </div>
  );
}
