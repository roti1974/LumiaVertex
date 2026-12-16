import { api, signIn } from '../api.js';
import { el, field, messageBox } from '../dom.js';
import { codeInput, failMessage, panel } from './signinCommon.js';

/** Shared by the emailed-code and authenticator-code screens: both finish sign-in through /auth/verify. */
export function verifyScreen(root, ctx, { title, label, hint }) {
  if (!signIn.pendingId) return ctx.navigate('#/login');
  const msg = messageBox();
  const code = codeInput('code', label);
  const submit = el('button', { type: 'submit', class: 'primary' }, 'Sign in');
  const form = el(
    'form',
    {
      onsubmit: async (ev) => {
        ev.preventDefault();
        msg.hide();
        submit.disabled = true;
        try {
          await api('POST', '/auth/verify', { pendingId: signIn.pendingId, code: code.value.trim() });
          signIn.pendingId = null;
          await ctx.refreshMe();
          ctx.navigate(ctx.home());
        } catch (e) {
          code.value = '';
          msg.show(failMessage(e));
        } finally {
          submit.disabled = false;
        }
      },
    },
    field(label, code, hint),
    submit,
  );
  root.appendChild(panel(title, msg.node, form, el('p', { class: 'aside' }, el('a', { href: '#/login' }, 'Start again'))));
  code.focus();
}

export async function render(root, ctx) {
  verifyScreen(root, ctx, {
    title: 'Check your email',
    label: 'Emailed code',
    hint: 'We sent a 6-digit code to your email. It works once and expires in 10 minutes.',
  });
}
