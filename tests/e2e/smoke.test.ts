import { generateSync } from 'otplib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser, Page } from 'playwright';
import { seedSuperAdmin } from '../../src/seedSuperAdmin.js';
import { flushMail, makeTestEnv, type TestEnv } from '../helpers/testApp.js';

// End-to-end smoke test in a real browser (Chromium): the whole phase 1a journey through the screens.
// Skips with a message when Chromium cannot be launched here; CI installs it and runs this test.

let env: TestEnv;
let browser: Browser | null = null;
let base = '';
let skipReason = '';
const problems: string[] = [];
const SA_EMAIL = 'owner@vertexlumia.test';
const ADMIN_EMAIL = 'admin@acme.test';
const PW = 'correct horse battery staple';

beforeAll(async () => {
  try {
    const { chromium } = await import('playwright');
    browser = await chromium.launch(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {});
  } catch (e) {
    skipReason = `Chromium could not be launched (${(e as Error).message.split('\n')[0]}); run "npx playwright install chromium".`;
    console.warn(`e2e smoke test skipped: ${skipReason}`);
    return;
  }
  env = await makeTestEnv();
  env.cfg.superAdminEmail = SA_EMAIL;
  await env.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = env.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
}, 60_000);

afterAll(async () => {
  await browser?.close();
  if (env) await env.close();
});

function watch(page: Page) {
  page.on('console', (m) => {
    // GET /me answers 401 on every signed-out page load; Chromium logs that as a failed resource.
    if (m.type() === 'error' && !/status of 401/.test(m.text())) problems.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
}

async function lastMailTo(to: string): Promise<string> {
  await flushMail(env.mailer);
  const m = [...env.mailer.sent].reverse().find((x) => x.to === to);
  if (!m) throw new Error(`no mail to ${to}`);
  return m.text;
}
const linkIn = (text: string) => new URL(/(https?:\/\/\S+\/invite\/\S+)/.exec(text)![1]!).pathname;
const codeIn = (text: string) => /\b(\d{6})\b/.exec(text)![1]!;
const shot = async (page: Page, name: string) => {
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage: true });
};
const totpNow = (secret: string) => generateSync({ secret, epoch: Math.floor(env.clock.now().getTime() / 1000) });

async function signIn(page: Page, email: string) {
  await page.goto(`${base}/#/login`);
  await page.fill('input[name=email]', email);
  await page.fill('input[name=password]', PW);
  await page.click('button[type=submit]');
}

describe('phase 1a smoke', () => {
  it('super admin sets up, edits a default card, creates a company; its admin uses the board', async (t) => {
    if (!browser) return t.skip(skipReason);
    const page = await browser.newPage();
    watch(page);

    // Super admin: accept the invitation, set up the authenticator from the QR page.
    const saLink = await seedSuperAdmin({ db: env.pools.control, clock: env.clock, config: env.cfg });
    await page.goto(`${base}${new URL(saLink!).pathname}`);
    await page.waitForSelector('input[name=password2]');
    expect(new URL(page.url()).pathname).toBe('/'); // the token moved off the path
    await page.fill('input[name=password]', PW);
    await page.fill('input[name=password2]', PW);
    await page.click('button[type=submit]');
    await page.getByText('Your password is set').waitFor();

    await signIn(page, SA_EMAIL);
    await page.waitForSelector('img.qr');
    await shot(page, 'totp-setup');
    const secret = (await page.textContent('.setup-key'))!.trim();
    await page.fill('input[name=code]', totpNow(secret));
    await page.click('button[type=submit]');
    await page.getByRole('heading', { name: 'Companies' }).waitFor();

    // Edit the first default card.
    await page.click('a[href="#/console/default-cards"]');
    await page.getByText('Every new company starts with these cards').waitFor();
    await page.getByRole('button', { name: 'Edit' }).first().click();
    await page.fill('form.card-form input[name=title]', 'Quote turnaround (edited)');
    await page.click('form.card-form button[type=submit]');
    await page.getByText('Card saved.').waitFor();

    // Create the company.
    await page.click('a[href="#/console/companies"]');
    await page.fill('input[name=name]', 'Acme');
    await page.fill('input[name=adminEmail]', ADMIN_EMAIL);
    await page.getByRole('button', { name: 'Create company' }).click();
    await page.getByText('Company created.').waitFor();
    await page.getByRole('link', { name: 'Acme' }).waitFor();
    await shot(page, 'console-companies');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.waitForSelector('input[name=email]');

    // Company admin: accept, sign in with the emailed code.
    await page.goto(`${base}${linkIn(await lastMailTo(ADMIN_EMAIL))}`);
    await page.fill('input[name=password]', PW);
    await page.fill('input[name=password2]', PW);
    await page.click('button[type=submit]');
    await page.getByText('Your password is set').waitFor();
    await signIn(page, ADMIN_EMAIL);
    await page.waitForSelector('input[name=code]');
    await page.fill('input[name=code]', codeIn(await lastMailTo(ADMIN_EMAIL)));
    await page.click('button[type=submit]');

    // The board has the default set as it was when Acme was created (with the edit).
    await page.waitForSelector('.lane');
    await page.getByText('Quote turnaround (edited)').waitFor();
    expect(await page.locator('.card-tile').count()).toBe(12);
    await shot(page, 'board');
    // No horizontal scrolling: lanes wrap to the page width.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // Add a card, edit it, see the change in its history.
    const lane = page.locator('.lane', { has: page.getByRole('heading', { name: /^Operations/ }) });
    await lane.getByRole('button', { name: '+ Add card' }).click();
    await lane.locator('input[name=title]').fill('Smoke test card');
    await lane.getByRole('button', { name: 'Add card' }).click();
    await page.getByRole('button', { name: /Smoke test card/ }).click();
    await page.fill('.drawer textarea[name=notes]', 'Edited in the smoke test');
    await page.click('.drawer button[type=submit]');
    await page.locator('.drawer').getByText('Saved.').waitFor();
    await page.locator('.drawer').getByRole('button', { name: 'History' }).click();
    await page.locator('.drawer').getByText('Edited in the smoke test').waitFor();
    await page.locator('.drawer').getByText(ADMIN_EMAIL).first().waitFor();
    await shot(page, 'drawer-history');

    // Other views render.
    for (const [href, text] of [
      ['#/table', 'Smoke test card'],
      ['#/summary', '13 cards in total.'],
      ['#/flow', 'Customs release'],
    ] as const) {
      await page.goto(`${base}/${href}`);
      await page.getByText(text).first().waitFor();
      await shot(page, href.slice(2));
    }

    // Connections: every system shows its status; none connected yet is a normal state.
    await page.goto(`${base}/#/connections`);
    await page.locator('[data-kind=operations] .conn-status').getByText('Not connected').waitFor();
    await page.getByText('Other systems').waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.locator('[data-kind=operations] input[name=address]').fill('https://mcp.acme.test/mcp');
    await page.locator('[data-kind=operations] button[type=submit]').click();
    await page.locator('[data-kind=operations] .conn-status').getByText('Waiting for approval').waitFor();
    await page.locator('.nav-connections .health-warn').waitFor();
    await shot(page, 'connections');
    expect(problems).toEqual([]);
  }, 120_000);
});
