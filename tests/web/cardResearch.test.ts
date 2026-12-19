// @vitest-environment happy-dom
import { webcrypto } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { cardResearch } from '../../public/js/pages/cardResearch.js';
import { flush, mockFetch, submit } from './helpers.js';

const path = '/cards/sample/research';
const reference = { industry: 'Supply chain', subIndustry: 'Freight forwarding', sample: true };

afterEach(() => vi.unstubAllGlobals());

it.each(['play', 'chat'])('submits %s when the browser has no crypto.randomUUID', async (kind) => {
  vi.stubGlobal('crypto', { getRandomValues: webcrypto.getRandomValues.bind(webcrypto) });
  const calls = mockFetch({
    [`GET ${path}`]: { body: { reference, readiness: { ready: true }, runs: [] } },
    [`POST ${path}`]: { status: 202, body: {} },
  });
  const panel = cardResearch('sample', { onReview: vi.fn(), visible: () => true });
  await panel.refresh();
  const question = panel.node.querySelector('textarea')!;
  expect(panel.node.textContent).toContain('Historical sample data');
  if (kind === 'play') {
    panel.node.querySelector<HTMLButtonElement>('button.primary')!.click();
  } else {
    expect(panel.node.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled).toBe(true);
    question.value = 'What does the workbook show?';
    question.dispatchEvent(new Event('input'));
    submit(panel.node.querySelector('form')!);
  }
  await flush();
  expect(calls[1]?.body).toEqual({
    id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
    kind, question: kind === 'chat' ? 'What does the workbook show?' : '',
  });
});

it('shows the connection requirement and disables both actions for an unconnected tenant', async () => {
  const calls = mockFetch({
    [`GET ${path}`]: { body: { reference: null, readiness: { ready: false, reason: 'system_connection_required' }, runs: [] } },
  });
  const panel = cardResearch('sample', { onReview: vi.fn(), visible: () => true });
  await panel.refresh();
  expect(panel.node.textContent).toContain('Connect and test at least one CRM or operations system');
  expect(Array.from(panel.node.querySelectorAll('button')).every((button) => button.disabled)).toBe(true);
  expect(calls).toHaveLength(1);
});
