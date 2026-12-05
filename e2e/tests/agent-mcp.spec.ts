import { expect, test } from '@playwright/test';
import { ADMIN_URL, API_URL } from '../support/env';
import { loginInBrowser } from '../support/staff';

/**
 * AI agent access (owner, 1 Dec 2026): the admin makes a key in Back office → AI agent access,
 * shown once; an MCP client (here a plain HTTP client, as Claude Code is) initializes, lists the
 * key's tools and reads the time and a back-office figure through POST /agent/mcp; revoked, the
 * key stops at once.
 */

test.use({ baseURL: ADMIN_URL });

test('an admin makes an AI agent key, an MCP client reads with it, the admin revokes it', async ({
  page,
  request,
}) => {
  await loginInBrowser(page, 'admin');
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'AI agent access' })
    .click();
  // The button never sits greyed out: pressed without a name, it says what is missing.
  await page.getByTestId('agent-key-create').click();
  await expect(page.getByText('Type a name first')).toBeVisible();
  const name = `E2E agent ${Date.now()}`;
  await page.getByTestId('agent-key-name').fill(name);
  await page.getByTestId('agent-key-scope-admin').check();
  await page.getByTestId('agent-key-days').fill('7');
  await page.getByTestId('agent-key-create').click();
  const keyField = page.getByTestId('agent-key-value');
  await expect(keyField).toHaveValue(/^nhb_agent_[A-Za-z0-9_-]{43}$/);
  const key = await keyField.inputValue();
  await expect(page.getByTestId('agent-key-command')).toContainText(
    `--header "Authorization: Bearer ${key}"`,
  );
  const row = page.getByTestId('agent-keys').getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText('Site, Back office');
  await expect(row).toContainText('active');
  // Hidden again, the page never shows the key.
  await page.getByTestId('agent-key-done').click();
  await expect(page.getByTestId('agent-key-value')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(key);

  const rpc = (body: unknown) =>
    request.post(`${API_URL}/agent/mcp`, {
      headers: {
        authorization: `Bearer ${key}`,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      data: body,
    });
  const init = await rpc({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'e2e', version: '1' },
    },
  });
  expect(init.status()).toBe(200);
  expect((await init.json()).result.serverInfo.name).toBe('nahubet');
  const listed = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const tools = ((await listed.json()).result.tools as Array<{ name: string }>).map((t) => t.name);
  expect(tools).toContain('admin_owner_report');
  expect(tools).not.toContain('shop_dashboard');
  const about = await rpc({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'about', arguments: {} },
  });
  expect((await about.json()).result.structuredContent.key).toEqual({
    name,
    scopes: ['site', 'admin'],
  });
  const report = await rpc({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'admin_owner_report', arguments: { period: 'day' } },
  });
  const figures = (await report.json()).result.structuredContent.figures;
  expect(figures.totalGgr).toMatch(/^-?\d+\.\d{2}$/);

  page.on('dialog', (dialog) => void dialog.accept());
  await row.getByRole('button', { name: 'Revoke' }).click();
  await expect(row).toContainText('revoked');
  expect((await rpc({ jsonrpc: '2.0', id: 5, method: 'ping' })).status()).toBe(401);
});
