import { checkStatus, ConnectorError, type HttpResponse, type Send } from './http.js';
import type { SystemProfile, TestResult, ToolInfo } from './types.js';
import { isWriteLike } from './writeLike.js';

/** A small MCP client over Streamable HTTP: initialize, then tools/list. Nothing else is ever called here. */

const PROTOCOL = '2025-06-18';
const MAX_PAGES = 10;
const MAX_TOOLS = 500;

export interface McpCreds {
  address: string;
  token: string | null;
}

/** Accepts https addresses; plain http only for localhost when `allowLocalHttp` (dev and test). */
export function validMcpAddress(raw: unknown, allowLocalHttp: boolean): string | null {
  if (typeof raw !== 'string' || raw.length > 500) return null;
  try {
    const u = new URL(raw.trim());
    if (u.username || u.password || u.hash) return null;
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.protocol === 'https:' || (allowLocalHttp && local && u.protocol === 'http:')) return u.toString();
    return null;
  } catch {
    return null;
  }
}

type RpcAnswer = { jsonrpc?: string; id?: number | string; result?: unknown; error?: { code?: number; message?: string } };

function readAnswer(res: HttpResponse, id: number): RpcAnswer {
  const type = res.headers.get('content-type') ?? '';
  const candidates: unknown[] = [];
  try {
    if (type.includes('text/event-stream')) {
      for (const block of res.text.split(/\r?\n\r?\n/)) {
        const data = block
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trimStart())
          .join('\n');
        if (data) candidates.push(JSON.parse(data));
      }
    } else {
      const j = JSON.parse(res.text);
      if (Array.isArray(j)) candidates.push(...j);
      else candidates.push(j);
    }
  } catch {
    throw new ConnectorError('bad_response');
  }
  const answer = candidates.find((c) => c && typeof c === 'object' && (c as RpcAnswer).id === id) as RpcAnswer | undefined;
  if (!answer) throw new ConnectorError('bad_response');
  if (answer.error) throw new ConnectorError('bad_response', 'The server answered the request with an error.');
  return answer;
}

class Session {
  private nextId = 1;
  private sessionId: string | null = null;
  constructor(
    private send: Send,
    private creds: McpCreds,
  ) {}

  private headers(): Record<string, string> {
    const h: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': PROTOCOL,
    };
    if (this.creds.token) h.authorization = `Bearer ${this.creds.token}`;
    if (this.sessionId) h['mcp-session-id'] = this.sessionId;
    return h;
  }

  async request(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++;
    const res = await this.send({
      url: this.creds.address,
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    checkStatus(res);
    const sid = res.headers.get('mcp-session-id');
    if (sid && /^[\x21-\x7e]{1,200}$/.test(sid)) this.sessionId = sid;
    return readAnswer(res, id).result;
  }

  async notify(method: string): Promise<void> {
    const res = await this.send({
      url: this.creds.address,
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ jsonrpc: '2.0', method }),
    });
    checkStatus(res);
  }
}

async function open(send: Send, creds: McpCreds): Promise<{ s: Session; serverName: string }> {
  const s = new Session(send, creds);
  const init = (await s.request('initialize', {
    protocolVersion: PROTOCOL,
    capabilities: {},
    clientInfo: { name: 'VertexLumia', version: '1.0.0' },
  })) as { serverInfo?: { name?: unknown } } | undefined;
  await s.notify('notifications/initialized');
  const name = init?.serverInfo?.name;
  return { s, serverName: typeof name === 'string' ? name.slice(0, 100) : 'MCP server' };
}

export async function listMcpTools(send: Send, creds: McpCreds): Promise<{ serverName: string; tools: ToolInfo[] }> {
  const { s, serverName } = await open(send, creds);
  const tools: ToolInfo[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = (await s.request('tools/list', cursor ? { cursor } : {})) as {
      tools?: Array<{ name?: unknown; description?: unknown }>;
      nextCursor?: unknown;
    };
    for (const t of r?.tools ?? []) {
      if (typeof t.name !== 'string' || !t.name || t.name.length > 200) continue;
      tools.push({
        name: t.name,
        description: typeof t.description === 'string' ? t.description.slice(0, 500) : '',
        writeLike: isWriteLike(t.name),
      });
      if (tools.length >= MAX_TOOLS) break;
    }
    if (tools.length >= MAX_TOOLS || typeof r?.nextCursor !== 'string' || !r.nextCursor) break;
    cursor = r.nextCursor;
  }
  return { serverName, tools };
}

export async function testMcp(send: Send, creds: McpCreds): Promise<TestResult & { tools: ToolInfo[] }> {
  const { serverName, tools } = await listMcpTools(send, creds);
  return { accountLabel: serverName, tools };
}

/** An operations server is profiled by what it offers; its data is not read here. */
export async function profileMcp(send: Send, creds: McpCreds): Promise<SystemProfile> {
  const { tools } = await listMcpTools(send, creds);
  return { objects: [], tools };
}
