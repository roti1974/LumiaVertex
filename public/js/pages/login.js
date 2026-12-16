import { api, signIn } from '../api.js';
import { el, field, messageBox } from '../dom.js';
import { failMessage, panel, routeForStep } from './signinCommon.js';

export async function render(root, ctx) {
  const msg = messageBox();
  if (ctx.query.expired) msg.show('Your session ended. Please sign in again.', 'notice');
  const email = el('input', { name: 'email', type: 'email', autocomplete: 'username', required: true });
  const password = el('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true });
  const submit = el('button', { type: 'submit', class: 'primary' }, 'Continue');

  const form = el(
    'form',
    {
      onsubmit: async (ev) => {
        ev.preventDefault();
        msg.hide();
        submit.disabled = true;
        try {
          const r = await api('POST', '/auth/login', { email: email.value.trim(), password: password.value });
          signIn.pendingId = r.pendingId;
          signIn.step = r.step;
          password.value = '';
          ctx.navigate(routeForStep(r.step));
        } catch (e) {
          msg.show(failMessage(e));
        } finally {
          submit.disabled = false;
        }
      },
    },
    field('Email', email),
    field('Password', password),
    submit,
  );

  root.appendChild(
    panel('Sign in to VertexLumia', msg.node, form, el('p', { class: 'aside' }, el('a', { href: '#/reset' }, 'Forgot your password?'))),
  );
  email.focus();
}
