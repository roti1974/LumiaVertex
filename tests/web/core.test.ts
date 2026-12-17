// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, resetCsrf, setUnauthenticatedHandler } from '../../public/js/api.js';
import { el } from '../../public/js/dom.js';
import { renderHeader } from '../../public/js/layout.js';
import { allowed, homeFor, resolve } from '../../public/js/router.js';
import { mockFetch } from './helpers.js';

beforeEach(() => {
  resetCsrf();
  document.body.innerHTML = '';
});

describe('dom', () => {
  it('el() renders strings as literal text', () => {
    const p = el('p', {}, '<b>x</b>', 3, null, false, ['a', 'b']);
    expect(p.textContent).toBe('<b>x</b>3ab');
    expect(p.querySelector('b')).toBeNull();
  });
  it('el() sets attributes and listeners, never HTML', () => {
    const fn = vi.fn();
    const b = el('button', { class: 'x', onclick: fn, disabled: true, title: '"><img>' }, 'go');
    b.removeAttribute('disabled');
    b.click();
    expect(fn).toHaveBeenCalledOnce();
    expect(b.getAttribute('title')).toBe('"><img>');
    expect(b.querySelector('img')).toBeNull();
  });
  it('el() sets a select value after its options exist', () => {
    const s = el('select', { value: 'b' }, el('option', { value: 'a' }, 'A'), el('option', { value: 'b' }, 'B')) as HTMLSelectElement;
    expect(s.value).toBe('b');
  });
});

describe('api', () => {
  it('sends the CSRF token on changes only after a response carried one', async () => {
    const calls = mockFetch({
      'POST /cards': { status: 201, body: { card: {} } },
      'POST /auth/verify': { body: { csrfToken: 'tok-1' } },
      'GET /cards': { body: { cards: [] } },
    });
    await api('POST', '/cards', { title: 'x' });
    expect(calls[0]!.headers['x-csrf-token']).toBeUndefined();
    await api('POST', '/auth/verify', { pendingId: 'p', code: '123456' });
    await api('GET', '/cards');
    await api('POST', '/cards', { title: 'x' });
    expect(calls[2]!.headers['x-csrf-token']).toBeUndefined();
    expect(calls[3]!.headers['x-csrf-token']).toBe('tok-1');
  });

  it('calls the unauthenticated handler on a 401 from a session route, not from /auth/* or /me', async () => {
    const handler = vi.fn();
    setUnauthenticatedHandler(handler);
    mockFetch({
      'GET /cards': { status: 401, body: { error: 'unauthenticated' } },
      'POST /auth/verify': { status: 401, body: { error: 'invalid_credentials' } },
      'GET /me': { status: 401, body: { error: 'unauthenticated' } },
    });
    await expect(api('POST', '/auth/verify', {})).rejects.toMatchObject({ status: 401 });
    await expect(api('GET', '/me')).rejects.toMatchObject({ status: 401 });
    expect(handler).not.toHaveBeenCalled();
    await expect(api('GET', '/cards')).rejects.toMatchObject({ status: 401, error: 'unauthenticated' });
    expect(handler).toHaveBeenCalledOnce();
  });
});

describe('router', () => {
  const member = { email: 'm@x', role: 'member', companyId: 'c1', companyName: 'Acme', acting: null, totpEnabled: true };
  const admin = { ...member, role: 'company_admin' };
  const sa = { email: 's@x', role: 'super_admin', companyId: null, companyName: null, acting: null, totpEnabled: true };
  const acting = { ...admin, acting: { superAdminEmail: 's@x' } };

  it('resolves routes with params and query', () => {
    expect(resolve('#/invite/abc')).toMatchObject({ route: { path: '/invite/:token' }, params: { token: 'abc' } });
    expect(resolve('#/login?expired=1')).toMatchObject({ query: { expired: '1' } });
    expect(resolve('#/console/companies/xyz')).toMatchObject({ params: { id: 'xyz' } });
    expect(resolve('#/nope')).toBeNull();
  });

  it('sends each role to its home and guards pages', () => {
    expect(homeFor(null)).toBe('#/login');
    expect(homeFor(sa)).toBe('#/console/companies');
    expect(homeFor(member)).toBe('#/board');
    expect(homeFor(acting)).toBe('#/board');
    const r = (h: string) => resolve(h)!.route;
    expect(allowed(r('#/console/companies'), acting)).toBe(false);
    expect(allowed(r('#/console/companies'), sa)).toBe(true);
    expect(allowed(r('#/board'), sa)).toBe(false);
    expect(allowed(r('#/users'), member)).toBe(false);
    expect(allowed(r('#/users'), admin)).toBe(true);
    expect(allowed(r('#/board'), null)).toBe(false);
  });
});

describe('header', () => {
  const header = () => document.createElement('header');
  const texts = (h: HTMLElement) => [...h.querySelectorAll('a, span, button, strong')].map((n) => n.textContent);

  it('shows the acting banner and no console menu during log in as', () => {
    const h = renderHeader(header(), {
      email: 'support+1@vertexlumia.invalid', role: 'company_admin', companyId: 'c', companyName: 'Acme', acting: { superAdminEmail: 's@x' }, totpEnabled: false,
    });
    expect(h.querySelector('.acting-banner')!.textContent).toContain('Acting on behalf of Acme');
    expect(h.querySelector('.acting-banner button')!.textContent).toBe('Return to Super Admin');
    expect(texts(h)).not.toContain('Companies');
    expect(texts(h)).not.toContain('Default cards');
    expect(texts(h)).not.toContain('Set up authenticator');
  });

  it('a member sees the board but no users or console links', () => {
    const h = renderHeader(header(), { email: 'm@x', role: 'member', companyId: 'c', companyName: 'Acme', acting: null, totpEnabled: true });
    expect(texts(h)).toContain('Board');
    expect(texts(h)).not.toContain('Users');
    expect(texts(h)).not.toContain('Companies');
    const playChat = [...h.querySelectorAll('.nav-link')].find((n) => n.textContent === 'Play & Chat')!;
    expect(playChat.getAttribute('href')).toBe('#/board');
    expect(h.querySelector('.nav-link.disabled')!.textContent).toBe('Auto-discovery');
  });

  it('a company admin sees Users and Login history', () => {
    const h = renderHeader(header(), { email: 'a@x', role: 'company_admin', companyId: 'c', companyName: 'Acme', acting: null, totpEnabled: true });
    expect(texts(h)).toEqual(expect.arrayContaining(['Users', 'Login history']));
  });

  it('the super admin sees the console menu', () => {
    const h = renderHeader(header(), { email: 's@x', role: 'super_admin', companyId: null, companyName: null, acting: null, totpEnabled: true });
    expect(texts(h)).toEqual(expect.arrayContaining(['Companies', 'Default cards', 'AI settings', 'Default limits']));
    expect(texts(h)).not.toContain('Board');
  });
});
