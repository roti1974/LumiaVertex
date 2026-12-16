import { api } from '../api.js';
import { el, field, messageBox } from '../dom.js';
import { PASSWORD_RULE, codeInput, failMessage, panel, weakPasswordMessage } from './signinCommon.js';

export async function render(root) {
  const msg = messageBox();
  const body = el('div', {});
  root.appendChild(panel('Reset your password', msg.node, body));

  const email = el('input', { name: 'email', type: 'email', autocomplete: 'username', required: true });
  const send = el('button', { type: 'submit', class: 'primary' }, 'Email me a code');
  body.appendChild(
    el(
      'form',
      {
        onsubmit: async (ev) => {
          ev.preventDefault();
          msg.hide();
          send.disabled = true;
          try {
            await api('POST', '/auth/reset/start', { email: email.value.trim() });
            showFinish(email.value.trim());
          } catch (e) {
            msg.show(failMessage(e));
            send.disabled = false;
          }
        },
      },
      field('Email', email),
      send,
    ),
    el('p', { class: 'aside' }, el('a', { href: '#/login' }, 'Back to sign in')),
  );

  function showFinish(addr) {
    body.replaceChildren();
    msg.show('If that address has an account, we sent it a 6-digit code.', 'notice');
    const code = codeInput('code', 'Emailed code');
    const pw = el('input', { name: 'newPassword', type: 'password', autocomplete: 'new-password', required: true });
    const totp = el('input', { name: 'totp', inputmode: 'numeric', pattern: '[0-9]{6}', maxlength: '6', 'aria-label': 'Authenticator code' });
    const save = el('button', { type: 'submit', class: 'primary' }, 'Change password');
    body.appendChild(
      el(
        'form',
        {
          onsubmit: async (ev) => {
            ev.preventDefault();
            msg.hide();
            if ([...pw.value].length < 12) return msg.show(PASSWORD_RULE);
            save.disabled = true;
            try {
              const payload = { email: addr, code: code.value.trim(), newPassword: pw.value };
              if (totp.value.trim()) payload.totp = totp.value.trim();
              await api('POST', '/auth/reset/finish', payload);
              body.replaceChildren(el('p', {}, el('a', { href: '#/login' }, 'Sign in with your new password')));
              msg.show('Your password has been changed and your other sessions were signed out.', 'notice');
            } catch (e) {
              msg.show(weakPasswordMessage(e) ?? failMessage(e));
            } finally {
              save.disabled = false;
            }
          },
        },
        field('Emailed code', code),
        field('New password', pw, PASSWORD_RULE),
        field('Authenticator code', totp, 'Only if you use an authenticator app.'),
        save,
      ),
    );
    code.focus();
  }
}
