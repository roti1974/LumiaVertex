import { el, field } from '../../dom.js';

export const fmtNum = (n) => (n === null || n === undefined ? 'Unlimited' : Number(n).toLocaleString());

/** "used / limit" text, or just the usage when there is no limit. */
export const usageOf = (used, limit) => (limit ? `${Number(used).toLocaleString()} / ${Number(limit).toLocaleString()}` : Number(used).toLocaleString());

export const LIMIT_FIELDS = [
  ['tokensPerDay', 'Tokens per day'],
  ['tokensPerWeek', 'Tokens per week'],
  ['tokensPerMonth', 'Tokens per month'],
  ['maxRowsPerQuery', 'Rows per query'],
];

/** A limits form: blank means unlimited (sent as null). onSave(limits) must resolve or throw. */
export function limitsForm(current, onSave, msg) {
  const inputs = Object.fromEntries(
    LIMIT_FIELDS.map(([k]) => [k, el('input', { name: k, type: 'number', min: '1', step: '1', value: current[k] ?? '', placeholder: 'Unlimited' })]),
  );
  return el(
    'form',
    {
      class: 'limits-form',
      onsubmit: async (ev) => {
        ev.preventDefault();
        msg.hide();
        const limits = {};
        for (const [k, label] of LIMIT_FIELDS) {
          const raw = inputs[k].value.trim();
          if (raw === '') limits[k] = null;
          else {
            const n = Number(raw);
            if (!Number.isInteger(n) || n < 1) return msg.show(`${label} must be a whole number above zero, or blank for unlimited.`);
            limits[k] = n;
          }
        }
        try {
          await onSave(limits);
          msg.show('Limits saved.', 'notice');
        } catch {
          msg.show('Could not save the limits.');
        }
      },
    },
    el('div', { class: 'row' }, LIMIT_FIELDS.map(([k, label]) => field(label, inputs[k]))),
    el('p', { class: 'hint' }, 'Leave a field blank for no limit.'),
    el('button', { type: 'submit', class: 'primary' }, 'Save limits'),
  );
}
