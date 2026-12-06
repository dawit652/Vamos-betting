import { randomBytes, randomInt } from 'node:crypto';
import { devices, expect, test, type Browser, type BrowserContext } from '@playwright/test';
import { ADMIN_URL, WEB_URL } from '../support/env';
import { ADULT_DATE_OF_BIRTH, randomPhone } from '../support/phone';
import { loginApi, loginInBrowser, staffApiOf } from '../support/staff';
import { balanceChip, registerAndVerify } from '../support/ui';

/**
 * The shop app's cash withdrawal and shift close (docs/plans/agent-shops.md): a verified player asks
 * for ETB 100 at a shop in the web app and gets a 6-digit code; the cashier of an agent shop types
 * it (a wrong code is refused first), pays, and lands on the receipt. The shift then closes with a
 * count ETB 10 short: the closed summary and the printable shift report show the variance.
 * The agent, shop, cashier and balance are created here, so the spec needs no other spec's data.
 */

const SHOP_URL = (
  process.env.E2E_SHOP_URL ??
  process.env.SHOP_URL ??
  'http://localhost:3002'
).replace(/\/$/, '');

test.use({ actionTimeout: 20_000 });

const phoneDigits = () => `09${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;

function verifiableFayda(): string {
  for (;;) {
    const fin = String(randomInt(100_000_000_000, 1_000_000_000_000));
    if (!fin.endsWith('0000') && !fin.endsWith('9999')) return fin;
  }
}

async function newContext(browser: Browser, baseURL: string): Promise<BrowserContext> {
  return browser.newContext({ ...devices['Pixel 5'], baseURL });
}

test('a cashier pays a withdrawal code in cash, then closes the shift with a variance', async ({
  browser,
  page: playerPage,
}) => {
  await playerPage.context().addCookies([{ name: 'vamos_locale', value: 'en', url: WEB_URL }]);
  const playerPhone = randomPhone();
  await registerAndVerify(playerPage, playerPhone);
  await playerPage.goto('/account/kyc');
  const fin = verifiableFayda();
  await playerPage.locator('#kyc-id').fill(fin);
  await playerPage.locator('#kyc-name').fill('Abebe Kebede');
  await playerPage.locator('#kyc-dob').fill(ADULT_DATE_OF_BIRTH);
  await playerPage.getByRole('button', { name: 'Submit for verification' }).click();
  await expect(
    playerPage.getByText(`Your identity is verified (ID ending in ${fin.slice(-4)}).`),
  ).toBeVisible();

  const staff = await newContext(browser, ADMIN_URL);
  const financeContext = await newContext(browser, ADMIN_URL);
  const counter = await newContext(browser, SHOP_URL);
  const admin = await staff.newPage();
  const shop = await counter.newPage();
  const suffix = randomBytes(4).toString('hex');
  const agentName = `E2E Desk Withdraw ${suffix}`;
  const cashierEmail = `e2e-wd-${suffix}@demo.vamos.test`;
  const givenPassword = `Given-${suffix}-pw!`;
  const ownPassword = `Own-${suffix}-counter-pw!`;
  let agentUrl: string | null = null;
  let paymentsBefore: Record<string, unknown> | null = null;
  let adminApiForCleanup: Awaited<ReturnType<typeof staffApiOf>> | null = null;
  try {
    await loginInBrowser(admin, 'admin');
    // The deposit's wagering rule is turned off for this test (restored in `finally`), so the
    // player may withdraw the cash they just deposited.
    const adminApi = await staffApiOf(staff.request);
    adminApiForCleanup = adminApi;
    paymentsBefore = (
      (await (await adminApi.get('/admin/settings')).json()) as {
        settings: { payments: Record<string, unknown> };
      }
    ).settings.payments;
    expect(
      (
        await adminApi.put('/admin/settings/payments', {
          value: { ...paymentsBefore, wageringMultiplierBps: 0 },
        })
      ).ok(),
    ).toBe(true);

    // The admin adds an agent, a shop and a cashier.
    await admin
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Agents' })
      .click();
    const add = admin.getByRole('form', { name: 'Add an agent' });
    await add.getByLabel('Agent name').fill(agentName);
    await add.getByLabel("Owner's full name").fill('E2E Owner');
    await add.getByLabel("Owner's phone").fill(phoneDigits());
    await add.getByLabel('Commission based on').selectOption('ggr');
    await add.getByLabel('Commission percent').fill('10');
    await add.getByRole('button', { name: 'Add agent' }).click();
    await expect(
      admin.getByRole('heading', { name: new RegExp(`^Agent \\d+ – ${agentName}$`) }),
    ).toBeVisible();
    agentUrl = admin.url();
    const agentId = agentUrl.split('/').pop() ?? '';

    const shopForm = admin.getByRole('form', { name: 'Add a shop' });
    await shopForm.getByLabel('Shop name').fill('E2E Desk Withdraw Shop');
    await shopForm.getByLabel('Address').fill('Bole, Addis Ababa');
    await shopForm.getByRole('button', { name: 'Add shop' }).click();
    await expect(admin.getByRole('button', { name: 'Close shop' })).toBeVisible();

    await admin.getByRole('link', { name: 'Add a cashier' }).click();
    const form = admin.getByRole('form', { name: 'Add a staff account' });
    await form.getByLabel('Email').fill(cashierEmail);
    await form.getByLabel('Name', { exact: true }).fill(`E2E Withdraw ${suffix}`);
    await form.getByLabel('Phone').fill(phoneDigits());
    await form.getByLabel('Password (optional)').fill(givenPassword);
    await form.getByRole('button', { name: 'Add account' }).click();
    const secret = admin.getByTestId('staff-secret');
    await expect(secret.getByText('They are shown only once.')).toBeVisible();
    await secret.getByRole('button', { name: 'Done' }).click();

    // The cashier's device: ask for approval, an admin approves.
    await shop.goto('/register-device');
    const askEmail = shop.getByLabel('Email');
    await expect(async () => {
      await askEmail.fill(cashierEmail);
      await expect(askEmail).toHaveValue(cashierEmail, { timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await shop.getByLabel('Password').fill(givenPassword);
    await shop.getByLabel('Device name').fill(`Desk PC ${suffix}`);
    await shop.getByRole('button', { name: /^Ask for approval/ }).click();
    await expect(shop.getByText(/^Asked\./)).toBeVisible();

    await admin.goto(agentUrl);
    const device = admin.getByTestId('agent-devices').getByRole('row', { name: /Desk PC/ });
    admin.once('dialog', (dialog) => void dialog.accept());
    await device.getByRole('button', { name: 'Approve' }).click();
    await expect(device).toContainText('approved');

    // Sign in and choose an own password.
    await shop.goto('/login');
    const signInEmail = shop.getByLabel('Email');
    await expect(async () => {
      await signInEmail.fill(cashierEmail);
      await expect(signInEmail).toHaveValue(cashierEmail, { timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await shop.getByLabel('Password').fill(givenPassword);
    await shop.getByRole('button', { name: /^Sign in/ }).click();
    await expect(shop).toHaveURL(`${SHOP_URL}/password`);
    await shop.getByLabel('Current password').fill(givenPassword);
    await shop.getByLabel(/^New password ·/).fill(ownPassword);
    await shop.getByLabel('New password again').fill(ownPassword);
    await shop.getByRole('button', { name: /^Save password/ }).click();
    await expect(shop).toHaveURL(`${SHOP_URL}/`);

    // The admin tops the agent up (finance approves: four eyes) and switches player cash on.
    const topup = await adminApi.post(`/admin/agents/${agentId}/topups`, {
      direction: 'in',
      amount: '500000',
      method: 'cash',
    });
    expect(topup.ok()).toBe(true);
    const topupId = ((await topup.json()) as { topup: { id: string } }).topup.id;
    const financeApi = await loginApi(financeContext.request, 'finance');
    expect((await financeApi.post(`/admin/agent-topups/${topupId}/approve`)).ok()).toBe(true);
    expect(
      (await adminApi.post(`/admin/agents/${agentId}/player-cash`, { enabled: true })).ok(),
    ).toBe(true);

    // Open a shift with a float of ETB 500; take a deposit of ETB 300 for the player.
    await shop.reload();
    const open = shop.getByRole('form', { name: 'Open shift' });
    await open.getByLabel('Opening float').fill('500');
    await open.getByRole('button', { name: /^Open shift/ }).click();
    await expect(shop.getByTestId('shift-summary')).toContainText('ETB 500.00');
    const phone = shop.getByTestId('player-phone');
    await expect(async () => {
      await phone.fill(`0${playerPhone.slice(4)}`);
      await expect(phone).toHaveValue(`0${playerPhone.slice(4)}`, { timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await shop.getByTestId('player-lookup').click();
    await expect(shop.getByTestId('player-card')).toContainText(playerPhone);
    await shop.getByTestId('deposit-amount').fill('300');
    await shop.getByTestId('deposit-submit').click();
    await expect(shop.getByTestId('receipt-page')).toBeVisible();
    await shop.getByRole('link', { name: 'Back to the desk' }).click();
    await expect(shop.getByTestId('shift-summary')).toContainText('ETB 300.00');

    // The player asks for ETB 100 at a shop: a withdrawal code.
    await playerPage.goto('/wallet/withdraw');
    await playerPage.getByTestId('cash-code-amount').fill('100');
    await playerPage.getByRole('button', { name: 'Get a withdrawal code' }).click();
    const shown = playerPage.getByTestId('shop-code');
    await expect(shown).toHaveText(/^\d{3} \d{3}$/);
    const code = ((await shown.textContent()) ?? '').replace(/\s/g, '');
    const wrong = code === '000000' ? '111111' : '000000';

    // A wrong code is refused and nothing is shown to pay.
    const codeInput = shop.getByTestId('withdrawal-code-input');
    await codeInput.fill(wrong);
    await shop.getByTestId('withdrawal-code-find').click();
    await expect(shop.getByTestId('withdrawal-code-error')).toBeVisible();
    await expect(shop.getByTestId('withdrawal-code-found')).toHaveCount(0);

    // The right code shows the amount; paying lands on the receipt with the signature line.
    await codeInput.fill(code);
    await shop.getByTestId('withdrawal-code-find').click();
    await expect(shop.getByTestId('withdrawal-code-found')).toContainText('ETB 100.00');
    await shop.evaluate(() => {
      window.print = () => undefined;
    });
    shop.once('dialog', (dialog) => void dialog.accept());
    await shop.getByTestId('withdrawal-code-pay').click();
    await expect(shop.getByTestId('receipt-page')).toBeVisible();
    const receipt = shop.getByTestId('receipt');
    await expect(receipt).toContainText('CASH WITHDRAWAL');
    await expect(receipt).toContainText('ETB 100.00');
    await expect(receipt).toContainText('Player signature');

    // The code was used once: typing it again finds nothing to pay.
    await shop.getByRole('link', { name: 'Back to the desk' }).click();
    await expect(shop.getByTestId('shift-summary')).toContainText('ETB 100.00');
    await shop.getByTestId('withdrawal-code-input').fill(code);
    await shop.getByTestId('withdrawal-code-find').click();
    await expect(shop.getByTestId('withdrawal-code-error')).toBeVisible();
    await expect(shop.getByTestId('withdrawal-code-found')).toHaveCount(0);

    // The player's balance fell by the withdrawal: 300 − 100.
    await playerPage.goto('/wallet');
    await expect(balanceChip(playerPage)).toHaveAttribute('aria-label', 'Balance: ETB 200.00');

    // Close the shift ETB 10 short of the drawer (500 + 300 − 100 = 700).
    await shop.getByLabel(/^Counted cash/).fill('690');
    await shop.getByLabel(/^Note/).fill('E2E short count');
    await shop.getByRole('button', { name: /^Close shift/ }).click();
    const closed = shop.getByTestId('closed-shift');
    await expect(closed).toContainText('ETB 700.00');
    await expect(closed).toContainText('ETB 690.00');
    await expect(closed).toContainText(/Difference: ETB [-−]\s?10\.00/);

    // The printable shift report shows the same figures.
    await shop.getByTestId('shift-report-link').click();
    await expect(shop).toHaveURL(/\/shift\/[0-9a-f-]+\?print=1$/);
    await expect(shop.getByTestId('shift-report-page')).toBeVisible();
    await expect(shop.getByTestId('shift-report-expected')).toHaveText('ETB 700.00');
    await expect(shop.getByTestId('shift-report-variance')).toContainText(/ETB [-−]\s?10\.00/);
    await expect(shop.getByTestId('shift-report')).toContainText('E2E short count');
  } finally {
    // Close the shop again so a second open shop does not stop other specs' cashiers.
    if (agentUrl !== null) {
      try {
        await admin.goto(agentUrl);
        const close = admin.getByRole('button', { name: 'Close shop' });
        await close.waitFor({ timeout: 10_000 });
        admin.once('dialog', (dialog) => void dialog.accept());
        await close.click();
        await expect(admin.getByRole('button', { name: 'Reopen shop' })).toBeVisible();
      } catch {
        // The test already failed; nothing more to clean up.
      }
    }
    if (paymentsBefore !== null && adminApiForCleanup !== null) {
      await adminApiForCleanup.put('/admin/settings/payments', { value: paymentsBefore });
    }
    await counter.close();
    await financeContext.close();
    await staff.close();
  }
});
