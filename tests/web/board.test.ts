// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetCsrf } from '../../public/js/api.js';
import * as board from '../../public/js/pages/board.js';
import { CONFLICT_MESSAGE, openCardDrawer } from '../../public/js/pages/cardDrawer.js';
import * as flow from '../../public/js/pages/flow.js';
import * as summary from '../../public/js/pages/summary.js';
import * as table from '../../public/js/pages/table.js';
import { card, ctx, flush, mockFetch, setValue, submit } from './helpers.js';

let root: HTMLElement;
const member = { email: 'm@x', role: 'member', companyId: 'c', companyName: 'Acme', acting: null, totpEnabled: true };
const admin = { ...member, role: 'company_admin' };

beforeEach(() => {
  resetCsrf();
  document.body.innerHTML = '<main id="app"></main>';
  root = document.getElementById('app')!;
});

describe('untrusted card text', () => {
  const evil = card({ title: '<img src=x onerror=alert(1)>', what: '<script>x</script>', stage: 'Quote', lane: '"><b>lane</b>' });
  const noActiveElements = (n: ParentNode) => {
    expect(n.querySelector('img')).toBeNull();
    expect(n.querySelector('script')).toBeNull();
    expect(n.querySelector('b')).toBeNull();
  };

  for (const [name, view] of [
    ['board', board],
    ['table', table],
    ['flow', flow],
    ['summary', summary],
  ] as const) {
    it(`shows as literal text in the ${name} view`, async () => {
      mockFetch({ 'GET /cards': { body: { cards: [evil] } } });
      await view.render(root, ctx({ me: member }));
      await flush();
      noActiveElements(root);
      if (name !== 'summary') expect(root.textContent).toContain('<img src=x onerror=alert(1)>');
      else expect(root.textContent).toContain('"><b>lane</b>');
    });
  }

  it('shows as literal text in the drawer, including history', async () => {
    mockFetch({
      'GET /cards/x/history': { body: { events: [{ at: '2026-01-01', userEmail: '<i>e</i>', actingSuperAdmin: false, changes: { notes: { from: '<script>a</script>', to: '<img src=y>' } } }] } },
    });
    const d = openCardDrawer({ ...evil, id: 'x' }, { me: member });
    noActiveElements(d.overlay);
    expect((d.overlay.querySelector('input[name=title]') as HTMLInputElement).value).toBe(evil.title);
    expect((d.overlay.querySelector('textarea[name=what]') as HTMLTextAreaElement).value).toBe(evil.what);
    (d.overlay.querySelectorAll('.tabs .tab')[1] as HTMLElement).click();
    await flush();
    noActiveElements(d.overlay);
    expect(d.overlay.querySelector('i')).toBeNull();
    expect(d.overlay.textContent).toContain('<img src=y>');
    d.close();
  });
});

describe('views', () => {
  it('board groups lanes alphabetically and orders cards by position', async () => {
    mockFetch({
      'GET /cards': { body: { cards: [card({ title: 'b2', lane: 'B', position: 2 }), card({ title: 'b1', lane: 'B', position: 1 }), card({ title: 'a', lane: 'A' })] } },
    });
    await board.render(root, ctx({ me: member }));
    await flush();
    const lanes = [...root.querySelectorAll('.lane:not(.new-lane)')];
    expect(lanes.map((l) => l.querySelector('h2')!.firstChild!.textContent)).toEqual(['A', 'B']);
    expect([...lanes[1]!.querySelectorAll('.card-title')].map((n) => n.textContent)).toEqual(['b1', 'b2']);
  });

  it('adding a card posts title, lane and the next position', async () => {
    const calls = mockFetch({
      'GET /cards': { body: { cards: [card({ title: 'x', lane: 'Ops', position: 4 })] } },
      'POST /cards': { status: 201, body: { card: card() } },
    });
    await board.render(root, ctx({ me: member }));
    await flush();
    (root.querySelector('.lane:not(.new-lane) .add-toggle') as HTMLElement).click();
    const form = root.querySelector('.lane:not(.new-lane) form')!;
    expect((form as HTMLElement).hidden).toBe(false);
    setValue(form, 'input[name=title]', 'New idea');
    submit(form);
    await flush();
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ title: 'New idea', lane: 'Ops', position: 5 });
  });

  it('table sorts by priority when its header is clicked, and filters', async () => {
    mockFetch({
      'GET /cards': { body: { cards: [card({ title: 'L', priority: 'low' }), card({ title: 'H', priority: 'high' }), card({ title: 'M', priority: 'medium' })] } },
    });
    await table.render(root, ctx({ me: member }));
    await flush();
    (root.querySelector('button[data-key=priority]') as HTMLElement).click();
    const titles = () => [...root.querySelectorAll('tbody tr td.col-title')].map((n) => n.textContent);
    expect(titles()).toEqual(['H', 'M', 'L']);
    (root.querySelector('button[data-key=priority]') as HTMLElement).click();
    expect(titles()).toEqual(['L', 'M', 'H']);
    const f = root.querySelector('input[type=search]') as HTMLInputElement;
    f.value = 'm';
    f.dispatchEvent(new Event('input'));
    expect(titles()).toEqual(['M']);
  });

  it('flow puts stages in supply-chain order and empty stages under No stage', () => {
    const cols = flow.stageColumns([card({ title: 't', stage: 'Trucking' }), card({ title: 'n', stage: '' }), card({ title: 'z', stage: 'Zeta' }), card({ title: 'a', stage: 'Alpha' })]);
    const names = cols.map(([s]: [string]) => s);
    expect(names.slice(0, 8)).toEqual(['Marketing', 'Sales', 'Quote', 'Pre-shipping', 'Support and tracking', 'Fulfilment', 'Trucking', 'Customs release']);
    expect(names.slice(8)).toEqual(['Alpha', 'Zeta', 'No stage']);
    expect(cols.find(([s]: [string]) => s === 'Trucking')[1].map((c: { title: string }) => c.title)).toEqual(['t']);
    expect(cols.find(([s]: [string]) => s === 'No stage')[1].map((c: { title: string }) => c.title)).toEqual(['n']);
  });

  it('summary counts by status, priority and lane', async () => {
    mockFetch({ 'GET /cards': { body: { cards: [card({ status: 'live', lane: 'A' }), card({ status: 'live', lane: 'B', priority: 'high' })] } } });
    await summary.render(root, ctx({ me: member }));
    await flush();
    expect(root.textContent).toContain('2 cards in total.');
    const row = (label: string) => [...root.querySelectorAll('tr')].find((r) => r.querySelector('th')!.textContent === label)!.querySelector('td')!.textContent;
    expect(row('Live')).toBe('2');
    expect(row('High')).toBe('1');
    expect(row('A')).toBe('1');
  });
});

describe('card drawer', () => {
  it('saves only the changed fields with the version', async () => {
    const c = card({ id: 'c1', title: 'Old', version: 3 });
    const calls = mockFetch({ 'PATCH /cards/c1': { body: { card: { ...c, title: 'New', version: 4 } } } });
    const onChange = vi.fn();
    const d = openCardDrawer(c, { me: member, onChange });
    setValue(d.overlay, 'input[name=title]', 'New');
    submit(d.overlay.querySelector('form')!);
    await flush();
    expect(calls[0]!.body).toEqual({ version: 3, title: 'New' });
    expect(onChange).toHaveBeenCalled();
    expect(d.card.version).toBe(4);
    d.close();
  });

  it('on 409 tells the user to reload, keeps their text, and Reload loads the other version', async () => {
    const c = card({ id: 'c2', notes: 'base', version: 1 });
    mockFetch({ 'PATCH /cards/c2': { status: 409, body: { error: 'version_conflict', card: { ...c, notes: 'theirs', version: 2 } } } });
    const d = openCardDrawer(c, { me: member });
    setValue(d.overlay, 'textarea[name=notes]', 'mine');
    submit(d.overlay.querySelector('form')!);
    await flush();
    expect(d.overlay.querySelector('.message')!.textContent).toContain(CONFLICT_MESSAGE);
    expect((d.overlay.querySelector('textarea[name=notes]') as HTMLTextAreaElement).value).toBe('mine');
    const reload = [...d.overlay.querySelectorAll('.message button')].find((b) => b.textContent === 'Reload') as HTMLElement;
    reload.click();
    expect((d.overlay.querySelector('textarea[name=notes]') as HTMLTextAreaElement).value).toBe('theirs');
    expect(d.card.version).toBe(2);
    d.close();
  });

  it('offers Delete only to company admins', () => {
    const del = (me: unknown) => {
      const d = openCardDrawer(card(), { me });
      const has = [...d.overlay.querySelectorAll('button')].some((b) => b.textContent === 'Delete');
      d.close();
      return has;
    };
    expect(del(member)).toBe(false);
    expect(del(admin)).toBe(true);
  });

  it('delete asks first and calls the API only after confirming', async () => {
    const c = card({ id: 'c3' });
    const calls = mockFetch({ 'DELETE /cards/c3': { status: 204 } });
    const d = openCardDrawer(c, { me: admin });
    const btn = [...d.overlay.querySelectorAll('button')].find((b) => b.textContent === 'Delete') as HTMLElement;
    window.confirm = vi.fn(() => false);
    btn.click();
    await flush();
    expect(calls).toHaveLength(0);
    window.confirm = vi.fn(() => true);
    btn.click();
    await flush();
    expect(calls[0]!.method).toBe('DELETE');
  });
});
