import { checkStatus, ConnectorError, type HttpResponse, type Send } from './http.js';
import { fillRates, type ProfileField, type ProfileSample, type SystemProfile, type TestResult, type ToolInfo } from './types.js';
import { z } from 'zod';
import { isWriteLike } from './writeLike.js';

/** A small MCP client over Streamable HTTP. Sampling calls are restricted to known read contracts. */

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

type McpTool = ToolInfo & { inputProperties: string[] };

async function getTools(s: Session): Promise<McpTool[]> {
  const tools: McpTool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = (await s.request('tools/list', cursor ? { cursor } : {})) as {
      tools?: Array<{ name?: unknown; description?: unknown; inputSchema?: { properties?: Record<string, unknown> }; annotations?: { readOnlyHint?: boolean } }>;
      nextCursor?: unknown;
    };
    for (const t of r?.tools ?? []) {
      if (typeof t.name !== 'string' || !t.name || t.name.length > 200) continue;
      tools.push({
        name: t.name,
        description: typeof t.description === 'string' ? t.description.slice(0, 500) : '',
        writeLike: isWriteLike(t.name) || t.annotations?.readOnlyHint === false,
        inputProperties: Object.keys(t.inputSchema?.properties ?? {}),
      });
      if (tools.length >= MAX_TOOLS) break;
    }
    if (tools.length >= MAX_TOOLS || typeof r?.nextCursor !== 'string' || !r.nextCursor) break;
    cursor = r.nextCursor;
  }
  return tools;
}

const publicTool = ({ name, description, writeLike }: McpTool): ToolInfo => ({ name, description, writeLike });

export async function listMcpTools(send: Send, creds: McpCreds): Promise<{ serverName: string; tools: ToolInfo[] }> {
  const { s, serverName } = await open(send, creds);
  return { serverName, tools: (await getTools(s)).map(publicTool) };
}

export async function testMcp(send: Send, creds: McpCreds): Promise<TestResult & { tools: ToolInfo[] }> {
  const { serverName, tools } = await listMcpTools(send, creds);
  return { accountLabel: serverName, tools };
}

const mcpField = z.object({ name: z.string().max(200), label: z.string().max(300).optional(), type: z.string().max(100),
  freeText: z.boolean().optional(), references: z.array(z.string().max(200)).max(30).optional() });
const mcpObjects = z.object({ objects: z.array(z.object({ name: z.string().max(200), label: z.string().max(300).optional(),
  count: z.number().int().nonnegative().optional(), fields: z.array(mcpField).max(1000).default([]) })).max(500) });
const mcpRows = z.object({ records: z.array(z.record(z.string(), z.unknown())).max(100) });
const recordsResult = z.array(z.record(z.string(), z.unknown())).max(100);
const providerIndex = z.array(z.object({ name: z.string().max(200).optional(), apiName: z.string().max(200).optional(),
  objectType: z.string().max(200).optional(), label: z.string().max(300).optional(), readable: z.boolean().optional(),
  canRead: z.boolean().optional() })).max(500);

async function toolResult(session: Session, name: string, args: Record<string, unknown>): Promise<unknown> {
  const result = await session.request('tools/call', { name, arguments: args }) as {
    isError?: boolean; structuredContent?: unknown; content?: Array<{ type?: string; text?: string }>;
  };
  if (!result || result.isError) throw new ConnectorError('bad_response');
  if (result.structuredContent) return result.structuredContent;
  const text = result.content?.find((part) => part.type === 'text' && typeof part.text === 'string')?.text;
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    throw new ConnectorError('bad_response');
  }
}

export async function profileMcp(send: Send, creds: McpCreds, sampling?: ProfileSample, allowed?: ReadonlySet<string>): Promise<SystemProfile> {
  const { s } = await open(send, creds);
  const offered = await getTools(s);
  const tools = offered.map(publicTool);
  const canUse = (name: string) => tools.some((t) => t.name === name && !t.writeLike) && (!allowed || allowed.has(name));
  const builtInHubSpot = creds.address === 'https://mcp.hubspot.com/';
  const builtInSalesforce = new URL(creds.address).hostname === 'api.salesforce.com';
  const discover = builtInHubSpot ? 'discover_hubspot_schema' : builtInSalesforce ? 'getObjectSchema' : 'vertex_list_objects';
  if (!canUse(discover)) return { objects: [], tools };
  const raw = await toolResult(s, discover, {});
  const normalized = mcpObjects.safeParse(raw);
  let catalog: z.infer<typeof mcpObjects>['objects'];
  if (normalized.success) catalog = normalized.data.objects;
  else if (builtInHubSpot || builtInSalesforce) {
    const wrapped = raw as { objects?: unknown; objectTypes?: unknown; sobjects?: unknown } | null;
    const index = providerIndex.safeParse(wrapped?.objects ?? wrapped?.objectTypes ?? wrapped?.sobjects ?? raw);
    if (!index.success) return { objects: [], tools };
    catalog = index.data.flatMap((object) => {
      const name = object.apiName ?? object.objectType ?? object.name;
      return name && object.readable !== false && object.canRead !== false ? [{ name, label: object.label, fields: [] }] : [];
    });
  } else throw new ConnectorError('bad_response');

  const objects: SystemProfile['objects'] = [];
  const supportedInput = (tool: string, keys: string[]) => offered.some((item) => item.name === tool && keys.every((key) => item.inputProperties.includes(key)));
  // Keep the full discovery list, with a bounded number of detail/sample calls per request.
  for (const [index, object] of catalog.entries()) {
    let definitions = object.fields;
    const explore = sampling?.includeObject ? sampling.includeObject(object.name) : index < 20;
    if (explore && !definitions.length && builtInHubSpot && canUse('get_properties') && supportedInput('get_properties', ['objectType'])) {
      const metadata = await toolResult(s, 'get_properties', { objectType: object.name }) as { properties?: unknown; results?: unknown } | null;
      const parsed = z.array(mcpField).max(1000).safeParse(metadata?.properties ?? metadata?.results ?? metadata);
      if (parsed.success) definitions = parsed.data;
    }
    if (explore && !definitions.length && builtInSalesforce && supportedInput(discover, ['object-name'])) {
      const metadata = await toolResult(s, discover, { 'object-name': object.name }) as { fields?: unknown } | null;
      const parsed = z.array(mcpField).max(1000).safeParse(metadata?.fields);
      if (parsed.success) definitions = parsed.data;
    }
    const fields: ProfileField[] = definitions.map((field) => ({ ...field, label: field.label ?? field.name,
      freeText: field.freeText ?? /text(area)?|html|string/i.test(field.type), fill: null }));
    const selected = sampling && explore ? fields.filter((field) => sampling.canRead(object.name, field)).slice(0, 30).map((field) => field.name) : [];
    let records: Array<Record<string, unknown>> = [];
    if (sampling && selected.length) {
      let rawRecords: unknown;
      if (canUse('vertex_read_records')) {
        rawRecords = await toolResult(s, 'vertex_read_records', { object: object.name, fields: selected, limit: sampling.size });
      } else if (builtInHubSpot && canUse('search_crm_objects') && supportedInput('search_crm_objects', ['objectType', 'properties', 'limit'])) {
        const raw = await toolResult(s, 'search_crm_objects', { objectType: object.name, properties: selected, limit: sampling.size }) as { results?: Array<{ properties?: unknown }> } | null;
        rawRecords = Array.isArray(raw?.results) ? raw.results.map((row) => row.properties) : raw;
      } else if (builtInSalesforce && canUse('soqlQuery') && supportedInput('soqlQuery', ['query'])
        && [object.name, ...selected].every((name) => /^[a-zA-Z][a-zA-Z0-9_]*$/.test(name))) {
        const query = `SELECT ${selected.join(', ')} FROM ${object.name} WHERE Id != null LIMIT ${sampling.size}`;
        rawRecords = await toolResult(s, 'soqlQuery', { query });
      }
      if (rawRecords !== undefined) {
        const response = mcpRows.safeParse(rawRecords);
        const array = recordsResult.safeParse(rawRecords);
        if (response.success) records = response.data.records;
        else if (array.success) records = array.data;
        else if (!builtInHubSpot && !builtInSalesforce) throw new ConnectorError('bad_response');
      }
      records = records.slice(0, sampling.size);
      sampling.capture(object.name, selected, records);
      const fill = fillRates(records, selected);
      for (const field of fields) field.fill = fill.get(field.name) ?? null;
    }
    objects.push({ name: object.name, label: object.label ?? object.name, count: object.count ?? null, sampled: records.length, fields });
  }
  return { objects, tools };
}
