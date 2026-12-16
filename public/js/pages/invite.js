import { api } from '../api.js';
import { el, field, messageBox } from '../dom.js';
import { GENERIC_FAIL, PASSWORD_RULE, panel, weakPasswordMessage } from './signinCommon.js';

export async function render(root, ctx) {
  const token = ctx.params.token;
  const msg = messageBox();
  const pw = el('input', { name: 'password', type: 'password', autocomplete: 'new-password', required: true });
  const pw2 = el('input', { name: 'password2', type: 'password', autocomplete: 'new-password', required: true });
  const save = el('button', { type: 'submit', class: 'primary' }, 'Set password');
  const body = el(
    'form',
    {
      onsubmit: async (ev) => {
        ev.preventDefault();
        msg.hide();
        if ([...pw.value].length < 12) return msg.show(PASSWORD_RULE);
        if (pw.value !== pw2.value) return msg.show('The two passwords are different.');
        save.disabled = true;
        try {
          await api('POST', '/invites/accept', { token, password: pw.value });
          body.replaceChildren(el('p', {}, el('a', { href: '#/login' }, 'Sign in')));
          msg.show('Your password is set. Sign in to continue.', 'notice');
        } catch (e) {
          if (e.status === 410) msg.show('This invitation link has expired or was already used. Ask your admin for a new one.');
          else msg.show(weakPasswordMessage(e) ?? GENERIC_FAIL);
        } finally {
          save.disabled = false;
        }
      },
    },
    field('Password', pw, PASSWORD_RULE),
    field('Repeat password', pw2),
    save,
  );
  root.appendChild(panel('Welcome to VertexLumia', el('p', {}, 'Choose a password for your account.'), msg.node, body));
  pw.focus();
}
