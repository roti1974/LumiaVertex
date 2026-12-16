import { api } from '../api.js';
import { el, field, formatDate, messageBox } from '../dom.js';
import { showConnectionHealth } from '../layout.js';

export const SYSTEMS = {
  hubspot: { name: 'HubSpot', blurb: 'Marketing, sales and service records (CRM).' },
  salesforce: { name: 'Salesforce', blurb: 'Accounts, leads, opportunities and cases (CRM).' },
  operations: { name: 'Operations system', blurb: 'Shipments, fulfilment, trucking and customs, through a read-only MCP server.' },
};

export const STATUS = {
  not_connected: { label: 'Not connected', cls: 'conn-none' },
  pending_approval: { label: 'Waiting for approval', cls: 'conn-warn' },
  rejected: { label: 'Address not approved', cls: 'conn-bad' },
  not_tested: { label: 'Not checked yet', cls: 'conn-warn' },
  connected: { label: 'Connected', cls: 'conn-ok' },
  error: { label: 'Problem', cls: 'conn-bad' },
};

/** Connections whose last check is older than this are checked again when an admin opens the page. */
export const RECHECK_MS = 10 * 60_000;

export function needsRecheck(c, now = Date.now()) {
  if (c.status !== 'connected' && c.status !== 'error' && c.status !== 'not_tested') return false;
  if (!c.lastTest) return true;
  return now - new Date(c.lastTest.at).getTime() > RECHECK_MS;
}

const MODE_LABEL = { masked: 'Masked (code)', unmasked: 'Not masked', excluded: 'Not read' };

export async function render(root, ctx) {
  const msg = messageBox();
  const list = el('div', { class: 'connections' });
  root.append(
    el('h1', {}, 'Connections'),
    el('p', { class: 'hint' }, 'Connect the systems your company uses: none, one or several. The AI only ever reads from them, through the tools you allow, within the request budget you set.'),
    msg.node,
    list,
  );

  // Back from Salesforce sign-in.
  const q = ctx.query || {};
  if (q.salesforce === 'failed') msg.show('Salesforce sign-in did not complete. Try Connect again.');
  if (q.salesforce === 'finish' && q.state) {
    history.replaceState(null, '', '#/connections');
    try {
      await api('POST', '/connections/salesforce/finish', { state: q.state });
      await api('POST', '/connections/salesforce/test', {});
      msg.show('Salesforce connected.', 'notice');
    } catch {
      msg.show('Salesforce sign-in could not be finished. Try Connect again from this page.');
    }
  }

  let data = await api('GET', '/connections');
  const open = new Set(); // cards whose setup form is shown (connect / reconnect)

  async function reload() {
    data = await api('GET', '/connections');
    draw();
  }

  function draw() {
    list.replaceChildren(...data.connections.map(card), otherCard());
    const header = document.getElementById('app-header');
    if (header) showConnectionHealth(header, data.connections);
  }

  function card(c) {
    const sys = SYSTEMS[c.kind];
    const st = STATUS[c.status] || STATUS.error;
    const edit = data.canEdit;
    const set = c.status !== 'not_connected';
    const body = el('div', { class: 'conn-body' });

    const facts = el('dl', { class: 'conn-facts' });
    const fact = (k, v) => v && facts.append(el('dt', {}, k), el('dd', {}, v));
    fact('Account', c.accountLabel);
    fact('Address', c.address);
    fact('Credential', c.secretLast4 ? `•••• ${c.secretLast4}` : null);
    if (c.lastTest) fact('Last check', `${formatDate(c.lastTest.at)} · ${c.lastTest.message}`);
    if (c.status === 'pending_approval') fact('Approval', 'The platform administrator checks this address before it can be used.');
    if (c.status === 'rejected') fact('Approval', c.approvalNote ? `Not approved: ${c.approvalNote}` : 'Not approved. Enter another address.');
    if (set) fact('Requests today', `${c.budget.usedToday} of ${c.budget.perDay}`);
    body.append(facts);

    if (edit) {
      const actions = el('div', { class: 'actions' });
      if (set && c.status !== 'pending_approval' && c.status !== 'rejected') {
        actions.append(el('button', { type: 'button', class: 'primary', onclick: () => check(c.kind) }, 'Check now'));
      }
      if (set) {
        actions.append(
          el('button', { type: 'button', onclick: () => toggle(c.kind) }, open.has(c.kind) ? 'Cancel' : 'Reconnect'),
          el('button', { type: 'button', class: 'danger', onclick: () => remove(c.kind) }, 'Remove'),
        );
      }
      body.append(actions);
      if (!set || open.has(c.kind)) body.append(setupForm(c));
    }

    if (set) body.append(details(c));

    return el('section', { class: `panel conn-card ${st.cls}`, 'data-kind': c.kind },
      el('div', { class: 'conn-head' },
        el('h2', {}, sys.name),
        el('span', { class: `conn-status ${st.cls}`, role: 'status' }, st.label)),
      el('p', { class: 'hint' }, sys.blurb),
      body);
  }

  function otherCard() {
    return el('section', { class: 'panel conn-card conn-disabled', 'aria-disabled': 'true' },
      el('div', { class: 'conn-head' }, el('h2', {}, 'Other systems'), el('span', { class: 'conn-status conn-none' }, 'Needs super admin approval')),
      el('p', { class: 'hint' }, 'Other kinds of system are added by the platform administrator before a company can connect them.'));
  }

  function toggle(kind) {
    if (open.has(kind)) open.delete(kind);
    else open.add(kind);
    draw();
  }

  function setupForm(c) {
    if (c.kind === 'hubspot') {
      const tok = el('input', { name: 'token', type: 'password', autocomplete: 'off', minlength: '8', required: true });
      return el('form', {
        class: 'inline-form',
        onsubmit: async (ev) => {
          ev.preventDefault();
          const value = tok.value;
          tok.value = '';
          await act(async () => {
            await api('PUT', '/connections/hubspot', { token: value });
            open.delete('hubspot');
            const r = await api('POST', '/connections/hubspot/test', {});
            return r.ok ? 'HubSpot connected.' : { error: `Saved, but the check failed: ${r.message}` };
          });
        },
      }, field('Private app access token', tok, 'In HubSpot: Settings → Integrations → Private apps. Give it read scopes only. Stored encrypted; only the last 4 characters are shown.'),
      el('button', { type: 'submit', class: 'primary' }, c.status === 'not_connected' ? 'Connect' : 'Save new token'));
    }
    if (c.kind === 'salesforce') {
      if (!data.salesforceAvailable) return el('p', { class: 'hint' }, 'Salesforce is not set up on this server yet. Ask the platform administrator.');
      return el('div', { class: 'actions' },
        el('button', {
          type: 'button',
          class: 'primary',
          onclick: () => act(async () => {
            const r = await api('POST', '/connections/salesforce/start', {});
            window.location.assign(r.url);
            return null;
          }),
        }, c.status === 'not_connected' ? 'Connect with Salesforce' : 'Sign in to Salesforce again'),
        el('span', { class: 'hint' }, 'You sign in on Salesforce and come back here.'));
    }
    const addr = el('input', { name: 'address', type: 'url', required: true, maxlength: '500', placeholder: 'https://', value: c.address || '' });
    const tok = el('input', { name: 'token', type: 'password', autocomplete: 'off' });
    return el('form', {
      class: 'inline-form',
      onsubmit: async (ev) => {
        ev.preventDefault();
        const body = { address: addr.value.trim() };
        if (tok.value) body.token = tok.value;
        tok.value = '';
        await act(async () => {
          await api('PUT', '/connections/operations', body);
          open.delete('operations');
          return 'Saved. A new address waits for approval by the platform administrator before it is used.';
        }, (e) => (e.status === 400 ? 'Enter an https:// address.' : null));
      },
    }, field('MCP server address', addr), field('Access token (optional)', tok, 'Read-only. Leave empty to keep the saved one.'),
    el('button', { type: 'submit', class: 'primary' }, 'Save'));
  }

  function details(c) {
    const d = el('details', { class: 'conn-details' }, el('summary', {}, 'Tools, budget, system profile and masking'));
    d.append(toolsPanel(c), budgetPanel(c), profilePanel(c));
    return d;
  }

  function toolsPanel(c) {
    const box = el('fieldset', { class: 'tools' }, el('legend', {}, 'Tools the AI may use'));
    if (!c.tools.length) {
      box.append(el('p', { class: 'hint' }, c.kind === 'operations' ? 'Check the connection to list the server\'s tools.' : 'No tools listed yet.'));
      return box;
    }
    const inputs = c.tools.map((t) => {
      const cb = el('input', { type: 'checkbox', value: t.name, checked: t.allowed, disabled: t.writeLike || !data.canEdit });
      return el('label', { class: 'tool' }, cb, ' ', el('code', {}, t.name),
        t.description ? el('span', { class: 'hint' }, t.description) : null,
        t.writeLike ? el('span', { class: 'chip' }, 'Changes data: never allowed') : null);
    });
    box.append(...inputs);
    if (data.canEdit) {
      box.append(el('button', {
        type: 'button',
        onclick: () => act(async () => {
          const allowed = [...box.querySelectorAll('input[type=checkbox]')].filter((x) => x.checked && !x.disabled).map((x) => x.value);
          await api('PUT', `/connections/${c.kind}/tools`, { allowed });
          return 'Tools saved.';
        }),
      }, 'Save tools'));
    }
    return box;
  }

  function budgetPanel(c) {
    const perMinute = el('input', { type: 'number', min: '1', max: '10000', value: c.budget.perMinute, required: true, disabled: !data.canEdit });
    const perDay = el('input', { type: 'number', min: '1', max: '10000000', value: c.budget.perDay, required: true, disabled: !data.canEdit });
    return el('form', {
      class: 'inline-form',
      onsubmit: (ev) => {
        ev.preventDefault();
        act(async () => {
          await api('PUT', `/connections/${c.kind}/budget`, { perMinute: Number(perMinute.value), perDay: Number(perDay.value) });
          return 'Budget saved.';
        }, (e) => (e.status === 400 ? 'Per minute must be no more than per day.' : null));
      },
    }, el('h3', {}, 'Request budget'),
    field('Per minute', perMinute), field('Per day', perDay, 'Keep it below your system\'s own API limit so your staff are never locked out.'),
    data.canEdit ? el('button', { type: 'submit' }, 'Save budget') : null);
  }

  function profilePanel(c) {
    const box = el('div', { class: 'profile' }, el('h3', {}, 'System profile and masking'));
    const out = el('div', {});
    if (data.canEdit && c.status === 'connected') {
      box.append(el('button', {
        type: 'button',
        onclick: async (ev) => {
          ev.target.disabled = true;
          ev.target.textContent = 'Building…';
          await act(async () => {
            const r = await api('POST', `/connections/${c.kind}/profile`, {});
            return r.ok ? 'Profile built.' : { error: `Could not build the profile: ${r.message}` };
          });
        },
      }, 'Build profile'));
    }
    box.append(out);
    loadProfile(c, out);
    return box;
  }

  async function loadProfile(c, out) {
    try {
      const [{ profile, builtAt }, masks] = await Promise.all([
        api('GET', `/connections/${c.kind}/profile`),
        api('GET', `/connections/${c.kind}/masks`),
      ]);
      if (!profile) {
        out.replaceChildren(el('p', { class: 'hint' }, 'No profile yet. It lists what is in the system (objects, fields, how full they are, stage names) without keeping any records.'));
        return;
      }
      const parts = [el('p', { class: 'hint' }, `Built ${formatDate(builtAt)}.`)];
      if (profile.tools) parts.push(el('p', {}, `${profile.tools.length} tools offered by the server.`));
      for (const o of masks.objects) {
        const po = profile.objects.find((x) => x.name === o.name) || { fields: [] };
        const fill = new Map(po.fields.map((f) => [f.name, f.fill]));
        const selects = [];
        const rows = o.fields.map((f) => {
          const sel = el('select', { 'data-field': f.name, 'data-default': f.defaultMode, value: f.mode, disabled: !data.canEdit },
            ...Object.entries(MODE_LABEL).map(([v, label]) => el('option', { value: v }, label)));
          sel.dataset.initial = f.mode;
          selects.push(sel);
          const pct = fill.get(f.name);
          return el('tr', {},
            el('td', {}, f.label, f.label !== f.name ? el('span', { class: 'hint' }, f.name) : null),
            el('td', {}, f.type, f.freeText ? el('span', { class: 'chip' }, 'free text') : null),
            el('td', {}, pct === null || pct === undefined ? '' : `${Math.round(pct * 100)}%`),
            el('td', {}, sel));
        });
        const save = data.canEdit
          ? el('button', {
            type: 'button',
            onclick: () => act(async () => {
              const changes = selects.filter((s) => s.value !== s.dataset.initial).map((s) => ({ object: o.name, field: s.dataset.field, mode: s.value }));
              if (!changes.length) return 'Nothing changed.';
              if (changes.some((ch) => ch.mode === 'unmasked' && o.fields.find((f) => f.name === ch.field)?.freeText)
                && !window.confirm('Free text can contain names, emails and other personal details that cannot be masked. Allow it anyway?')) return null;
              await api('PUT', `/connections/${c.kind}/masks`, { changes });
              return 'Masking saved.';
            }),
          }, `Save ${o.label} masking`)
          : null;
        parts.push(el('details', { class: 'profile-object' },
          el('summary', {}, `${o.label} · ${po.count ?? '?'} records · ${o.fields.length} fields`),
          el('div', { class: 'table-wrap' }, el('table', { class: 'data-table' },
            el('thead', {}, el('tr', {}, ['Field', 'Type', 'Filled', 'Masking'].map((h) => el('th', { scope: 'col' }, h)))),
            el('tbody', {}, rows))),
          po.pipelines?.length ? el('p', { class: 'hint' }, po.pipelines.map((p) => `${p.name}: ${p.stages.join(' → ')}`).join(' · ')) : null,
          save));
      }
      out.replaceChildren(...parts);
    } catch {
      out.replaceChildren(el('p', { class: 'hint' }, 'Could not load the profile.'));
    }
  }

  async function check(kind) {
    await act(async () => {
      const r = await api('POST', `/connections/${kind}/test`, {});
      return r.ok ? `${SYSTEMS[kind].name}: connected.` : { error: `${SYSTEMS[kind].name}: ${r.message}` };
    });
  }

  async function remove(kind) {
    if (!window.confirm(`Remove the ${SYSTEMS[kind].name} connection? Its saved credentials and system profile are deleted.`)) return;
    await act(async () => {
      await api('DELETE', `/connections/${kind}`);
      open.delete(kind);
      return `${SYSTEMS[kind].name} removed.`;
    });
  }

  /** Runs an action, shows its message, then redraws from the server. */
  async function act(fn, explain) {
    msg.hide();
    try {
      const r = await fn();
      if (typeof r === 'string') msg.show(r, 'notice');
      else if (r && r.error) msg.show(r.error);
    } catch (e) {
      msg.show((explain && explain(e)) || 'That did not work. Try again.');
    }
    await reload().catch(() => undefined);
  }

  draw();

  // Health check: when an admin opens the page, connections not checked in the last 10 minutes are checked again.
  if (data.canEdit) {
    const stale = data.connections.filter((c) => needsRecheck(c));
    if (stale.length) {
      for (const c of stale) await api('POST', `/connections/${c.kind}/test`, {}).catch(() => undefined);
      await reload().catch(() => undefined);
    }
  }
}
