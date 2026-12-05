import { z } from 'zod';
import { CashierShiftView, CashierShopView, CashOperationView, OpenShiftRequest } from './cashier';
import { isCalendarDate, LocalizedNameSchema } from './catalog';
import { IsoDateTime, Santim } from './common';
import { AgentCashierView, AgentView, ShopDeviceView } from './retail';

/** An authenticator code: six digits. */
const AuthenticatorCode = z
  .string()
  .trim()
  .regex(/^\d{6}$/, 'six digits');

/**
 * The shop app's API (/shop/*, docs/plans/agent-shops.md phase 1b): cashiers of agent shops sign
 * in with their password on an approved device of their own shop. Its own session cookie and CSRF
 * header; a back-office session never works here, nor a shop session there.
 */

/** Name of the shop session cookie (httpOnly, SameSite=Strict, Secure in production). */
export const SHOP_SESSION_COOKIE = 'vamos_shop';
/** Header carrying the shop session's CSRF token on unsafe methods. */
export const SHOP_CSRF_HEADER = 'x-shop-csrf-token';
/** Name of the device cookie: the device's random secret (only its SHA-256 is stored). */
export const SHOP_DEVICE_COOKIE = 'vamos_device';

/** POST /shop/devices/request: this device asks to be registered at the cashier's shop. */
export const ShopDeviceAskRequest = z
  .object({
    email: z.string().trim().max(254),
    password: z.string().max(128),
    label: z.string().trim().min(1).max(60),
  })
  .strict();
export type ShopDeviceAskRequest = z.infer<typeof ShopDeviceAskRequest>;

export const ShopDeviceAskResponse = z.object({
  device: z.object({ id: z.string(), label: z.string(), status: z.literal('pending') }),
});
export type ShopDeviceAskResponse = z.infer<typeof ShopDeviceAskResponse>;

/** POST /shop/auth/login: the password, on an approved device (its cookie). */
/**
 * POST /shop/auth/login. A cashier: email or phone and password, on an approved device (its
 * cookie). An agent owner: email, password and the authenticator `code`.
 */
export const ShopLoginRequest = z
  .object({
    email: z.string().trim().max(254),
    password: z.string().max(128),
    code: AuthenticatorCode.optional(),
  })
  .strict();
export type ShopLoginRequest = z.infer<typeof ShopLoginRequest>;

/** The signed-in cashier, their shop and the session (POST /shop/auth/login, GET /shop/me). */
export const ShopSessionResponse = z.object({
  staff: z.object({
    id: z.string(),
    email: z.string(),
    displayName: z.string(),
    role: z.enum(['cashier', 'agent_owner']),
    /** A password someone else chose: only the password change works until it is replaced. */
    passwordChangeRequired: z.boolean(),
  }),
  /** The agent: the cashier's shop's agent, or the owner's own. */
  agent: z.object({ id: z.string(), number: z.number().int(), name: z.string() }),
  /** A cashier's shop; null for an agent owner (who sees every shop of the agent). */
  shop: CashierShopView.nullable(),
  /** A cashier's approved device; null for an agent owner. */
  deviceId: z.string().nullable(),
  csrfToken: z.string(),
  expiresAt: IsoDateTime,
  idleExpiresAt: IsoDateTime,
});
export type ShopSessionResponse = z.infer<typeof ShopSessionResponse>;

/**
 * POST /shop/auth/password: the cashier's own password, re-checked by the current one on the
 * approved device (a password an admin chose must be replaced before anything else works).
 */
export const ShopPasswordChangeRequest = z
  .object({
    currentPassword: z.string().max(128),
    newPassword: z.string().min(12).max(128),
    /** An agent owner confirms with the authenticator code (a cashier's device already did). */
    code: AuthenticatorCode.optional(),
  })
  .strict();
export type ShopPasswordChangeRequest = z.infer<typeof ShopPasswordChangeRequest>;

/**
 * GET /shop/desk: the cashier's shop, their open shift (or null) and its receipts. Every
 * /shop/desk route answers 403 `password_change_required` until an admin-chosen password is
 * replaced (POST /shop/auth/password).
 */
export const ShopDeskResponse = z.object({
  shop: CashierShopView,
  shift: CashierShiftView.nullable(),
  operations: z.array(CashOperationView),
  /**
   * Whether players' deposits and withdrawals are taken here: always at Nahubet HQ's shops; at an
   * agent's once an admin switched it on (409 `agent_player_cash_off` otherwise).
   */
  playerCash: z.boolean(),
  /**
   * The agent's balance, the top-up from Nahubet HQ (an agent's shop): a ticket's stake and a
   * player's deposit leave it, and neither is taken above it. Null at HQ shops.
   */
  agentBalance: Santim.nullable(),
  /**
   * At or below this balance the desk tells the cashier to ask the agent owner to top up (HQ's
   * low-balance alert threshold, Back office → Agents → Alerts). Null at HQ shops.
   */
  agentBalanceLowAt: Santim.nullable(),
});
export type ShopDeskResponse = z.infer<typeof ShopDeskResponse>;

/** POST /shop/desk/shifts: opens a shift at the cashier's own shop with the counted float. */
export const ShopOpenShiftRequest = z
  .object({ openingFloat: OpenShiftRequest.shape.openingFloat })
  .strict();
export type ShopOpenShiftRequest = z.infer<typeof ShopOpenShiftRequest>;

/** POST /shop/desk/shifts/:id/close: the counted cash and an optional note (CloseShiftRequest). */
export const ShopShiftResponse = z.object({ shift: CashierShiftView });
export type ShopShiftResponse = z.infer<typeof ShopShiftResponse>;

/**
 * GET /shop/owner (agent owners only): their agent, its shops, cashiers and the devices asked or
 * approved. 403 `owner_only` for a cashier, `password_change_required` until the owner replaces
 * the generated password.
 */
export const ShopOwnerResponse = z.object({
  agent: AgentView,
  /** The agent's prepaid balance (santim). */
  balance: z.string(),
  /** At or below this balance the owner is asked to top up (HQ's low-balance threshold). */
  balanceLowAt: Santim,
  shops: z.array(CashierShopView),
  cashiers: z.array(AgentCashierView),
  devices: z.array(ShopDeviceView),
});
export type ShopOwnerResponse = z.infer<typeof ShopOwnerResponse>;

/**
 * POST /shop/owner/cashiers (agent owner): a cashier for one of the owner's own shops, with a
 * password the owner chooses; the cashier replaces it at first sign-in, and signs in only on a
 * device an admin approved. 409 `staff_email_taken`, 422 `weak_password`, 404 for another agent's
 * shop.
 */
export const ShopOwnerCreateCashierRequest = z
  .object({
    shopId: z.uuid(),
    email: z.string().trim().max(254),
    displayName: z.string().trim().min(2).max(100),
    phone: z.string().trim().min(9).max(20),
    password: z.string().min(12).max(200),
  })
  .strict();
export type ShopOwnerCreateCashierRequest = z.infer<typeof ShopOwnerCreateCashierRequest>;

/** The created, blocked or unblocked cashier (POST /shop/owner/cashiers/:id/block | unblock). */
export const ShopOwnerCashierResponse = z.object({ cashier: AgentCashierView });
export type ShopOwnerCashierResponse = z.infer<typeof ShopOwnerCashierResponse>;

/**
 * GET /shop/desk/dashboard (a cashier: their shop) and GET /shop/owner/dashboard (an agent owner:
 * every shop, or `shopId`): the sales dashboard of a period of Ethiopian days, `from` to `to`
 * inclusive, at most 366 days (owner, 30 Nov 2026). 422 `invalid_period`.
 */
export const ShopDashboardQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  shopId: z.uuid().optional(),
});
export type ShopDashboardQuery = z.infer<typeof ShopDashboardQuery>;

const DashboardCount = z.object({ count: z.number().int(), amount: Santim });

export const ShopDashboardResponse = z.object({
  from: z.string(),
  to: z.string(),
  /** The agent's balance now, the top-up from HQ (null at Nahubet HQ's own shops). */
  agentBalance: Santim.nullable(),
  /** Tickets sold in the period and not cancelled, and the most they can pay. */
  confirmed: z.object({ count: z.number().int(), stake: Santim, potentialWin: Santim }),
  /** Those tickets by their bet's state now. */
  results: z.object({
    won: z.number().int(),
    wonAmount: Santim,
    lost: z.number().int(),
    pending: z.number().int(),
    voided: z.number().int(),
  }),
  /** Winning tickets paid in the period. */
  payouts: DashboardCount,
  /** Winning tickets not paid yet (whenever sold). */
  payable: DashboardCount,
  /** Tickets cancelled in the period (the stake went back). */
  cancellations: DashboardCount,
  /** Players' cash at the desk in the period. */
  cash: z.object({
    deposits: z.number().int(),
    depositAmount: Santim,
    withdrawals: z.number().int(),
    withdrawalAmount: Santim,
  }),
  /** In: stakes, cancelled stakes and deposits; out: payouts, refunds and withdrawals. */
  totals: z.object({ in: Santim, out: Santim, net: Santim }),
});
export type ShopDashboardResponse = z.infer<typeof ShopDashboardResponse>;

/** The most matches one fixture sheet lists (the soonest first). */
export const SHOP_FIXTURE_MAX = 300;

/**
 * GET /shop/desk/fixture (a cashier): the fixture sheet of an Addis Ababa day (owner, 5 Dec 2026,
 * from a competitor's shop app: "Download fixture"), today (the default) up to EVENT_DAY_MAX_AHEAD
 * days ahead. 422 `invalid_day` outside that range.
 */
export const ShopFixtureQuery = z.object({
  day: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
    .refine(isCalendarDate, { message: 'Not a calendar date' })
    .optional(),
});
export type ShopFixtureQuery = z.infer<typeof ShopFixtureQuery>;

export const ShopFixtureMatch = z.object({
  gameId: z.string(),
  startTime: z.string(),
  /** The competition (its slug groups the sheet by league). */
  competitionSlug: z.string(),
  competition: LocalizedNameSchema,
  /** The competition's country or region. */
  category: LocalizedNameSchema,
  home: LocalizedNameSchema,
  away: LocalizedNameSchema,
  /** Odds in milli, one per code of `picks`, in that order; null: the shop cannot sell it now. */
  odds: z.array(z.number().int().nullable()),
});
export type ShopFixtureMatch = z.infer<typeof ShopFixtureMatch>;

/**
 * The football the shop can sell that day (not started, open for betting), soonest first, each
 * match with its Game ID and the odds of every pick code the Sell page's "Game ID pick" box takes,
 * read at `readAt`: the same prices a typed pick resolves to, and only those the shop may sell
 * (its minimum odds). Prices move: a ticket takes the price at sale. At most SHOP_FIXTURE_MAX
 * matches; `truncated` when the day has more.
 */
export const ShopFixtureResponse = z.object({
  day: z.string(),
  readAt: IsoDateTime,
  /** The pick codes, in column order. */
  picks: z.array(z.string()),
  matches: z.array(ShopFixtureMatch),
  truncated: z.boolean(),
});
export type ShopFixtureResponse = z.infer<typeof ShopFixtureResponse>;
