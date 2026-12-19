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

const OAUTH_GUIDES = {
  hubspot: {
    create: 'In HubSpot, go to Development → MCP Connectors and choose Create MCP connector.',
    settings: 'Give the Client ID and Client Secret to the VertexLumia server administrator.',
    variables: 'HUBSPOT_MCP_CLIENT_ID, HUBSPOT_MCP_CLIENT_SECRET',
    docs: 'https://developers.hubspot.com/docs/apps/developer-platform/build-apps/create-a-custom-mcp-connector',
  },
  salesforce: {
    create: 'Activate the SObject Reads server and register VertexLumia in the Salesforce Headless Toolkit App.',
    settings: 'Give the Consumer Key and SObject Reads URL to the VertexLumia server administrator. Include the Consumer Secret if the agent requires one.',
    variables: 'SALESFORCE_CLIENT_ID, SALESFORCE_MCP_URL, SALESFORCE_CLIENT_SECRET (if required)',
    docs: 'https://developer.salesforce.com/docs/platform/hosted-mcp-servers/guide/setup-overview.html',
  },
};

function oauthGuide(kind, callback) {
  const name = SYSTEMS[kind].name;
  const guide = OAUTH_GUIDES[kind];
  const url = callback && el('input', { type: 'text', readonly: true, value: callback });
  const feedback = el('p', { class: 'hint', role: 'status', hidden: true });
  const copy = url && el('button', { type: 'button', onclick: async () => {
    try {
      await navigator.clipboard.writeText(url.value);
      feedback.textContent = 'Callback URL copied.';
    } catch {
      url.focus();
      url.select();
      feedback.textContent = 'Callback URL selected. Copy it from the field.';
    }
    feedback.hidden = false;
  } }, 'Copy callback URL');

  return el('details', { class: 'conn-details conn-setup' },
    el('summary', {}, `Set up ${name} sign-in`),
    el('ol', {},
      el('li', {}, guide.create),
      el('li', {}, 'Add the VertexLumia callback URL to the provider’s redirect URLs.',
        url ? el('div', { class: 'conn-callback' }, field('Callback URL', url), copy, feedback)
          : el('p', { class: 'hint' }, 'Ask your server administrator for the callback URL.')),
      el('li', {}, guide.settings, ' Once the server is configured, return here and click Connect.',
        el('details', { class: 'conn-details' }, el('summary', {}, 'Server settings'), el('code', {}, guide.variables)))),
    el('a', { href: guide.docs, target: '_blank', rel: 'noopener noreferrer' }, `Open ${name} setup guide`));
}

export async function render(root, ctx) {
  const msg = messageBox();
  const list = el('div', { class: 'connections' });
  const companyIndustry = el('section', { class: 'panel company-industry' });
  const assessment = el('section', { class: 'panel' });
  root.append(
    el('h1', {}, 'Connections'),
    el('p', { class: 'hint' }, 'Set the company industry and connect a business system before assessing cards. Write access starts disabled.'),
    msg.node,
    companyIndustry,
    assessment,
    list,
  );

  const q = ctx.query || {};
  const returning = ['salesforce', 'hubspot'].find((kind) => q[kind]);
  if (returning && q[returning] === 'failed') msg.show(`${SYSTEMS[returning].name} sign-in did not complete. Try Connect again.`);
  if (returning && q[returning] === 'finish' && q.state) {
    history.replaceState(null, '', '#/connections');
    try {
      await api('POST', `/connections/${returning}/finish`, { state: q.state });
      const check = await api('POST', `/connections/${returning}/test`, {});
      if (check.ok) msg.show(`${SYSTEMS[returning].name} connected.`, 'notice');
      else msg.show(`Connection saved. ${check.message}`);
    } catch {
      msg.show(`${SYSTEMS[returning].name} sign-in could not be finished. Try Connect again from this page.`);
    }
  }

  let data = await api('GET', '/connections');
  const open = new Set(); // cards whose setup form is shown (connect / reconnect)
  drawCompanyIndustry();
  if (data.canEdit) {
    const feedback = messageBox();
    const scan = el('button', { type: 'button', class: 'primary', onclick: async () => {
      scan.disabled = true;
      feedback.show('Sampling the permitted fields and assessing the board…', 'notice');
      try {
        const { counts, sources } = await api('POST', '/connections/card-assessments', {});
        feedback.show(`Checked ${sources.map((kind) => SYSTEMS[kind].name).join(', ')}. Data found: ${counts.data_found}. No matching data: ${counts.no_matching_data}. Needs mapping: ${counts.needs_mapping}. Not relevant: ${counts.not_relevant}. Open a card to review.`, 'notice');
      } catch (error) {
        feedback.show({ company_industry_required: 'Save the company industry first.',
          system_connection_required: 'Connect and test a CRM or operations system first.',
          assessment_source_unavailable: 'Could not sample the connection. Check read permissions and try again.',
          connection_changed: 'A connection changed during the scan. Run it again.',
          assessment_running: 'An assessment is already running.',
        }[error.error] ?? 'Could not finish the card assessment. Try again.');
      } finally { scan.disabled = false; }
    } }, 'Assess cards against company data');
    assessment.append(el('h2', {}, 'Card assessment'),
      el('p', {}, 'Sample connected records to see which cards have matching data. Review the proposed mapping on each card.'),
      scan, feedback.node);
  } else assessment.hidden = true;

  async function reload() {
    data = await api('GET', '/connections');
    drawCompanyIndustry();
    draw();
  }

  function drawCompanyIndustry() {
    const current = data.companyIndustry ?? { industry: null, subIndustry: null };
    const options = data.industryOptions ?? [];
    if (!data.canEdit) {
      companyIndustry.replaceChildren(el('h2', {}, 'Company industry'),
        el('p', {}, current.industry ? `${current.industry} · ${current.subIndustry}` : 'Not set. Ask a company admin to choose an industry.'));
      return;
    }
    const industry = el('select', { required: true }, el('option', { value: '' }, 'Select an industry'),
      options.map((item) => el('option', { value: item.industry }, item.industry)));
    const sub = el('select', { required: true });
    function fillSubindustries(selected = '') {
      const values = options.find((item) => item.industry === industry.value)?.subIndustries ?? [];
      sub.replaceChildren(el('option', { value: '' }, 'Select a sub-industry'),
        ...values.map((value) => el('option', { value }, value)));
      sub.disabled = !industry.value;
      sub.value = selected;
    }
    industry.value = current.industry ?? '';
    fillSubindustries(current.subIndustry ?? '');
    industry.addEventListener('change', () => fillSubindustries());
    const guide = el('p', { class: 'hint', role: 'status' }, data.industryGuideAvailable
      ? 'A matching Base Company guide is ready for Play & Chat.'
      : current.industry ? 'No matching Base Company guide is available yet. Ask the platform administrator to add one.'
        : 'Choose your industry to enable the matching Base Company guide in card Play & Chat.');
    const save = el('button', { type: 'submit', class: 'primary' }, 'Save company industry');
    companyIndustry.replaceChildren(el('h2', {}, 'Company industry'),
      el('p', { class: 'hint' }, 'This setting selects the reference guide for your industry.'),
      el('form', { class: 'inline-form', onsubmit: async (event) => {
        event.preventDefault();
        if (!industry.value || !sub.value) return;
        save.disabled = true;
        try {
          const result = await api('PUT', '/connections/company-industry', { industry: industry.value, subIndustry: sub.value });
          data.companyIndustry = result.companyIndustry;
          data.industryGuideAvailable = result.industryGuideAvailable;
          guide.textContent = result.industryGuideAvailable
            ? 'A matching Base Company guide is ready for Play & Chat.'
            : 'Industry saved. Ask the platform administrator to add a matching Base Company guide.';
        } catch {
          msg.show('Could not save the company industry. Choose both an industry and sub-industry, then try again.');
        } finally {
          save.disabled = false;
        }
      } }, field('Industry', industry), field('Sub-industry', sub), guide, save));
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
      const ready = oauthReady(c.kind);
      const actions = el('div', { class: 'actions' });
      if (set && c.status !== 'pending_approval' && c.status !== 'rejected') {
        actions.append(el('button', { type: 'button', class: 'primary', onclick: () => check(c.kind) }, 'Check now'));
      }
      if (set) {
        actions.append(
          ready ? oauthButton(c, true) : el('button', { type: 'button', onclick: () => toggle(c.kind) }, open.has(c.kind) ? 'Cancel' : 'Reconnect'),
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
    if (oauthReady(c.kind)) return oauthButton(c);
    if (c.kind === 'hubspot' || c.kind === 'salesforce') {
      return el('div', {},
        el('p', { class: 'hint' }, 'One-click sign-in needs a one-time setup by the platform administrator.'),
        oauthGuide(c.kind, data.oauthCallbacks?.[c.kind]),
        c.kind === 'hubspot' ? el('details', { class: 'conn-details' },
          el('summary', {}, 'Use a private app token'), hubspotTokenForm(c)) : null);
    }
    return operationsForm(c);
  }

  function oauthReady(kind) {
    return (kind === 'hubspot' && data.hubspotOAuthAvailable) || (kind === 'salesforce' && data.salesforceAvailable);
  }

  function oauthButton(c, reconnect = false) {
    const name = SYSTEMS[c.kind].name;
    return el('button', { type: 'button', class: reconnect ? null : 'primary', onclick: async (ev) => {
      const button = ev.currentTarget;
      button.disabled = true;
      msg.hide();
      try {
        const result = await api('POST', `/connections/${c.kind}/start`, {});
        window.location.assign(result.url);
      } catch {
        msg.show(`Could not start ${name} sign-in. Refresh this page and try again.`);
        button.disabled = false;
      }
    } }, reconnect ? `Reconnect ${name}` : `Connect with ${name}`);
  }

  function hubspotTokenForm(c) {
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
    }, field('Private app access token', tok, 'Paste a token with read scopes from your HubSpot private app.'),
    el('button', { type: 'submit', class: 'primary' }, c.status === 'not_connected' ? 'Connect' : 'Save new token'));
  }

  function operationsForm(c) {
    const addr = el('input', { name: 'address', type: 'url', required: true, maxlength: '500', placeholder: 'https://', value: c.address || '' });
    const tok = el('input', { name: 'token', type: 'password', autocomplete: 'off' });
    return el('div', {},
      el('p', { class: 'hint' }, 'Paste the read-only MCP address from your operations provider. Add a token if they require one. The platform administrator approves new addresses.'),
      el('form', {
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
      }, field('MCP server address', addr), field('Access token (optional)', tok, c.address ? 'Leave empty to keep the saved token.' : null),
      el('button', { type: 'submit', class: 'primary' }, 'Save')));
  }

  function details(c) {
    const d = el('details', { class: 'conn-details' }, el('summary', {}, 'Tools, budget, system profile and masking'));
    d.append(toolsPanel(c), budgetPanel(c), profilePanel(c));
    return el('div', {}, dictionarySettings(c), d);
  }

  function dictionarySettings(c) {
    const panel = el('details', { class: 'conn-details' }, el('summary', {}, 'Industry, sampling and company instructions'));
    const content = el('div');
    const notice = messageBox();
    panel.append(content, notice.node);
    panel.addEventListener('toggle', function load() {
      if (!panel.open) return;
      panel.removeEventListener('toggle', load);
      populate().catch(() => notice.show('Could not load connection settings.'));
    });
    const path = `/connections/${c.kind}/dictionary`;

    async function populate() {
      const { settings, options } = await api('GET', `${path}-settings`);
      const notes = el('textarea', { rows: 4, maxlength: 8000 }, settings?.instructions ?? '');
      const companyForm = el('form', { class: 'stack', onsubmit: async (event) => {
        event.preventDefault();
        await run(async () => {
          await api('PUT', `${path}-instructions`, { instructions: notes.value });
          return 'Company instructions saved.';
        });
      } }, field('Company instructions', notes, 'Add business rules and context for this connection.'),
      el('button', { type: 'submit' }, 'Save company instructions'));
      if (!data.canEdit) {
        content.append(companyForm);
        return;
      }
      const industry = el('select', { required: true }, el('option', { value: '' }, 'Select an industry'),
        options.map((item) => el('option', { value: item.industry }, item.industry)));
      const sub = el('select', { required: true });
      function showSubindustries(selected = '') {
        const values = options.find((item) => item.industry === industry.value)?.subIndustries ?? [];
        sub.replaceChildren(el('option', { value: '' }, 'Select a sub-industry'),
          ...values.map((value) => el('option', { value }, value)));
        sub.value = selected;
      }
      industry.value = settings?.industry ?? '';
      showSubindustries(settings?.subIndustry);
      industry.addEventListener('change', () => showSubindustries());
      const sample = el('input', { type: 'number', required: true, min: 1, max: 100, value: settings?.sampleSize ?? 20 });
      const payload = () => ({ industry: industry.value, subIndustry: sub.value, sampleSize: Number(sample.value) });
      const save = () => api('PUT', `${path}-settings`, payload());
      const classification = el('form', { class: 'stack', onsubmit: async (event) => {
        event.preventDefault();
        await run(async () => {
          await save();
          if (event.submitter?.value === 'draft') {
            const result = await api('POST', `${path}-draft`, {});
            if (!result.ok) throw new Error('draft_failed');
            return 'Draft ready for super-admin review.';
          }
          return 'Industry and sampling settings saved.';
        });
      } }, field('Industry', industry), field('Sub-industry', sub), field('Sample records per object', sample),
      el('div', { class: 'actions' },
        el('button', { type: 'button', onclick: () => run(() => suggest(industry.value)) }, 'Suggest from public information'),
        el('button', { type: 'submit' }, 'Save settings'),
        el('button', { type: 'submit', value: 'draft', class: 'primary' }, 'Generate dictionary draft')));
      content.append(classification, companyForm);
      if (c.mcp) {
        const question = el('textarea', { rows: 3, required: true, maxlength: 2000 });
        const answer = el('div', { class: 'message', role: 'status', style: 'white-space: pre-wrap' });
        content.append(el('form', { class: 'stack', onsubmit: async (event) => {
          event.preventDefault();
          await run(async () => {
            answer.textContent = '';
            const result = await api('POST', `${path}-analysis`, { question: question.value });
            if (!result.ok) throw new Error('analysis_failed');
            answer.textContent = result.answer;
          });
        } }, field('Question for sample analysis', question, 'Uses the reviewed dictionary and the records this MCP server can sample.'),
        el('button', { type: 'submit' }, 'Analyze sample'), answer));
      }
      if (!industry.value) await run(() => suggest(''));

      async function suggest(previousIndustry) {
        const previousSub = sub.value;
        const { suggestion } = await api('POST', `${path}-suggest`, {});
        if (!suggestion) return 'No confident suggestion. Select an industry and sub-industry.';
        if (industry.value !== previousIndustry || sub.value !== previousSub) return;
        industry.value = suggestion.industry;
        showSubindustries(suggestion.subIndustry);
        return 'Suggestion added. Review the selections before saving.';
      }
    }

    let busy = false;
    async function run(action) {
      if (busy) return;
      busy = true;
      notice.hide();
      try {
        const message = await action();
        if (message) notice.show(message, 'notice');
      } catch (error) {
        notice.show(error.status === 409 ? 'Check that the connection and platform AI are configured.' : 'Could not complete the action. Try again.');
      } finally {
        busy = false;
      }
    }
    return panel;
  }

  function toolsPanel(c) {
    const box = el('fieldset', { class: 'tools' }, el('legend', {}, 'Tools the AI may use'));
    if (!c.tools.length) {
      box.append(el('p', { class: 'hint' }, c.kind === 'operations' ? 'Check the connection to list the server\'s tools.' : 'No tools listed yet.'));
      return box;
    }
    const inputs = c.tools.map((t) => {
      const cb = el('input', { type: 'checkbox', value: t.name, checked: t.allowed, disabled: !(t.canEnable ?? !t.writeLike) || !data.canEdit });
      return el('label', { class: 'tool' }, cb, ' ', el('code', {}, t.name),
        t.description ? el('span', { class: 'hint' }, t.description) : null,
        t.writeLike ? el('span', { class: 'chip' }, t.canEnable ? 'Write access' : 'Write access unavailable') : null);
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
