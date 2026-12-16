// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrf, signIn } from '../../public/js/api.js';
import * as code from '../../public/js/pages/code.js';
import * as invite from '../../public/js/pages/invite.js';
import * as login from '../../public/js/pages/login.js';
import * as totpSetup from '../../public/js/pages/totpSetup.js';
import { GENERIC_FAIL, PASSWORD_RULE } from '../../public/js/pages/signinCommon.js';
import { ctx, flush, mockFetch, setValue, submit } from './helpers.js';

let root: HTMLElement;
beforeEach(() => {
  resetCsrf();
  signIn.pendingId = null;
  signIn.step = null;
  document.body.innerHTML = '<main id="app"></main>';
  root = document.getElementById('app')!;
});

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h1v1H0z"/></svg>';

describe('login', () => {
  it('goes to the code screen when the server asks for an emailed code', async () => {
    const calls = mockFetch({ 'POST /auth/login': { body: { step: 'code', pendingId: 'p1' } } });
    const c = ctx();
    await login.render(root, c);
    setValue(root, 'input[name=email]', ' a@acme.test ');
    setValue(root, 'input[name=password]', 'pw');
    submit(root.querySelector('form')!);
    await flush();
    expect(calls[0]!.body).toEqual({ email: 'a@acme.test', password: 'pw' });
    expect(signIn.pendingId).toBe('p1');
    expect(c.navigated).toEqual(['#/code']);
  });

  it('routes authenticator steps', async () => {
    mockFetch({ 'POST /auth/login': { body: { step: 'totp_setup', pendingId: 'p2' } } });
    const c = ctx();
    await login.render(root, c);
    submit(root.querySelector('form')!);
    await flush();
    expect(c.navigated).toEqual(['#/totp-setup']);
  });

  it('shows the session-ended message', async () => {
    await login.render(root, ctx({ query: { expired: '1' } }));
    expect(root.textContent).toContain('Your session ended. Please sign in again.');
  });
});

describe('code', () => {
  it('a wrong code shows the generic message', async () => {
    signIn.pendingId = 'p1';
    mockFetch({ 'POST /auth/verify': { status: 401, body: { error: 'invalid_credentials' } } });
    const c = ctx();
    await code.render(root, c);
    setValue(root, 'input[name=code]', '123456');
    submit(root.querySelector('form')!);
    await flush();
    expect(root.querySelector('.message')!.textContent).toBe(GENERIC_FAIL);
    expect(c.navigated).toEqual([]);
  });

  it('a right code refreshes the session and goes home', async () => {
    signIn.pendingId = 'p1';
    mockFetch({ 'POST /auth/verify': { body: { csrfToken: 't' } } });
    const c = ctx();
    await code.render(root, c);
    setValue(root, 'input[name=code]', '123456');
    submit(root.querySelector('form')!);
    await flush();
    expect(c.refreshMe).toHaveBeenCalled();
    expect(c.navigated).toEqual(['#/board']);
    expect(signIn.pendingId).toBeNull();
  });

  it('without a pending sign-in goes back to login', async () => {
    const c = ctx();
    await code.render(root, c);
    expect(c.navigated).toEqual(['#/login']);
  });
});

describe('authenticator setup', () => {
  it('shows the QR code as an image and the setup key', async () => {
    signIn.pendingId = 'p3';
    signIn.step = 'totp_setup';
    const calls = mockFetch({
      'POST /auth/totp/setup': { body: { uri: 'otpauth://totp/VertexLumia:a%40x?secret=ABCDEF234567&issuer=VertexLumia', qrSvg: SVG } },
      'POST /auth/totp/confirm': { body: { csrfToken: 't' } },
    });
    const c = ctx();
    await totpSetup.render(root, c);
    await flush();
    expect(calls[0]!.body).toEqual({ pendingId: 'p3' });
    const img = root.querySelector('img.qr')!;
    expect(img.getAttribute('src')!.startsWith('data:image/svg+xml;base64,')).toBe(true);
    expect(root.querySelector('svg')).toBeNull();
    expect(root.querySelector('.setup-key')!.textContent).toBe('ABCDEF234567');
    expect(root.querySelector('input[name=emailCode]')).toBeNull();
    setValue(root, 'input[name=code]', '654321');
    submit(root.querySelector('form')!);
    await flush();
    expect(calls[1]!.body).toEqual({ pendingId: 'p3', code: '654321' });
    expect(c.navigated).toEqual(['#/board']);
  });

  it('refuses an SVG with a script in it', () => {
    expect(totpSetup.qrImageSrc('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')).toBeNull();
    expect(totpSetup.qrImageSrc(SVG)).toMatch(/^data:image\/svg\+xml;base64,/);
  });

  it('from a signed-in session also asks for the emailed code', async () => {
    const calls = mockFetch({
      'POST /auth/totp/setup': { body: { uri: 'otpauth://totp/x?secret=KEY', qrSvg: SVG } },
      'POST /auth/totp/confirm': { body: { ok: true } },
    });
    await totpSetup.render(root, ctx({ me: { email: 'a@x', role: 'member' } }));
    await flush();
    setValue(root, 'input[name=emailCode]', '111111');
    setValue(root, 'input[name=code]', '222222');
    submit(root.querySelector('form')!);
    await flush();
    expect(calls[0]!.body).toEqual({});
    expect(calls[1]!.body).toEqual({ code: '222222', emailCode: '111111' });
  });
});

describe('invite', () => {
  it('blocks a short password with the rule and sends nothing', async () => {
    const calls = mockFetch({});
    await invite.render(root, ctx({ params: { token: 'tok' } }));
    setValue(root, 'input[name=password]', '12345678901');
    setValue(root, 'input[name=password2]', '12345678901');
    submit(root.querySelector('form')!);
    await flush();
    expect(root.querySelector('.message')!.textContent).toBe(PASSWORD_RULE);
    expect(calls).toHaveLength(0);
  });

  it('accepts with a good password and explains an expired link', async () => {
    let status = 200;
    const calls = mockFetch({ 'POST /invites/accept': () => ({ status, body: status === 200 ? { ok: true } : { error: 'invite_invalid' } }) });
    await invite.render(root, ctx({ params: { token: 'tok' } }));
    setValue(root, 'input[name=password]', 'a long enough passphrase');
    setValue(root, 'input[name=password2]', 'a long enough passphrase');
    status = 410;
    submit(root.querySelector('form')!);
    await flush();
    expect(calls[0]!.body).toEqual({ token: 'tok', password: 'a long enough passphrase' });
    expect(root.querySelector('.message')!.textContent).toContain('expired or was already used');
    status = 200;
    submit(root.querySelector('form')!);
    await flush();
    expect(root.textContent).toContain('Your password is set');
  });
});
