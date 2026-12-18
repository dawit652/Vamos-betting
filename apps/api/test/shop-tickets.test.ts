import { randomUUID } from 'node:crypto';
import {
  AgentResponse,
  AgentTopupResponse,
  BookingCodeResponse,
  BookingCodeStatusResponse,
  ApiErrorSchema,
  CashierShopResponse,
  CreateStaffResponse,
  EventListResponse,
  SHOP_CSRF_HEADER,
  ShopBookingResponse,
  ShopDashboardResponse,
  ShopDeskResponse,
  ShopDeviceAskResponse,
  ShopFixtureResponse,
  ShopPicksResponse,
  ShopSessionResponse,
  ShopShiftResponse,
  ShopTicketCheckResponse,
  ShopTicketListResponse,
  ShopTicketPrintResponse,
  PublicTicketStatusResponse,
  ShopSellTicketResponse,
  ShopTicketResponse,
  ShopPayTicketResponse,
  TicketLimitsResponse,
} from '@vamos/contracts';
import { businessDateOf } from '@vamos/core';
import { resultEvent, settleEventBets, type Database } from '@vamos/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asStaff, seedStaff, staffLogin, type StaffSession } from './admin-helpers';
import {
  insertCategory,
  insertCompetition,
  insertEvent,
  insertMarket,
  insertSport,
  insertTeam,
  ONE_X_TWO,
} from './fixtures';
import { createTestContext, type TestContext } from './helpers';

/** Shop tickets through the shop app's API (docs/plans/agent-shops.md phase 3, step 2). */

let ctx: TestContext;
let db: Database;
let admin: StaffSession;
let finance: StaffSession;
const PASSWORD = 'shop desk password 2026';
const NEW_PASSWORD = 'a brand new shop password 7';
const NOW = new Date('2026-11-20T09:00:00.000Z');
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);
const match = { home: '', draw: '', gameId: 0, startedHome: '', eventId: '' };

beforeAll(async () => {
  ctx = await createTestContext({ SHOP_WEB_URL: 'http://shop.localhost:3002' });
  ctx.clock.now = NOW;
  db = ctx.db.db;
  await seedStaff(ctx);
  admin = await staffLogin(ctx, 'admin');
  finance = await staffLogin(ctx, 'finance');

  await insertSport(db, 'football', { en: 'Football' }, 10);
  const category = await insertCategory(db, 'football', 'ethiopia', { en: 'Ethiopia' }, 10);
  const league = await insertCompetition(db, {
    sportId: 'football',
    categoryId: category,
    slug: 'shop-league',
    name: { en: 'Shop League' },
  });
  const a = await insertTeam(db, 'football', 'AAA', { en: 'Alpha' });
  const b = await insertTeam(db, 'football', 'BBB', { en: 'Beta' });
  const base = { sportId: 'football', competitionId: league, homeTeamId: a, awayTeamId: b };
  const event = await insertEvent(db, { ...base, startTime: minutes(120) });
  const market = await insertMarket(db, event.id, '1x2', null, ONE_X_TWO);
  match.home = market.selectionIds['1']!;
  match.draw = market.selectionIds['X']!;
  match.gameId = event.gameId;
  match.eventId = event.id;
  const started = await insertEvent(db, { ...base, startTime: minutes(-10), status: 'live' });
  match.startedHome = (await insertMarket(db, started.id, '1x2', null, ONE_X_TWO)).selectionIds[
    '1'
  ]!;
});

afterAll(async () => {
  await ctx?.close();
});

const code = (body: string) => ApiErrorSchema.parse(JSON.parse(body)).error.code;
const post = (url: string, payload: unknown, cookie = '', headers: Record<string, string> = {}) =>
  ctx.app.inject({
    method: 'POST',
    url,
    payload: payload as object,
    headers: { cookie, ...headers },
  });

interface Desk {
  cookie: string;
  csrf: string;
  shiftId: string;
}

/** An agent with a shop, a balance and a cashier signed in on an approved device, shift open. */
async function agentDesk(name: string, balance: string) {
  const { agent } = AgentResponse.parse(
    (
      await asStaff(ctx, admin, 'POST', '/admin/agents', {
        name,
        ownerName: 'Owner Name',
        ownerPhone: '0911223344',
        commissionKind: 'ggr',
        commissionBps: 1_000,
      })
    ).json(),
  );
  const { shop } = CashierShopResponse.parse(
    (
      await asStaff(ctx, admin, 'POST', `/admin/agents/${agent.id}/shops`, {
        name: `${name} 1`,
        address: '',
        receiptWidthMm: 58,
        approvalThreshold: '1000000',
      })
    ).json(),
  );
  const { topup } = AgentTopupResponse.parse(
    (
      await asStaff(ctx, admin, 'POST', `/admin/agents/${agent.id}/topups`, {
        direction: 'in',
        amount: balance,
        method: 'cash',
      })
    ).json(),
  );
  await asStaff(ctx, finance, 'POST', `/admin/agent-topups/${topup.id}/approve`, {});
  return { agent, shop, desk: await deskAt(shop.id, name) };
}

async function deskAt(shopId: string, name: string): Promise<Desk> {
  const email = `${name.toLowerCase().replace(/\W+/g, '-')}-${randomUUID().slice(0, 6)}@shop.example.com`;
  const { user } = CreateStaffResponse.parse(
    (
      await asStaff(ctx, admin, 'POST', '/admin/staff', {
        email,
        displayName: `${name} Desk`,
        role: 'cashier',
        password: PASSWORD,
        phone: '0911556677',
      })
    ).json(),
  );
  await asStaff(ctx, admin, 'PUT', `/admin/cashier/staff/${user.id}/shop`, { shopId });
  const asked = await post('/shop/devices/request', {
    email,
    password: PASSWORD,
    label: 'Counter',
  });
  const { device } = ShopDeviceAskResponse.parse(asked.json());
  const deviceCookie = asked.cookies.find((c) => c.name.endsWith('vamos_device'))!;
  await asStaff(ctx, admin, 'POST', `/admin/shop-devices/${device.id}/approve`);
  const deviceHeader = `${deviceCookie.name}=${deviceCookie.value}`;
  const login = await post('/shop/auth/login', { email, password: PASSWORD }, deviceHeader);
  const session = ShopSessionResponse.parse(login.json());
  const shopCookie = login.cookies.find((c) => c.name.endsWith('vamos_shop'))!;
  const cookie = `${deviceHeader}; ${shopCookie.name}=${shopCookie.value}`;
  const csrf = { [SHOP_CSRF_HEADER]: session.csrfToken };
  await post(
    '/shop/auth/password',
    { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
    cookie,
    csrf,
  );
  const opened = await post('/shop/desk/shifts', { openingFloat: '50000' }, cookie, csrf);
  return {
    cookie,
    csrf: session.csrfToken,
    shiftId: ShopShiftResponse.parse(opened.json()).shift.id,
  };
}

const asDesk = (desk: Desk, method: 'GET' | 'POST', url: string, payload?: unknown) =>
  ctx.app.inject({
    method,
    url,
    headers: { cookie: desk.cookie, [SHOP_CSRF_HEADER]: desk.csrf },
    ...(payload === undefined ? {} : { payload: payload as object }),
  });

const sell = (desk: Desk, stake: string, key = randomUUID()) =>
  asDesk(desk, 'POST', '/shop/desk/tickets', {
    shiftId: desk.shiftId,
    legs: [{ selectionId: match.home, oddsMilli: 1850 }],
    stake,
    idempotencyKey: `ticket-${key}`,
  });

describe('shop tickets through the shop app', () => {
  it('sells from a 6-digit booking code a player made without login; the ticket keeps the code', async () => {
    const { desk } = await agentDesk('Ticket Booking Agent', '500000');
    const book = async (selectionId: string) => {
      const made = await ctx.app.inject({
        method: 'POST',
        url: '/booking-codes',
        payload: { legs: [{ selectionId }] },
      });
      expect(made.statusCode, made.body).toBe(201);
      return BookingCodeResponse.parse(made.json()).code;
    };
    const code = await book(match.home);
    expect(code).toMatch(/^[1-9]\d{5}$/);

    // The cashier types it as the player says it, with a space.
    const said = `${code.slice(0, 3)} ${code.slice(3)}`;
    const loaded = await asDesk(
      desk,
      'GET',
      `/shop/desk/booking-codes/${encodeURIComponent(said)}`,
    );
    expect(loaded.statusCode, loaded.body).toBe(200);
    expect(ShopBookingResponse.parse(loaded.json()).legs.map((l) => l.selectionId)).toEqual([
      match.home,
    ]);

    const sellWith = (bookingCode: string) =>
      asDesk(desk, 'POST', '/shop/desk/tickets', {
        shiftId: desk.shiftId,
        legs: [{ selectionId: match.home, oddsMilli: 1850 }],
        stake: '10000',
        bookingCode,
        idempotencyKey: `ticket-${randomUUID()}`,
      });
    const sold = await sellWith(said);
    expect(sold.statusCode, sold.body).toBe(200);
    expect(ShopTicketResponse.parse(sold.json()).ticket.bookingCode).toBe(code);

    // A code whose matches the ticket does not have exactly is not kept; the sale goes through.
    const other = await sellWith(await book(match.draw));
    expect(other.statusCode, other.body).toBe(200);
    expect(ShopTicketResponse.parse(other.json()).ticket.bookingCode).toBeNull();
  });

  it('a shop ticket needs a stake of at least ETB 20 (owner, 18 Dec): 19.99 refused, 20 sold', async () => {
    const { desk } = await agentDesk('Min Stake Agent', '500000');
    const low = await sell(desk, '1999');
    expect(low.statusCode, low.body).toBe(422);
    expect(code(low.body)).toBe('slip_invalid');
    expect(low.body).toContain('stake_below_minimum');
    const ok = await sell(desk, '2000');
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ShopTicketResponse.parse(ok.json()).ticket.stake).toBe('2000');
  });

  it('Check coupon (GS4): a slip ID awaits payment, then shows sold, never the ticket', async () => {
    const { desk } = await agentDesk('Check Coupon Agent', '500000');
    const made = await ctx.app.inject({
      method: 'POST',
      url: '/booking-codes',
      payload: { legs: [{ selectionId: match.home }], stake: '10000' },
    });
    expect(made.statusCode, made.body).toBe(201);
    const code = BookingCodeResponse.parse(made.json()).code;
    const status = (input: string) =>
      ctx.app.inject({ method: 'GET', url: `/booking-codes/${encodeURIComponent(input)}/status` });

    const before = await status(code);
    expect(before.statusCode, before.body).toBe(200);
    expect(BookingCodeStatusResponse.parse(before.json())).toMatchObject({
      code,
      state: 'awaiting_payment',
      stake: '10000',
      soldAt: null,
    });
    // Each pick with its match's result (owner, 2 Dec 2026): not started yet, so pending.
    expect(BookingCodeStatusResponse.parse(before.json()).legs).toEqual([
      expect.objectContaining({ result: 'pending', score: null, oddsMilli: 1850 }),
    ]);

    const sold = await asDesk(desk, 'POST', '/shop/desk/tickets', {
      shiftId: desk.shiftId,
      legs: [{ selectionId: match.home, oddsMilli: 1850 }],
      stake: '10000',
      bookingCode: code,
      idempotencyKey: `ticket-${randomUUID()}`,
    });
    expect(sold.statusCode, sold.body).toBe(200);
    const { ticket } = ShopTicketResponse.parse(sold.json());
    const after = await status(`${code.slice(0, 3)} ${code.slice(3)}`);
    expect(after.statusCode, after.body).toBe(200);
    const body: unknown = after.json();
    expect(BookingCodeStatusResponse.parse(body)).toMatchObject({ code, state: 'sold' });
    expect(BookingCodeStatusResponse.parse(body).soldAt).not.toBeNull();
    // A slip ID can be guessed: the answer never names the ticket, its shop or what it pays (the
    // picks' match results are public, as the slip itself is).
    expect(Object.keys(body as object).sort()).toEqual([
      'code',
      'createdAt',
      'expiresAt',
      'legs',
      'soldAt',
      'stake',
      'state',
    ]);
    expect(after.body).not.toContain(ticket.number);

    // A cancelled ticket does not count: the slip awaits payment again.
    const cancelled = await asDesk(desk, 'POST', `/shop/desk/tickets/${ticket.id}/cancel`, {
      reason: 'customer changed mind',
    });
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(BookingCodeStatusResponse.parse((await status(code)).json()).state).toBe(
      'awaiting_payment',
    );

    // An expired number is reused for a new slip: a ticket sold before the slip was made is not its.
    const resold = await asDesk(desk, 'POST', '/shop/desk/tickets', {
      shiftId: desk.shiftId,
      legs: [{ selectionId: match.home, oddsMilli: 1850 }],
      stake: '10000',
      bookingCode: code,
      idempotencyKey: `ticket-${randomUUID()}`,
    });
    expect(resold.statusCode, resold.body).toBe(200);
    await db.execute(
      sql`UPDATE booking_codes SET created_at = created_at + interval '1 hour',
            expires_at = expires_at + interval '1 hour' WHERE code = ${code}`,
    );
    expect(BookingCodeStatusResponse.parse((await status(code)).json()).state).toBe(
      'awaiting_payment',
    );

    for (const unknown of ['ZZZZZZ', 'abc']) {
      expect((await status(unknown)).statusCode).toBe(404);
    }
  });

  it("lists the next 48 hours' upcoming matches to a signed-in cashier only", async () => {
    const { desk } = await agentDesk('Ticket Matches Agent', '100000');
    const listed = await asDesk(desk, 'GET', '/shop/desk/matches');
    expect(listed.statusCode, listed.body).toBe(200);
    const { items } = EventListResponse.parse(listed.json());
    expect(items.map((e) => e.id)).toContain(match.eventId);
    expect(items.every((e) => e.status === 'scheduled')).toBe(true);
    expect(items.find((e) => e.id === match.eventId)?.mainMarket?.selections.length).toBe(3);

    const anonymous = await ctx.app.inject({ method: 'GET', url: '/shop/desk/matches' });
    expect(anonymous.statusCode).toBe(401);
  });

  it("prints the fixture sheet: a day's sellable matches with each pick code's odds", async () => {
    const league = await db.execute<{ id: string }>(
      sql`select id from competitions where slug = 'shop-league'`,
    );
    const home = await insertTeam(db, 'football', 'FXA', { en: 'Fixture Home' });
    const away = await insertTeam(db, 'football', 'FXB', { en: 'Fixture Away' });
    const tomorrow = await insertEvent(db, {
      sportId: 'football',
      competitionId: league.rows[0]!.id,
      homeTeamId: home,
      awayTeamId: away,
      startTime: minutes(24 * 60),
    });
    await insertMarket(db, tomorrow.id, '1x2', null, ONE_X_TWO);
    await insertMarket(db, tomorrow.id, 'ou', '2.5', [
      ['over', 1900],
      ['under', 1800],
    ]);
    await insertMarket(db, tomorrow.id, 'btts', null, [
      ['yes', 1700],
      ['no', 2050],
    ]);
    const { agent, desk } = await agentDesk('Fixture Agent', '100000');

    const today = await asDesk(desk, 'GET', '/shop/desk/fixture');
    expect(today.statusCode, today.body).toBe(200);
    const sheet = ShopFixtureResponse.parse(today.json());
    expect(sheet).toMatchObject({
      day: '2026-11-20',
      readAt: ctx.clock.now.toISOString(),
      truncated: false,
    });
    expect(sheet.picks).toEqual(['1', 'X', '2', 'OV25', 'UN25', 'GG', 'NG']);
    // The match in play is not sold at a shop, tomorrow's is on its own day.
    expect(sheet.matches.map((m) => m.gameId)).toEqual([String(match.gameId)]);
    expect(sheet.matches[0]).toMatchObject({
      competitionSlug: 'shop-league',
      competition: { en: 'Shop League' },
      category: { en: 'Ethiopia' },
      home: { en: 'Alpha' },
      away: { en: 'Beta' },
      odds: [1850, 3400, 4200, null, null, null, null],
    });

    const next = await asDesk(desk, 'GET', '/shop/desk/fixture?day=2026-11-21');
    expect(next.statusCode, next.body).toBe(200);
    expect(ShopFixtureResponse.parse(next.json()).matches).toMatchObject([
      { gameId: String(tomorrow.gameId), odds: [1850, 3400, 4200, 1900, 1800, 1700, 2050] },
    ]);

    // A price below the agent's minimum odds cannot be sold, so it is not printed.
    const limits = await asStaff(ctx, admin, 'PUT', `/admin/agents/${agent.id}/ticket-limits`, {
      minLegOddsMilli: 1_900,
    });
    expect(limits.statusCode, limits.body).toBe(200);
    const strict = ShopFixtureResponse.parse(
      (await asDesk(desk, 'GET', '/shop/desk/fixture?day=2026-11-21')).json(),
    );
    expect(strict.matches[0]?.odds).toEqual([null, 3400, 4200, 1900, null, null, 2050]);

    for (const day of ['2026-11-19', '2026-12-21']) {
      const refused = await asDesk(desk, 'GET', `/shop/desk/fixture?day=${day}`);
      expect(refused.statusCode, day).toBe(422);
      expect(code(refused.body)).toBe('invalid_day');
    }
    const anonymous = await ctx.app.inject({ method: 'GET', url: '/shop/desk/fixture' });
    expect(anonymous.statusCode).toBe(401);
  });

  it('builds by Game ID and pick, checks before printing, sells, lists, prints and cancels', async () => {
    const { desk } = await agentDesk('Ticket Route Agent', '500000');

    const picks = await asDesk(desk, 'POST', '/shop/desk/tickets/picks', {
      picks: [
        { gameId: match.gameId, pick: '1' },
        { gameId: 99_999, pick: '1' },
        { gameId: match.gameId, pick: 'ZZ' },
      ],
    });
    expect(picks.statusCode, picks.body).toBe(200);
    expect(ShopPicksResponse.parse(picks.json()).legs).toMatchObject([
      { selectionId: match.home, oddsMilli: 1850, refusal: null },
      { selectionId: null, refusal: 'game_not_found' },
      { selectionId: null, refusal: 'pick_not_offered' },
    ]);

    const check = await asDesk(desk, 'POST', '/shop/desk/tickets/check', {
      legs: [
        { selectionId: match.home, oddsMilli: 1850 },
        { selectionId: match.startedHome, oddsMilli: 2000 },
      ],
      stake: '10000',
    });
    expect(check.statusCode, check.body).toBe(200);
    expect(ShopTicketCheckResponse.parse(check.json()).legs).toMatchObject([
      { selectionId: match.home, available: true },
      { selectionId: match.startedHome, available: false, reason: 'event_started' },
    ]);

    const key = randomUUID();
    const sold = await sell(desk, '10000', key);
    expect(sold.statusCode, sold.body).toBe(200);
    const { ticket } = ShopTicketResponse.parse(sold.json());
    expect(ticket).toMatchObject({ status: 'sold', stake: '10000', betStatus: 'open' });
    expect(ticket.number).toBe(ticket.bet.shortId);
    expect(ticket.cancellableUntil).not.toBeNull();
    // Shops never cash out.
    expect(ticket.bet.cashOutOffer?.available ?? false).toBe(false);
    const again = ShopTicketResponse.parse((await sell(desk, '10000', key)).json());
    expect(again).toMatchObject({ replayed: true, ticket: { id: ticket.id } });
    const deskView = ShopDeskResponse.parse((await asDesk(desk, 'GET', '/shop/desk')).json());
    expect(deskView.agentBalance).toBe('490000');
    // The sales dashboard (owner, 30 Nov 2026): today holds the ticket just sold.
    const today = businessDateOf(NOW);
    const board = ShopDashboardResponse.parse(
      (await asDesk(desk, 'GET', `/shop/desk/dashboard?from=${today}&to=${today}`)).json(),
    );
    expect(board).toMatchObject({
      agentBalance: '490000',
      confirmed: { count: 1, stake: '10000' },
      results: { pending: 1, won: 0, lost: 0 },
      totals: { in: '10000', out: '0', net: '10000' },
    });
    const backwards = await asDesk(desk, 'GET', `/shop/desk/dashboard?from=${today}&to=2020-01-01`);
    expect(backwards.statusCode).toBe(422);
    expect(code(backwards.body)).toBe('invalid_period');

    const listed = ShopTicketListResponse.parse(
      (await asDesk(desk, 'GET', '/shop/desk/tickets')).json(),
    );
    expect(listed.tickets.map((t) => t.id)).toContain(ticket.id);

    const first = await asDesk(desk, 'POST', `/shop/desk/tickets/${ticket.id}/print`);
    expect(ShopTicketPrintResponse.parse(first.json()).copy).toBe(false);
    const second = await asDesk(desk, 'POST', `/shop/desk/tickets/${ticket.id}/print`);
    expect(ShopTicketPrintResponse.parse(second.json())).toMatchObject({
      copy: true,
      ticket: { reprints: 1 },
    });

    const other = await deskAt(deskView.shop.id, 'Ticket Route Other');
    expect((await asDesk(other, 'GET', `/shop/desk/tickets/${ticket.id}`)).statusCode).toBe(404);

    const cancelled = await asDesk(desk, 'POST', `/shop/desk/tickets/${ticket.id}/cancel`, {
      reason: 'customer changed mind',
    });
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(ShopTicketResponse.parse(cancelled.json()).ticket).toMatchObject({
      status: 'cancelled',
      betStatus: 'cancelled',
      cancellableUntil: null,
    });
    const printed = await asDesk(desk, 'POST', `/shop/desk/tickets/${ticket.id}/print`);
    expect(printed.statusCode).toBe(409);
    expect(code(printed.body)).toBe('ticket_cancelled');
  });

  it("an admin sets an agent's limits and cancels a ticket after the cashier's window", async () => {
    const { agent, desk } = await agentDesk('Ticket Limits Agent', '500000');
    const limits = await asStaff(ctx, admin, 'PUT', `/admin/agents/${agent.id}/ticket-limits`, {
      maxStake: '5000',
      cancelMinutes: 2,
    });
    expect(limits.statusCode, limits.body).toBe(200);
    expect(TicketLimitsResponse.parse(limits.json())).toMatchObject({
      overrides: { maxStake: '5000', cancelMinutes: 2 },
      effective: { maxStake: '5000', maxWin: '50000000', cancelMinutes: 2 },
    });
    expect(
      (
        await asStaff(ctx, finance, 'PUT', `/admin/agents/${agent.id}/ticket-limits`, {
          maxStake: '6000',
        })
      ).statusCode,
    ).toBe(403);
    const invalid = await asStaff(ctx, admin, 'PUT', `/admin/agents/${agent.id}/ticket-limits`, {
      minStake: '9000',
      maxStake: '5000',
    });
    expect(invalid.statusCode).toBe(400);
    expect(code(invalid.body)).toBe('ticket_limits_invalid');

    const tooBig = await sell(desk, '10000');
    expect(tooBig.statusCode).toBe(422);
    expect(code(tooBig.body)).toBe('slip_invalid');
    const { ticket } = ShopTicketResponse.parse((await sell(desk, '5000')).json());

    ctx.clock.advance(3 * 60_000);
    const late = await asDesk(desk, 'POST', `/shop/desk/tickets/${ticket.id}/cancel`, {});
    expect(late.statusCode).toBe(409);
    expect(code(late.body)).toBe('cancel_window_passed');
    const byAdmin = await asStaff(ctx, admin, 'POST', `/admin/retail-tickets/${ticket.id}/cancel`, {
      reason: 'agent asked',
    });
    expect(byAdmin.statusCode, byAdmin.body).toBe(200);
    expect(ShopTicketResponse.parse(byAdmin.json()).ticket.status).toBe('cancelled');
  });

  it('pays a winner at the shop that sold it; big wins too, with no HQ approval (owner, 21 Nov)', async () => {
    const { agent, desk } = await agentDesk('Ticket Payout Agent', '500000');
    await asStaff(ctx, admin, 'PUT', `/admin/agents/${agent.id}/ticket-limits`, {
      hqApprovalAbove: '15000',
    });
    const smallKey = randomUUID();
    const smallSale = ShopSellTicketResponse.parse((await sell(desk, '5000', smallKey)).json());
    const small = smallSale.ticket;
    const bigSale = ShopSellTicketResponse.parse((await sell(desk, '10000')).json());
    const big = bigSale.ticket;
    // The payout code comes once, with the sale, to be printed; never in a view, a reprint or a
    // replay of the sale.
    const smallCode = smallSale.payoutCode!;
    expect(smallCode).toMatch(/^[1-9]\d{5}$/);
    expect(small).toMatchObject({ payoutCodeRequired: true, payoutCodeLocked: false });
    const replayedSale = ShopSellTicketResponse.parse((await sell(desk, '5000', smallKey)).json());
    expect(replayedSale).toMatchObject({ replayed: true, payoutCode: null });
    const reprint = await asDesk(desk, 'POST', `/shop/desk/tickets/${small.id}/print`);
    expect(reprint.body).not.toContain(smallCode);
    await db.transaction((tx) =>
      resultEvent(tx, match.eventId, { status: 'finished', score: { home: 2, away: 0 } }),
    );
    await db.transaction((tx) => settleEventBets(tx, match.eventId, ctx.clock.now));

    const looked = await asDesk(
      desk,
      'GET',
      `/shop/desk/tickets/lookup?number=${small.number.toLowerCase()}`,
    );
    expect(looked.statusCode, looked.body).toBe(200);
    expect(looked.body).not.toContain(smallCode);
    const smallNow = ShopTicketResponse.parse(looked.json()).ticket;
    expect(smallNow).toMatchObject({ payState: 'payable' });

    // The holder checks the ticket without logging in: its state, amount and shop, never the code.
    const publicCheck = await ctx.app.inject({
      method: 'GET',
      url: `/tickets/${small.number.toLowerCase()}`,
    });
    expect(publicCheck.statusCode, publicCheck.body).toBe(200);
    expect(PublicTicketStatusResponse.parse(publicCheck.json())).toMatchObject({
      number: small.number,
      state: 'payable',
      amount: smallNow.payAmount,
      shop: { label: smallNow.shop.label, name: smallNow.shop.name },
      paidAt: null,
    });
    expect(publicCheck.body).not.toContain(smallCode);
    expect(publicCheck.headers['cache-control']).toBe('no-store');
    // Each match marked (owner, 2 Dec 2026): the home win, 2-0.
    expect(PublicTicketStatusResponse.parse(publicCheck.json()).legs).toEqual([
      expect.objectContaining({
        eventId: match.eventId,
        result: 'won',
        score: { home: 2, away: 0 },
      }),
    ]);
    expect((await ctx.app.inject({ method: 'GET', url: '/tickets/ZZZZ2222' })).statusCode).toBe(
      404,
    );
    const pay = (number: string, key = randomUUID(), payoutCode?: string) =>
      asDesk(desk, 'POST', '/shop/desk/tickets/payouts', {
        shiftId: desk.shiftId,
        number,
        idempotencyKey: `payout-${key}`,
        ...(payoutCode === undefined ? {} : { payoutCode }),
      });
    // Without the code, or with a wrong one (counted), nothing is paid.
    const noCode = await pay(small.number);
    expect(noCode.statusCode).toBe(409);
    expect(code(noCode.body)).toBe('payout_code_required');
    const wrongCode = smallCode === '999999' ? '111111' : '999999';
    const wrong = await pay(small.number, randomUUID(), wrongCode);
    expect(wrong.statusCode).toBe(409);
    expect(ApiErrorSchema.parse(wrong.json()).error).toMatchObject({
      code: 'payout_code_wrong',
      details: { attemptsLeft: 4, locked: false },
    });
    const key = randomUUID();
    const spoken = `${smallCode.slice(0, 3)} ${smallCode.slice(3)}`;
    const paid = await pay(small.number, key, spoken);
    expect(paid.statusCode, paid.body).toBe(200);
    expect(ShopPayTicketResponse.parse(paid.json())).toMatchObject({
      outcome: 'paid',
      amount: smallNow.payAmount,
      ticket: { status: 'paid', payState: 'paid' },
    });
    expect(
      ShopPayTicketResponse.parse((await pay(small.number, key, spoken)).json()).replayed,
    ).toBe(true);
    const again = await pay(small.number, randomUUID(), spoken);
    expect(again.statusCode).toBe(409);
    expect(code(again.body)).toBe('ticket_not_payable');

    // Another agent's cashier finds nothing.
    const { desk: stranger } = await agentDesk('Ticket Payout Stranger', '100000');
    expect(
      (await asDesk(stranger, 'GET', `/shop/desk/tickets/lookup?number=${small.number}`))
        .statusCode,
    ).toBe(404);

    // Above an old "HQ approval" limit the cashier still pays at once; the approval routes are gone.
    // Five wrong codes lock a ticket; HQ unlocks it (agents.manage, with a reason).
    for (let i = 0; i < 5; i += 1) await pay(big.number, randomUUID(), wrongCode);
    const locked = await pay(big.number, randomUUID(), bigSale.payoutCode!);
    expect(code(locked.body)).toBe('payout_code_locked');
    const unlocked = await asStaff(
      ctx,
      admin,
      'POST',
      `/admin/retail-tickets/${big.id}/payout-code`,
      {
        action: 'unlock',
        reason: 'Customer mistyped at the counter',
      },
    );
    expect(unlocked.statusCode, unlocked.body).toBe(200);
    expect(ShopTicketResponse.parse(unlocked.json()).ticket.payoutCodeLocked).toBe(false);
    expect(
      ShopPayTicketResponse.parse(
        (await pay(big.number, randomUUID(), bigSale.payoutCode!)).json(),
      ),
    ).toMatchObject({
      outcome: 'paid',
      ticket: { status: 'paid', payState: 'paid' },
    });
    expect((await asStaff(ctx, finance, 'GET', '/admin/retail-payouts')).statusCode).toBe(404);

    // The end-of-shift report: the drawer's tickets sold and paid; another cashier sees nothing.
    const report = await asDesk(desk, 'GET', `/shop/desk/shifts/${desk.shiftId}`);
    expect(report.statusCode, report.body).toBe(200);
    expect(ShopShiftResponse.parse(report.json()).shift.tickets).toMatchObject({
      soldCount: 2,
      paidCount: 2,
    });
    expect((await asDesk(stranger, 'GET', `/shop/desk/shifts/${desk.shiftId}`)).statusCode).toBe(
      404,
    );
  });
});
