import { api } from '../../api.js';
import { el, messageBox } from '../../dom.js';
import { limitsForm } from './common.js';

export async function render(root) {
  const msg = messageBox();
  const limits = await api('GET', '/console/default-limits');
  root.append(
    el('h1', {}, 'Default limits'),
    el('p', { class: 'muted' }, 'New companies start with these limits. Changing them does not change existing companies.'),
    msg.node,
    el('section', { class: 'panel' }, limitsForm(limits, (l) => api('PUT', '/console/default-limits', l), msg)),
  );
}
