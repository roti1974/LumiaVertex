// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetCsrf } from '../../public/js/api.js';
import * as companyUsers from '../../public/js/pages/companyUsers.js';
import * as loginHistory from '../../public/js/pages/loginHistory.js';
import * as aiSettings from '../../public/js/pages/console/aiSettings.js';
import * as companyDetail from '../../public/js/pages/console/companyDetail.js';
import * as defaultCards from '../../public/js/pages/console/defaultCards.js';
import * as dictionaries from '../../public/js/pages/console/dictionaries.js';
import * as defaultLimits from '../../public/js/pages/console/defaultLimits.js';
import { card, ctx, flush, mockFetch, setValue, submit } from './helpers.js';

let root: HTMLElement;
const admin = { email: 'a@acme.test', role: 'company_admin', companyId: 'c', companyName: 'Acme', acting: null, totpEnabled: true };
const buttons = (n: ParentNode, text: string) => [...n.querySelectorAll('button')].filter((b) => b.textContent === text) as HTMLButtonElement[];

beforeEach(() => {
  resetCsrf();
  document.body.innerHTML = '<main id="app"></main>';
  root = document.getElementById('app')!;
  window.confirm = vi.fn(() => true);
});

describe('company users', () => {
  const users = [
    { id: 'u1', email: 'a@acme.test', role: 'company_admin', label: null, lastLoginAt: null },
    { id: 'u2', email: 'b@acme.test', role: 'member', label: null, lastLoginAt: null },
    { id: 's', email: 'support+c@vertexlumia.invalid', role: 'support', label: 'Platform support', lastLoginAt: null },
  ];

  it('the support user and yourself have no action buttons', async () => {
    mockFetch({ 'GET /company/users': { body: { users } } });
    await companyUsers.render(root, ctx({ me: admin }));
    const rows = [...root.querySelectorAll('tbody tr')];
    expect(rows[2]!.textContent).toContain('Platform support');
    expect(rows[2]!.querySelectorAll('button')).toHaveLength(0);
    expect(rows[0]!.querySelectorAll('button')).toHaveLength(0);
    expect(rows[1]!.querySelectorAll('button')).toHaveLength(2);
  });

  it('remove asks for confirmation first', async () => {
    const calls = mockFetch({ 'GET /company/users': { body: { users } }, 'DELETE /company/users/u2': { body: { ok: true } } });
    await companyUsers.render(root, ctx({ me: admin }));
    window.confirm = vi.fn(() => false);
    buttons(root, 'Remove')[0]!.click();
    await flush();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    window.confirm = vi.fn(() => true);
    buttons(root, 'Remove')[0]!.click();
    await flush();
    expect(calls.some((c) => c.method === 'DELETE' && c.path === '/company/users/u2')).toBe(true);
  });

  it('invite sends email and role', async () => {
    const calls = mockFetch({ 'GET /company/users': { body: { users } }, 'POST /company/users/invite': { status: 201, body: { ok: true } } });
    await companyUsers.render(root, ctx({ me: admin }));
    const form = root.querySelector('form')!;
    setValue(form, 'input[name=email]', 'new@acme.test');
    (form.querySelector('select[name=role]') as HTMLSelectElement).value = 'company_admin';
    submit(form);
    await flush();
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ email: 'new@acme.test', role: 'company_admin' });
  });

  it('login history renders 200 rows and labels support rows', async () => {
    const events = Array.from({ length: 200 }, (_, i) => ({
      id: String(i), email: i === 0 ? 'support+c@vertexlumia.invalid' : 'b@acme.test', outcome: i === 0 ? 'login_as_start' : 'code_ok', ip: '1.2.3.4', createdAt: '2026-01-01T00:00:00Z',
    }));
    mockFetch({ 'GET /company/login-history': { body: { events } } });
    await loginHistory.render(root);
    const rows = root.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(200);
    expect(rows[0]!.textContent).toContain('Platform support');
    expect(rows[1]!.textContent).not.toContain('Platform support');
  });
});

describe('console', () => {
  it('the API key field is a password field, emptied after saving, and the key never stays on the page', async () => {
    const calls = mockFetch({
      'GET /console/ai-settings': { body: { apiKeyLast4: null, defaultModel: 'm-1' } },
      'PUT /console/ai-settings/api-key': { body: { apiKeyLast4: 'WXYZ' } },
    });
    await aiSettings.render(root);
    const input = root.querySelector('input[name=apiKey]') as HTMLInputElement;
    expect(input.type).toBe('password');
    input.value = 'sk-secret-key-ABCDWXYZ';
    submit(input.form!);
    await flush();
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ apiKey: 'sk-secret-key-ABCDWXYZ' });
    expect(input.value).toBe('');
    expect(root.textContent).toContain('•••• WXYZ');
    expect(root.innerHTML).not.toContain('sk-secret-key');
  });

  it('Test key sends the typed model and shows the result, success or failure', async () => {
    let answer: unknown = { ok: true, model: 'claude-opus-5-5' };
    const calls = mockFetch({
      'GET /console/ai-settings': { body: { apiKeyLast4: 'WXYZ', defaultModel: 'claude-opus-5-5' } },
      'POST /console/ai-settings/test-key': () => ({ body: answer }),
    });
    await aiSettings.render(root);
    const btn = buttons(root, 'Test key')[0]!;
    btn.click();
    await flush();
    expect(calls.find((c) => c.path.endsWith('/test-key'))!.body).toEqual({ model: 'claude-opus-5-5' });
    expect(root.querySelector('.message')!.textContent).toBe('The key works with claude-opus-5-5.');
    answer = { ok: false, reason: 'no_credit', message: 'The key works, but the Anthropic account has no credit left.' };
    btn.click();
    await flush();
    expect(root.querySelector('.message')!.textContent).toContain('no credit left');
    expect(root.querySelector('.message')!.className).toContain('error');
  });

  it('hides Test key when no key is saved', async () => {
    mockFetch({ 'GET /console/ai-settings': { body: { apiKeyLast4: null, defaultModel: 'm-1' } } });
    await aiSettings.render(root);
    expect(buttons(root, 'Test key')[0]!.hidden).toBe(true);
  });

  it('limits send null for blank fields', async () => {
    const calls = mockFetch({
      'GET /console/default-limits': { body: { tokensPerDay: 100, tokensPerWeek: null, tokensPerMonth: null, maxRowsPerQuery: 5 } },
      'PUT /console/default-limits': { body: { ok: true } },
    });
    await defaultLimits.render(root);
    setValue(root, 'input[name=tokensPerDay]', '');
    setValue(root, 'input[name=tokensPerMonth]', '9000');
    submit(root.querySelector('form')!);
    await flush();
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ tokensPerDay: null, tokensPerWeek: null, tokensPerMonth: 9000, maxRowsPerQuery: 5 });
  });

  const detailRoutes = (loginAs: { status?: number; body?: unknown }) => ({
    'GET /console/companies': { body: { companies: [{ id: 'k1', name: 'Acme', status: 'active', userCount: 1, tokensToday: 0, tokensWeek: 0, tokensMonth: 0 }] } },
    'GET /console/companies/k1/users': { body: { users: [] } },
    'GET /console/companies/k1/limits': { body: { tokensPerDay: null, tokensPerWeek: null, tokensPerMonth: null, maxRowsPerQuery: null } },
    'GET /console/companies/k1/model': { body: { model: null } },
    'POST /console/companies/k1/login-as': loginAs,
  });

  it('log in as sends the authenticator code and opens the board', async () => {
    const calls = mockFetch(detailRoutes({ body: { banner: 'Acting on behalf of Acme', csrfToken: 't' } }));
    const c = ctx({ params: { id: 'k1' } });
    await companyDetail.render(root, c);
    const totp = setValue(root, 'input[name=totp]', '123456');
    submit(totp.form!);
    await flush();
    expect(calls.find((x) => x.path.endsWith('/login-as'))!.body).toEqual({ totp: '123456' });
    expect(c.refreshMe).toHaveBeenCalled();
    expect(c.navigated).toEqual(['#/board']);
  });

  it('log in as to a suspended company explains why', async () => {
    mockFetch(detailRoutes({ status: 409, body: { error: 'company_suspended' } }));
    await companyDetail.render(root, ctx({ params: { id: 'k1' } }));
    const totp = setValue(root, 'input[name=totp]', '123456');
    submit(totp.form!);
    await flush();
    expect(root.querySelector('.message')!.textContent).toBe('This company is suspended.');
  });
});

describe('default cards editor', () => {
  const set = [card({ id: 'd1', title: 'One', position: 1 }), card({ id: 'd2', title: 'Two', position: 2 })];

  it('filters by industry, sub-industry and domain, then opens the selected base skill', async () => {
    const sets = [
      { id: 'general', industry: '', subIndustry: '' },
      { id: 'freight', industry: 'Supply chain', subIndustry: 'Freight forwarding' },
      { id: 'warehouse', industry: 'Supply chain', subIndustry: 'Warehousing' },
    ];
    mockFetch({
      'GET /console/default-cards': { body: { cards: set, sets } },
      'GET /console/default-cards?setId=freight': { body: { cards: [], sets } },
      'GET /console/default-cards?setId=warehouse': { body: { cards: [
        card({ id: 'sales', title: 'Contact leads', domain: 'Sales', investigationGuide: 'Start with open leads.' }),
        card({ id: 'marketing', title: 'Campaign results', domain: 'Marketing' }),
      ], sets } },
    });
    await defaultCards.render(root);
    const [industry, subIndustry, domain] = root.querySelectorAll('select');
    industry!.value = 'Supply chain';
    industry!.dispatchEvent(new Event('change'));
    await flush();
    subIndustry!.value = 'warehouse';
    subIndustry!.dispatchEvent(new Event('change'));
    await flush();
    domain!.value = 'Sales';
    domain!.dispatchEvent(new Event('change'));
    expect(root.textContent).toContain('Contact leads');
    expect(root.textContent).not.toContain('Campaign results');
    buttons(root, 'Edit base skill')[0]!.click();
    expect(root.querySelector('textarea[name=investigationGuide]')).toBe(document.activeElement);
    expect((document.activeElement as HTMLTextAreaElement).value).toBe('Start with open leads.');
  });

  it('shows the warning', async () => {
    mockFetch({ 'GET /console/default-cards': { body: { cards: set } } });
    await defaultCards.render(root);
    expect(root.textContent).toContain(defaultCards.WARNING);
  });

  it('moving a card down sends the reordered ids', async () => {
    const calls = mockFetch({
      'GET /console/default-cards': { body: { cards: set } },
      'PUT /console/default-cards/order': { body: { cards: [set[1], set[0]] } },
    });
    await defaultCards.render(root);
    (root.querySelector('button[aria-label="Move One down"]') as HTMLElement).click();
    await flush();
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ ids: ['d2', 'd1'] });
  });

  it('edit reuses the card form and sends PUT with the edited fields; an empty title blocks saving', async () => {
    const calls = mockFetch({
      'GET /console/default-cards': { body: { cards: set } },
      'PUT /console/default-cards/d1': { body: { card: set[0] } },
    });
    await defaultCards.render(root);
    buttons(root, 'Edit')[0]!.click();
    const form = root.querySelector('form.card-form')!;
    setValue(form, 'input[name=title]', '');
    submit(form);
    await flush();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    expect(form.querySelector('.message')!.textContent).toBe('A card needs a title.');
    setValue(form, 'input[name=title]', 'One edited');
    submit(form);
    await flush();
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.path).toBe('/console/default-cards/d1');
    expect(put.body).toMatchObject({ title: 'One edited', lane: 'Ops', status: 'idea', priority: 'medium' });
    expect(put.body).not.toHaveProperty('id');
    expect(put.body).not.toHaveProperty('position');
  });

  it('preview draws the set as a read-only board', async () => {
    mockFetch({ 'GET /console/default-cards': { body: { cards: set } } });
    await defaultCards.render(root);
    buttons(root, 'Preview as a board')[0]!.click();
    const preview = root.querySelector('.preview')!;
    expect([...preview.querySelectorAll('.card-title')].map((n) => n.textContent)).toEqual(['One', 'Two']);
    expect(preview.querySelector('form')).toBeNull();
  });
});

it('narrows base dictionaries by industry, sub-industry, system and template name', async () => {
  const template = { industry: 'Supply chain', subIndustry: 'Freight forwarding', kind: 'hubspot', name: 'Default',
    dictionary: 'Base freight dictionary', instructions: 'Read freight dates.' };
  mockFetch({ 'GET /console/dictionary-templates': { body: { templates: [
    template,
    { ...template, name: 'Quotes', dictionary: 'Quote-specific dictionary' },
    { ...template, kind: 'salesforce', name: 'Salesforce-specific' },
    { ...template, subIndustry: 'Warehousing', name: 'Warehouse-specific' },
    { ...template, industry: 'Manufacturing', name: 'Manufacturing-specific' },
  ] } } });
  await dictionaries.render(root, ctx());
  const [industry, subIndustry, system, name] = root.querySelectorAll('select');
  expect([...industry!.options].map((option) => option.value)).toEqual(['Supply chain', 'Manufacturing']);
  expect([...subIndustry!.options].map((option) => option.value)).toEqual(['Freight forwarding', 'Warehousing']);
  expect([...system!.options].map((option) => option.value)).toEqual(['hubspot', 'salesforce']);
  expect([...name!.options].map((option) => option.value)).toEqual(['Default', 'Quotes']);
  name!.value = 'Quotes';
  name!.dispatchEvent(new Event('change'));
  expect(root.querySelector('textarea')!.value).toBe('Quote-specific dictionary');
});
