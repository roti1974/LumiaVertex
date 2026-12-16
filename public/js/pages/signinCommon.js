import { el } from '../dom.js';

export const GENERIC_FAIL = "Those details didn't work. Check them and try again.";
export const TOO_MANY = 'Too many attempts. Wait a minute and try again.';
export const PASSWORD_RULE = 'At least 12 characters. Common passwords are not accepted.';

export function failMessage(e) {
  if (e && e.status === 429) return TOO_MANY;
  return GENERIC_FAIL;
}

export function weakPasswordMessage(e) {
  if (e && e.error === 'weak_password') {
    return e.body && e.body.reason === 'common'
      ? 'That password is too common. Choose a less predictable one.'
      : `That password is too short. ${PASSWORD_RULE}`;
  }
  return null;
}

/** A card-style panel used by every sign-in screen. */
export function panel(title, ...children) {
  return el('section', { class: 'panel auth-panel' }, el('h1', {}, title), ...children);
}

export function codeInput(name = 'code', label = 'code') {
  return el('input', {
    name,
    inputmode: 'numeric',
    autocomplete: 'one-time-code',
    pattern: '[0-9]{6}',
    maxlength: '6',
    required: true,
    'aria-label': label,
  });
}

/** Goes to the right screen for the step /auth/login returned. */
export function routeForStep(step) {
  if (step === 'totp') return '#/totp';
  if (step === 'totp_setup') return '#/totp-setup';
  return '#/code';
}
