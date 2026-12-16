import { vi } from 'vitest';

export type Reply = { status?: number; body?: unknown } | ((init: { body?: unknown; headers: Record<string, string> }) => { status?: number; body?: unknown });
export type Call = { method: string; path: string; body: unknown; headers: Record<string, string> };

/** Replaces fetch with a table of "METHOD /path" → reply. Unknown routes answer 404. Returns the call log. */
export function mockFetch(routes: Record<string, Reply>): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = vi.fn(async (path: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body ? JSON.parse(init.body) : undefined;
    const headers = init.headers ?? {};
    calls.push({ method, path, body, headers });
    const r = routes[`${method} ${path}`];
    const out = typeof r === 'function' ? r({ body, headers }) : (r ?? { status: 404, body: { error: 'not_found' } });
    const status = out.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (k: string) => (k.toLowerCase() === 'content-type' && out.body !== undefined ? 'application/json' : null) },
      json: async () => out.body,
    };
  }) as unknown as typeof fetch;
  return calls;
}

/** Lets pending promise callbacks (fetch → render) run. */
export const flush = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

export function ctx(over: Record<string, unknown> = {}) {
  const navigated: string[] = [];
  return {
    navigated,
    params: {},
    query: {},
    me: null,
    navigate: (h: string) => navigated.push(h),
    refreshMe: vi.fn(async () => null),
    home: () => '#/board',
    ...over,
  };
}

export function submit(form: Element) {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

export function setValue(root: ParentNode, selector: string, value: string) {
  const input = root.querySelector(selector) as HTMLInputElement;
  if (!input) throw new Error(`no ${selector}`);
  input.value = value;
  return input;
}

export const card = (over: Record<string, unknown> = {}) => ({
  id: crypto.randomUUID(),
  title: 'A card',
  lane: 'Ops',
  stage: '',
  what: '',
  examples: '',
  evidence: '',
  sourceProof: '',
  kpis: '',
  impactInputs: '',
  impactResult: '',
  notes: '',
  status: 'idea',
  priority: 'medium',
  position: 0,
  version: 1,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  updatedBy: null,
  ...over,
});
