import { z } from 'zod';

const shortText = z.string().max(1000).catch('');
const detail = z.string().max(10_000).catch('');
const input = z.union([z.string().max(100), z.number().finite()]).optional().catch(undefined);
const item = z.object({
  title: shortText, issue: detail, stat: detail, impact: detail, fix: detail, result: detail,
  rtxt: detail, ex: detail, vol: input, auto: input, min: input, rlb: shortText, rb: input,
  rlu: shortText, ru: input, rlv: shortText, rv: input, rk: shortText,
});
const summary = z.object({
  title: shortText, sub: detail, note: detail,
  a: z.object({ rate: input, fteH: input }).optional(),
  items: z.array(item).max(100),
});

export function readReferenceSummary(html: string): z.infer<typeof summary> | null {
  const state = /<script\b[^>]*\bid=["']state["'][^>]*>([\s\S]*?)<\/script>/i.exec(html)?.[1];
  if (!state) return null;
  try {
    const parsed = summary.safeParse(JSON.parse(state)?.sum);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
