import { api } from '../../api.js';
import { el, formatDate, messageBox } from '../../dom.js';

const LABEL = { pending: 'Waiting', approved: 'Approved', rejected: 'Rejected' };

/** Operations-system addresses that companies asked to connect. The console never sees their credentials. */
export async function render(root) {
  const msg = messageBox();
  const list = el('div', {});
  root.append(
    el('h1', {}, 'Approvals'),
    el('p', { class: 'hint' }, 'A company\'s operations system is only called after you approve its exact address. Check that the address belongs to that company and is not inside your own network.'),
    msg.node,
    list,
  );

  async function load() {
    const { approvals } = await api('GET', '/console/approvals');
    if (!approvals.length) {
      list.replaceChildren(el('p', { class: 'hint' }, 'No requests yet.'));
      return;
    }
    list.replaceChildren(el('div', { class: 'table-wrap' }, el('table', { class: 'data-table' },
      el('thead', {}, el('tr', {}, ['Company', 'Address', 'Asked by', 'Asked', 'Status', ''].map((h) => el('th', { scope: 'col' }, h)))),
      el('tbody', {}, approvals.map(row)))));
  }

  function row(a) {
    const note = el('input', { type: 'text', maxlength: '500', placeholder: 'Note (optional)', 'aria-label': 'Note' });
    const decide = (verb) => async () => {
      msg.hide();
      try {
        await api('POST', `/console/approvals/${a.id}/${verb}`, note.value.trim() ? { note: note.value.trim() } : {});
        msg.show(verb === 'approve' ? `Approved for ${a.companyName}.` : `Rejected for ${a.companyName}.`, 'notice');
        await load();
      } catch {
        msg.show('Could not save the decision.');
      }
    };
    return el('tr', {},
      el('td', {}, a.companyName),
      el('td', {}, el('code', {}, a.address)),
      el('td', {}, a.requestedBy || ''),
      el('td', {}, formatDate(a.requestedAt)),
      el('td', {}, el('span', { class: `chip approval-${a.status}` }, LABEL[a.status] || a.status), a.note ? el('span', { class: 'hint' }, a.note) : null),
      el('td', { class: 'row-actions' },
        a.status === 'pending' ? [note,
          el('button', { type: 'button', class: 'primary', onclick: decide('approve') }, 'Approve'),
          el('button', { type: 'button', class: 'danger', onclick: decide('reject') }, 'Reject')]
          : a.status === 'approved'
            ? el('button', { type: 'button', class: 'danger', onclick: decide('reject') }, 'Revoke')
            : el('button', { type: 'button', onclick: decide('approve') }, 'Approve')));
  }

  await load();
}
