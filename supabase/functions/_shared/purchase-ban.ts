import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { isPurchaseOperation, purchaseRequestIdentity, PURCHASE_BAN_PUBLIC_MESSAGE } from './purchase-ban-policy.ts';

/** Pre-provider enforcement. Never wraps webhooks/refunds or changes existing auth checks. */
export async function guardPurchaseRequest(req: Request, surface: 'payment' | 'point' | 'split' | 'checkout' = 'payment'): Promise<Response | null> {
  if (req.method === 'OPTIONS' || req.method === 'GET') return null;
  const body = await req.clone().json().catch(() => null);
  if (!body || !isPurchaseOperation(body, surface)) return null; // The endpoint retains its own input validation.
  const url = Deno.env.get('SUPABASE_URL'), key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const deny = (status: number) => new Response(JSON.stringify({ error: PURCHASE_BAN_PUBLIC_MESSAGE, code: 'PURCHASE_UNAVAILABLE', success: false }), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  if (!url || !key) return deny(503);
  const sb = createClient(url, key);
  const args = purchaseRequestIdentity(body);
  // Split charges carry only splitId; read its persisted owner before checking.
  if (surface === 'split' && typeof body.splitId === 'string') {
    const { data: split, error: splitError } = await sb.from('payment_splits').select('order_id,sale_id').eq('id', body.splitId).maybeSingle();
    if (splitError || !split) return deny(503);
    args.p_order_id = split.order_id; args.p_sale_id = split.sale_id;
  }
  const { data, error } = await sb.rpc('purchase_ban_blocked', args);
  if (error) { console.error('[purchase-ban] verification unavailable', error.code); return deny(503); }
  return data === true ? deny(403) : null;
}