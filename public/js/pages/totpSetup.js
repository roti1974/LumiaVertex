import { api, signIn } from '../api.js';
import { el, field, messageBox } from '../dom.js';
import { codeInput, failMessage, panel } from './signinCommon.js';

/** Turns the server's QR SVG into an <img> source. The SVG is parsed first and refused if it holds anything active. */
export function qrImageSrc(svgText) {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const svg = doc.documentElement;
  if (!svg || svg.nodeName.toLowerCase() !== 'svg') return null;
  if (doc.getElementsByTagName('script').length || doc.getElementsByTagName('foreignObject').length) return null;
  return `data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(svgText)))}`;
}

export function setupKeyFromUri(uri) {
  try {
    return new URL(uri).searchParams.get('secret') || '';
  } catch {
    return '';
  }
}

export async function render(root, ctx) {
  // Two ways in: as the last step of a first sign-in (pending), or from a signed-in session.
  const pending = signIn.step === 'totp_setup' && signIn.pendingId ? signIn.pendingId : null;
  if (!pending && !ctx.me) return ctx.navigate('#/login');

  const msg = messageBox();
  const body = el('div', {});
  root.appendChild(panel('Set up your authenticator app', msg.node, body));

  let setup;
  try {
    setup = await api('POST', '/auth/totp/setup', pending ? { pendingId: pending } : {});
  } catch (e) {
    if (e.status === 409) msg.show('An authenticator app is already set up for this account.', 'notice');
    else if (e.status === 429) msg.show('Too many codes were sent today. Try again tomorrow.');
    else if (pending) {
      msg.show('This sign-in has expired. Please sign in again.');
      body.appendChild(el('a', { href: '#/login' }, 'Sign in'));
    } else msg.show('Could not start the setup. Try again.');
    return;
  }

  const src = qrImageSrc(setup.qrSvg);
  const key = setupKeyFromUri(setup.uri);
  const code = codeInput('code', 'Authenticator code');
  const emailCode = pending ? null : codeInput('emailCode', 'Emailed code');
  const submit = el('button', { type: 'submit', class: 'primary' }, 'Turn on');

  body.append(...[
    el('ol', { class: 'steps' },
      el('li', {}, 'Open an authenticator app (for example Google Authenticator, Microsoft Authenticator or 1Password).'),
      el('li', {}, 'Scan this code, or type the setup key.'),
      el('li', {}, 'Enter the 6-digit code the app shows.'),
    ),
    src ? el('img', { class: 'qr', src, alt: 'QR code for your authenticator app', width: '200', height: '200' }) : null,
    el('p', {}, 'Setup key: ', el('code', { class: 'setup-key' }, key)),
    el(
      'form',
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          msg.hide();
          submit.disabled = true;
          try {
            const payload = pending
              ? { pendingId: pending, code: code.value.trim() }
              : { code: code.value.trim(), emailCode: emailCode.value.trim() };
            await api('POST', '/auth/totp/confirm', payload);
            signIn.pendingId = null;
            signIn.step = null;
            await ctx.refreshMe();
            ctx.navigate(ctx.home());
          } catch (e) {
            msg.show(failMessage(e));
          } finally {
            submit.disabled = false;
          }
        },
      },
      emailCode ? field('Emailed code', emailCode, 'We just emailed you a 6-digit code to confirm it is you.') : null,
      field('Authenticator code', code),
      submit,
    ),
  ].filter(Boolean));
}
