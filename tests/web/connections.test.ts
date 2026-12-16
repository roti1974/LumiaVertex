// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetCsrf } from '../../public/js/api.js';
import { connectionHealth, renderHeader, showConnectionHealth } from '../../public/js/layout.js';
import * as connections from '../../public/js/pages/connections.js';
import * as approvals from '../../public/js/pages/console/approvals.js';
import { ctx, flush, mockFetch, setValue, submit } from './helpers.js';

let root: HTMLElement;
const admin = { email: 'a@acme.test', role: 'company_admin', companyId: 'c', companyName: 'Acme', acting: null, totpEnabled: true };
const buttons = (n: ParentNode, text: string) => [...n.querySelectorAll('button')].filter((b) => b.textContent === text) as HTMLButtonElement[];
const recent = () => new Date().toISOString();

const base = (kind: string, over: Record<string, unknown> = {}) => ({
  kind,
  status: 'not_connected',
  address: null,
  accountLabel: null,
  secretLast4: null,
  approvalNote: null,
  tools: [],
  budget: { perMinute: 60, perDay: 5000, usedToday: 0 },
  lastTest: null,
  updatedAt: null,
  ...over,
});
const list = (over: Record<string, Record<string, unknown>> = {}, canEdit = true) => ({
  connections: ['hubspot', 'salesforce', 'operations'].map((k) => base(k, over[k])),
  salesforceAvailable: true,
  canEdit,
});
const noProfile = { body: { profile: null, builtAt: null } };
const noMasks = { body: { objects: [] } };

beforeEach(() => {
  resetCsrf();
  document.body.innerHTML = '<main id="app"></main>';
  root = document.getElementById('app')!;
  window.confirm = vi.fn(() => true);
});

describe('connections page', () => {
  it('shows the exact server callback and keeps the HubSpot token as an alternative', async () => {
    const callback = 'https://vertex.example/connections/hubspot/callback';
    mockFetch({ 'GET /connections': { body: {
      ...list(), salesforceAvailable: false, oauthCallbacks: {
        hubspot: callback, salesforce: 'https://vertex.example/connections/salesforce/callback',
      },
    } } });
    await connections.render(root, ctx({ me: admin }));
    const hubspot = root.querySelector('[data-kind=hubspot]')!;
    expect(hubspot.querySelector<HTMLInputElement>('.conn-callback input')!.value).toBe(callback);
    expect(buttons(hubspot, 'Copy callback URL')).toHaveLength(1);
    expect(hubspot.querySelector('input[name=token]')!.closest('details')!.open).toBe(false);
    expect(buttons(root, 'Connect with Salesforce')).toHaveLength(0);
    expect(root.querySelector('[data-kind=salesforce]')!.textContent).toContain('Set up Salesforce sign-in');
  });

  it('launches configured sign-in or reauthorization with one click', async () => {
    const calls = mockFetch({
      'GET /connections': { body: { ...list({ salesforce: { status: 'connected', lastTest: { at: recent() } } }), hubspotOAuthAvailable: true } },
      'GET /connections/salesforce/profile': noProfile,
      'GET /connections/salesforce/masks': noMasks,
      'POST /connections/hubspot/start': { body: { url: '#hubspot-sign-in' } },
      'POST /connections/salesforce/start': { body: { url: '#salesforce-sign-in' } },
    });
    await connections.render(root, ctx({ me: admin }));
    buttons(root, 'Connect with HubSpot')[0]!.click();
    await flush();
    expect(location.hash).toBe('#hubspot-sign-in');
    buttons(root, 'Reconnect Salesforce')[0]!.click();
    await flush();
    expect(location.hash).toBe('#salesforce-sign-in');
    expect(calls.filter((call) => call.method === 'POST').map((call) => call.path)).toEqual([
      '/connections/hubspot/start', '/connections/salesforce/start',
    ]);
  });

  it('shows every system with its status, and Other greyed out; zero connections is fine', async () => {
    mockFetch({ 'GET /connections': { body: list() } });
    await connections.render(root, ctx({ me: admin }));
    const cards = [...root.querySelectorAll('.conn-card')];
    expect(cards.map((c) => c.querySelector('h2')!.textContent)).toEqual(['HubSpot', 'Salesforce', 'Operations system', 'Other systems']);
    expect(cards.slice(0, 3).every((c) => c.querySelector('.conn-status')!.textContent === 'Not connected')).toBe(true);
    expect(cards[3]!.getAttribute('aria-disabled')).toBe('true');
    expect(buttons(root, 'Connect')).toHaveLength(1);
    expect(buttons(root, 'Connect with Salesforce')).toHaveLength(1);
  });

  it('connects HubSpot: saves the token, clears the field, then checks it', async () => {
    let saved = false;
    const calls = mockFetch({
      'GET /connections': () => ({ body: saved ? list({ hubspot: { status: 'connected', secretLast4: '9876', lastTest: { at: recent(), ok: true, message: 'Connected.' } } }) : list() }),
      'PUT /connections/hubspot': () => {
        saved = true;
        return { body: { ok: true } };
      },
      'POST /connections/hubspot/test': { body: { ok: true, message: 'Connected.' } },
      'GET /connections/hubspot/profile': noProfile,
      'GET /connections/hubspot/masks': noMasks,
    });
    await connections.render(root, ctx({ me: admin }));
    const form = root.querySelector('[data-kind=hubspot] form') as HTMLFormElement;
    setValue(form, 'input[name=token]', 'pat-SECRET-9876');
    submit(form);
    await flush(10);
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ token: 'pat-SECRET-9876' });
    expect(calls.some((c) => c.path === '/connections/hubspot/test')).toBe(true);
    expect(root.textContent).not.toContain('pat-SECRET');
    const card = root.querySelector('[data-kind=hubspot]')!;
    expect(card.querySelector('.conn-status')!.textContent).toBe('Connected');
    expect(card.textContent).toContain('•••• 9876');
    expect(buttons(card, 'Check now')).toHaveLength(1);
    expect(buttons(card, 'Reconnect')).toHaveLength(1);
    expect(buttons(card, 'Remove')).toHaveLength(1);
  });

  it('reconnect shows the setup form again; remove asks first', async () => {
    const calls = mockFetch({
      'GET /connections': { body: list({ hubspot: { status: 'error', secretLast4: '1111', lastTest: { at: recent(), ok: false, message: 'The system did not accept the credentials.' } } }) },
      'DELETE /connections/hubspot': { body: { ok: true } },
      'GET /connections/hubspot/profile': noProfile,
      'GET /connections/hubspot/masks': noMasks,
    });
    await connections.render(root, ctx({ me: admin }));
    const card = () => root.querySelector('[data-kind=hubspot]')!;
    expect(card().querySelector('.conn-status')!.textContent).toBe('Problem');
    expect(card().textContent).toContain('did not accept');
    expect(card().querySelector('form input[name=token]')).toBeNull();
    buttons(card(), 'Reconnect')[0]!.click();
    expect(card().querySelector('form input[name=token]')).not.toBeNull();

    window.confirm = vi.fn(() => false);
    buttons(card(), 'Remove')[0]!.click();
    await flush();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    window.confirm = vi.fn(() => true);
    buttons(card(), 'Remove')[0]!.click();
    await flush();
    expect(calls.some((c) => c.method === 'DELETE' && c.path === '/connections/hubspot')).toBe(true);
  });

  it('checks connections again on open when the last check is old', async () => {
    const old = new Date(Date.now() - 60 * 60_000).toISOString();
    const calls = mockFetch({
      'GET /connections': { body: list({ hubspot: { status: 'connected', secretLast4: '1', lastTest: { at: old, ok: true, message: 'Connected.' } }, operations: { status: 'pending_approval', address: 'https://mcp.acme.test/' } }) },
      'POST /connections/hubspot/test': { body: { ok: true, message: 'Connected.' } },
      'GET /connections/hubspot/profile': noProfile,
      'GET /connections/hubspot/masks': noMasks,
      'GET /connections/operations/profile': noProfile,
      'GET /connections/operations/masks': noMasks,
    });
    await connections.render(root, ctx({ me: admin }));
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.path)).toEqual(['/connections/hubspot/test']);
    expect(root.querySelector('[data-kind=operations] .conn-status')!.textContent).toBe('Waiting for approval');
  });

  it('members see status but no buttons that change anything, and no automatic checks', async () => {
    const calls = mockFetch({
      'GET /connections': { body: list({ hubspot: { status: 'connected', secretLast4: '1', lastTest: null } }, false) },
      'GET /connections/hubspot/profile': noProfile,
      'GET /connections/hubspot/masks': noMasks,
    });
    await connections.render(root, ctx({ me: { ...admin, role: 'member' } }));
    expect(root.querySelector('[data-kind=hubspot] .conn-status')!.textContent).toBe('Connected');
    expect(buttons(root, 'Remove')).toHaveLength(0);
    expect(buttons(root, 'Connect')).toHaveLength(0);
    expect(root.querySelectorAll('form')).toHaveLength(1); // the budget form, disabled
    expect((root.querySelector('form input') as HTMLInputElement).disabled).toBe(true);
    expect(calls.some((c) => c.method !== 'GET')).toBe(false);
  });

  it('finishes a Salesforce sign-in on return, then checks it', async () => {
    history.replaceState(null, '', '#/connections?salesforce=finish&state=s1');
    const calls = mockFetch({
      'GET /connections': { body: list() },
      'POST /connections/salesforce/finish': { body: { ok: true } },
      'POST /connections/salesforce/test': { body: { ok: true } },
    });
    await connections.render(root, ctx({ me: admin, query: { salesforce: 'finish', state: 's1' } }));
    expect(calls.filter((c) => c.method === 'POST').map((c) => [c.path, c.body])).toEqual([
      ['/connections/salesforce/finish', { state: 's1' }],
      ['/connections/salesforce/test', {}],
    ]);
    expect(location.hash).toBe('#/connections');
    expect(root.querySelector('.message')!.textContent).toBe('Salesforce connected.');
  });

  it('shows masking per field and saves only the changes', async () => {
    const calls = mockFetch({
      'GET /connections': { body: list({ hubspot: { status: 'connected', secretLast4: '1', lastTest: { at: recent(), ok: true, message: 'Connected.' } } }) },
      'GET /connections/hubspot/profile': { body: { builtAt: recent(), profile: { objects: [{ name: 'contacts', label: 'Contacts', count: 9, sampled: 9, fields: [{ name: 'email', fill: 0.5 }, { name: 'notes', fill: 0 }] }] } } },
      'GET /connections/hubspot/masks': { body: { objects: [{ name: 'contacts', label: 'Contacts', fields: [
        { name: 'email', label: 'Email', type: 'text', freeText: false, defaultMode: 'masked', mode: 'masked' },
        { name: 'notes', label: 'Notes', type: 'textarea', freeText: true, defaultMode: 'excluded', mode: 'excluded' },
      ] }] } },
      'PUT /connections/hubspot/masks': { body: { ok: true } },
    });
    await connections.render(root, ctx({ me: admin }));
    await flush();
    const selects = [...root.querySelectorAll('.profile-object select')] as HTMLSelectElement[];
    expect(selects.map((s) => s.value)).toEqual(['masked', 'excluded']);
    expect(root.textContent).toContain('50%');
    selects[1]!.value = 'unmasked';
    buttons(root, 'Save Contacts masking')[0]!.click();
    await flush();
    expect(window.confirm).toHaveBeenCalled();
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ changes: [{ object: 'contacts', field: 'notes', mode: 'unmasked' }] });
  });
});

describe('header connection status', () => {
  it('summarises health', () => {
    expect(connectionHealth([base('hubspot')])).toEqual({ cls: 'health-none', text: 'No systems connected' });
    expect(connectionHealth([base('hubspot', { status: 'connected' }), base('salesforce', { status: 'error' })])).toEqual({ cls: 'health-warn', text: '1 connected, 1 needs attention' });
    expect(connectionHealth([base('hubspot', { status: 'connected' })])).toEqual({ cls: 'health-ok', text: '1 connected' });
  });

  it('shows a Connections link with a status dot for company users', () => {
    const h = renderHeader(document.createElement('header'), admin);
    const link = h.querySelector('.nav-connections')!;
    expect(link.getAttribute('href')).toBe('#/connections');
    showConnectionHealth(h, [base('hubspot', { status: 'connected' })]);
    expect(link.querySelector('.health-dot')!.className).toBe('health-dot health-ok');
    expect(link.getAttribute('title')).toBe('Connections: 1 connected');
  });
});

describe('console approvals', () => {
  it('lists requests and approves with a note', async () => {
    const calls = mockFetch({
      'GET /console/approvals': { body: { approvals: [{ id: 'a1', companyName: 'Acme', address: 'https://mcp.acme.test/', status: 'pending', requestedAt: recent(), requestedBy: 'a@acme.test', note: null }] } },
      'POST /console/approvals/a1/approve': { body: { ok: true } },
    });
    await approvals.render(root);
    expect(root.querySelector('tbody')!.textContent).toContain('https://mcp.acme.test/');
    (root.querySelector('input[aria-label=Note]') as HTMLInputElement).value = 'checked';
    buttons(root, 'Approve')[0]!.click();
    await flush();
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ path: '/console/approvals/a1/approve', body: { note: 'checked' } });
  });
});
