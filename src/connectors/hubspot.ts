import { ConnectorError, getJson, type Send } from './http.js';
import { fillRates, type ProfileObject, type ProfileSample, type SystemProfile, type TestResult } from './types.js';

export const HUBSPOT_API = 'https://api.hubapi.com';
const OBJECTS = ['contacts', 'companies', 'deals', 'tickets'] as const;
const PIPELINE_OBJECTS = new Set(['deals', 'tickets']);
const SAMPLE = 100;
const FREE_TEXT_TYPES = new Set(['textarea', 'html', 'rich_text']);

const auth = (token: string) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });

export async function testHubspot(send: Send, token: string): Promise<TestResult> {
  const d = await getJson<{ portalId?: number }>(send, { url: `${HUBSPOT_API}/account-info/v3/details`, headers: auth(token) });
  if (typeof d.portalId !== 'number') throw new ConnectorError('bad_response');
  return { accountLabel: `HubSpot account ${d.portalId}` };
}

type Prop = {
  name: string;
  label?: string;
  type?: string;
  fieldType?: string;
  hidden?: boolean;
  options?: Array<{ label?: string; value?: string; hidden?: boolean }>;
};

export async function profileHubspot(send: Send, token: string, sample?: ProfileSample): Promise<SystemProfile> {
  const objects: ProfileObject[] = [];
  for (const obj of OBJECTS) {
    if (sample?.includeObject && !sample.includeObject(obj)) continue;
    let props: Prop[];
    try {
      props = (await getJson<{ results: Prop[] }>(send, { url: `${HUBSPOT_API}/crm/v3/properties/${obj}`, headers: auth(token) })).results;
    } catch (e) {
      // A token without the scope for one object still profiles the others.
      if (e instanceof ConnectorError && (e.code === 'forbidden' || e.code === 'not_found')) continue;
      throw e;
    }
    props = (props ?? []).filter((p) => p && typeof p.name === 'string' && !p.hidden);
    const names = props.filter((p) => !sample || sample.canRead(obj, {
      name: p.name, type: p.fieldType ?? p.type ?? 'unknown', freeText: FREE_TEXT_TYPES.has(p.fieldType ?? ''),
    })).map((p) => p.name);
    const search = await getJson<{ total?: number; results?: Array<{ properties?: Record<string, unknown> }> }>(send, {
      url: `${HUBSPOT_API}/crm/v3/objects/${obj}/search`,
      method: 'POST',
      headers: auth(token),
      body: JSON.stringify({ limit: sample ? (names.length ? sample.size : 1) : SAMPLE, properties: names }),
    });
    const records = (search.results ?? []).map((r) => r.properties ?? {});
    if (names.length) sample?.capture(obj, names, records);
    const fill = fillRates(records, names);
    const o: ProfileObject = {
      name: obj,
      label: obj[0]!.toUpperCase() + obj.slice(1),
      count: typeof search.total === 'number' ? search.total : null,
      sampled: records.length,
      fields: props.map((p) => {
        const values = (p.options ?? []).filter((x) => !x.hidden).map((x) => String(x.label ?? x.value ?? '')).filter(Boolean);
        return {
          name: p.name,
          label: p.label ?? p.name,
          type: p.fieldType ?? p.type ?? 'unknown',
          fill: fill.get(p.name) ?? null,
          ...(values.length ? { values: values.slice(0, 50) } : {}),
          freeText: FREE_TEXT_TYPES.has(p.fieldType ?? ''),
        };
      }),
    };
    if (PIPELINE_OBJECTS.has(obj)) {
      try {
        const pl = await getJson<{ results?: Array<{ label?: string; stages?: Array<{ label?: string }> }> }>(send, {
          url: `${HUBSPOT_API}/crm/v3/pipelines/${obj}`,
          headers: auth(token),
        });
        o.pipelines = (pl.results ?? []).map((x) => ({
          name: String(x.label ?? ''),
          stages: (x.stages ?? []).map((s) => String(s.label ?? '')),
        }));
      } catch (e) {
        if (!(e instanceof ConnectorError && (e.code === 'forbidden' || e.code === 'not_found'))) throw e;
      }
    }
    objects.push(o);
  }
  const relationships: NonNullable<SystemProfile['relationships']> = [];
  if (sample?.includeRelationships) {
    for (const [index, from] of objects.entries()) {
      for (const to of objects.slice(index + 1)) {
        try {
          const labels = await getJson<{ results?: Array<{ typeId?: unknown; label?: unknown }> }>(send, {
            url: `${HUBSPOT_API}/crm/v4/associations/${from.name}/${to.name}/labels`, headers: auth(token),
          });
          for (const entry of labels.results ?? []) {
            if (typeof entry.typeId !== 'number') continue;
            relationships.push({ fromObject: from.name, toObject: to.name, typeId: entry.typeId,
              label: typeof entry.label === 'string' ? entry.label.slice(0, 200) : null });
          }
        } catch (error) {
          if (!(error instanceof ConnectorError && ['not_found', 'forbidden'].includes(error.code))) throw error;
        }
      }
    }
  }
  return relationships.length ? { objects, relationships } : { objects };
}
