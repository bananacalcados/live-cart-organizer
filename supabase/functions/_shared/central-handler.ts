import { z } from 'npm:zod@3';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { CENTRAL_PENDING_TEXT } from './central-auto-reverse.ts';

const base = z.object({ token: z.string().min(32).max(128).regex(/^[A-Za-z0-9_-]+$/), type: z.enum(['troca','devolucao']) });
const resolveSchema = base.extend({ item_id: z.string().uuid().optional(), search: z.string().trim().max(100).default(''), offset: z.number().int().min(0).max(10000).default(0) });
const groupItems = z.array(z.object({ item_id: z.string().uuid(), quantity: z.number().int().min(1).max(100) })).min(1).max(20);
const submitSchema = base.extend({ items: groupItems.optional(), item_id: z.string().uuid().optional(), quantity: z.number().int().min(1).max(100).optional(), reason: z.enum(['tamanho','defeito','nao_gostou','produto_errado','outro']), detail: z.string().trim().min(3).max(1000), replacement_id: z.string().uuid().nullable().optional(), unused: z.boolean(), desired: z.string().trim().max(200).nullable().optional(), received_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() });
type Db = { rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: any; error: any }> };
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
export async function hashCentralToken(token: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2,'0')).join('');
}
/** Dependency injection lets tests exercise handlers without providers or production writes. */
export type CentralLimiter = (keys: string[], fail: boolean) => Promise<boolean>;
const GENERIC = 'Este link não está disponível. Peça um novo link à equipe.';
const BUSY = 'Muitas tentativas. Aguarde alguns minutos e tente de novo.';
export function clientIp(req: Request) {
  return (req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for')?.split(',')[0] || req.headers.get('x-real-ip') || 'unknown').trim().slice(0,64);
}
/** IP/token attempt counters in the database; any failure of the limiter itself fails closed. */
export function dbLimiter(db: Db): CentralLimiter {
  return async (keys, fail) => {
    const { data, error } = await db.rpc('central_rate_guard', { p_keys: keys, p_fail: fail });
    return !error && data === true;
  };
}
/** Public flag lives in support_settings.central_public_enabled; read errors keep the central closed. */
export function settingsFlag(db: { from: (t: string) => any }) {
  return async () => {
    const { data, error } = await db.from('support_settings').select('central_public_enabled').eq('id', true).maybeSingle();
    return !error && data?.central_public_enabled === true;
  };
}
export function centralHandler(kind: 'resolve' | 'submit', db: Db, enabled: () => Promise<boolean>, limiter: CentralLimiter = dbLimiter(db), autoReverse: (requestId: string, type: 'troca' | 'devolucao', groupKey?: string | null) => Promise<Record<string, unknown> | null> = async () => null) {
  return async (req: Request) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
    if (req.method !== 'POST') return response({ error: 'Solicitação inválida.' },405);
    try {
      if (Number(req.headers.get('content-length') || 0)>6000) return response({ error: 'Solicitação inválida.' },400);
      // Closed by flag: answer before touching tokens or counters.
      const raw = await req.json().catch(() => null);
      if (!await enabled()) {
        // Fechada: TESTE passa; link real válido vê preparação; inexistente/tipo errado/vencido é genérico.
        const tk = typeof raw?.token === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(raw.token) ? raw.token : null;
        const { data: access } = tk ? await db.rpc('central_link_access', { p_hash: await hashCentralToken(tk), p_type: typeof raw?.type === 'string' ? raw.type : '' }) : { data: null };
        if (access === 'real') return response({ error: 'A central está em preparação. Fale com a nossa equipe.' },503);
        if (access !== 'test') return response({ error: GENERIC },404);
      }
      const ipKey = 'ip:' + await hashCentralToken('central-ip:' + clientIp(req));
      const parsed = (kind==='resolve' ? resolveSchema : submitSchema).safeParse(raw);
      if (!parsed.success) {
        const ok = await limiter([ipKey], true);
        return ok ? response({ error: GENERIC },400) : response({ error: BUSY },429);
      }
      const body = parsed.data;
      const hash = await hashCentralToken(body.token);
      const keys = [ipKey, 'tk:' + hash];
      if (!await limiter(keys, false)) return response({ error: BUSY },429);
      let name = 'central_context';
      const args: Record<string, unknown> = { p_hash: hash, p_type: body.type };
      if (kind==='submit') {
        const s = submitSchema.parse(body);
        if (s.type==='devolucao' && s.replacement_id) return response({ error: 'Devolução não tem escolha de produto novo.' },400);
        if (s.items) {
          // Link agrupado (pacote com vários pedidos): vários itens num envio só.
          name='central_submit_group_atomic';
          Object.assign(args,{ p_items:s.items,p_reason:s.reason,p_detail:s.detail,p_unused:s.unused });
        } else {
        if (!s.item_id || !s.quantity) return response({ error: 'Escolha um item.' },400);
        name='central_submit_atomic';
        Object.assign(args,{ p_item:s.item_id,p_quantity:s.quantity,p_reason:s.reason,p_detail:s.detail,p_replacement:s.replacement_id ?? null,p_unused:s.unused,p_desired:s.type==='troca' ? (s.desired || null) : null,p_received_date:s.received_date ?? null });
        }
        // Sem escolha obrigatória, o banco aprova e marca "produto novo a separar"; a conferência continua obrigatória.
      } else {
        const r=resolveSchema.parse(body);
        if (r.item_id) { name='central_options'; Object.assign(args,{ p_item:r.item_id,p_search:r.search,p_limit:50,p_offset:r.offset }); }
      }
      const { data,error } = await db.rpc(name,args);
      if (error) return response({ error:'Não foi possível concluir agora. Tente novamente mais tarde.' },500);
      if (!data) {
        // Same answer for missing, expired, revoked or wrong-type links; counts as an invalid attempt.
        const ok = await limiter(keys, true);
        return ok ? response({ error: GENERIC },404) : response({ error: BUSY },429);
      }
      if (kind === 'submit' && data.id && !data.error) {
        try {
          const automatic = await autoReverse(String(data.id), body.type, typeof data.group_key === 'string' ? data.group_key : null);
          if (automatic) Object.assign(data, automatic);
        } catch {
          Object.assign(data, { status: 'escalado', reason: CENTRAL_PENDING_TEXT });
        }
      }
      return response(data,data.error ? 400 : 200);
    } catch { return response({ error:'Solicitação inválida.' },400); }
  };
}