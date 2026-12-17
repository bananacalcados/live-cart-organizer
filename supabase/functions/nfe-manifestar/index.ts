// Edge function: nfe-manifestar
// Envia a manifestação do destinatário de uma NF-e recebida (registro oficial na SEFAZ), pelo Brasil NFe.
// Body: { nfe_received_id, tipo: ciencia | confirmacao | desconhecimento | nao_realizada, justificativa? }
// Só roda por ação de um usuário logado: ciência/confirmação para Estoque ou admin; as negativas só admin.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { z } from "https://esm.sh/zod@3.23.8";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { verifiedIdentity, withAccessLog } from "../_shared/withAccessLog.ts";
import { requireAuth } from "../_shared/requireAuth.ts";
import { BRASILNFE_FISCAL, MANIFEST, manifestOutcome, manifestPayload } from "../_shared/fiscal/nfe-recebidas.ts";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const Body = z.object({
  nfe_received_id: z.string().uuid(),
  tipo: z.enum(["ciencia", "confirmacao", "desconhecimento", "nao_realizada"]),
  justificativa: z.string().trim().max(255).optional().nullable(),
}).strict();

Deno.serve(withAccessLog("nfe-manifestar", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ ok: false, error: "Método não permitido" }, 405);

  let raw: unknown; try { raw = await req.json(); } catch { raw = null; }
  const parsed = Body.safeParse(raw);
  if (!parsed.success) return json({ ok: false, error: parsed.error.flatten().fieldErrors }, 400);
  const { nfe_received_id, tipo, justificativa } = parsed.data;
  const kind = MANIFEST[tipo];

  // Manifestação nunca é automática: exige pessoa logada (chamada interna e cron não passam).
  const identity = await verifiedIdentity(req);
  if (!identity) return json({ error: "Unauthorized" }, 401);
  const denied = await requireAuth(req, kind.adminOnly ? [] : ["inventory", "management"], kind.adminOnly);
  if (denied) return denied;

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: nfe } = await supabase.from("nfe_received")
    .select("id, chave_acesso, manifestacao_status, companies(id, ambiente_nfe, brasilnfe_token)").eq("id", nfe_received_id).maybeSingle();
  if (!nfe) return json({ ok: false, error: "Nota não encontrada" }, 404);
  const company = nfe.companies as any;
  if (!company?.brasilnfe_token) return json({ ok: false, error: "Empresa sem token do Brasil NFe" }, 400);
  if (nfe.manifestacao_status === tipo) return json({ ok: false, error: "Esta manifestação já foi registrada para a nota." }, 409);
  if (tipo === "ciencia" && nfe.manifestacao_status !== "pendente") {
    return json({ ok: false, error: "A nota já tem uma manifestação definitiva; a ciência não se aplica mais." }, 409);
  }

  let reqPayload: Record<string, unknown>;
  try { reqPayload = manifestPayload(tipo, nfe.chave_acesso, company.ambiente_nfe === "producao", justificativa); }
  catch (e) { return json({ ok: false, error: (e as Error).message }, 400); }

  // Uma tentativa sem resposta fica registrada como incerta e trava novo envio: reenviar às cegas
  // poderia registrar o evento duas vezes na SEFAZ.
  const { data: incerto } = await supabase.from("nfe_received_events").select("id")
    .eq("nfe_received_id", nfe.id).eq("event_type", tipo).eq("status", "incerto").limit(1);
  if (incerto?.length) return json({ ok: false, error: "Há um envio anterior sem resposta para esta nota. Confira no histórico antes de tentar de novo." }, 409);

  let respBody: any = null, httpOk = false, transport: string | null = null;
  try {
    const resp = await fetch(`${BRASILNFE_FISCAL}/ManifestarNotaFiscal`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Token": company.brasilnfe_token },
      body: JSON.stringify(reqPayload),
      signal: AbortSignal.timeout(45000),
    });
    httpOk = resp.ok;
    const text = await resp.text();
    try { respBody = JSON.parse(text); } catch { respBody = { raw: text.slice(0, 500) }; }
  } catch (e) { transport = (e as Error).message.slice(0, 200); }

  const outcome = manifestOutcome(httpOk, respBody);
  const status = transport ? "incerto" : outcome.ok ? "ok" : "erro";
  await supabase.from("nfe_received_events").insert({
    nfe_received_id: nfe.id, event_type: tipo, status, protocolo: outcome.protocolo,
    justificativa: justificativa || null, request_payload: reqPayload,
    response_payload: transport ? { transport } : respBody, performed_by: identity.userId,
    origem: "sistema", evento_codigo: kind.code, evento_data: new Date().toISOString(),
  });
  if (outcome.ok) {
    await supabase.from("nfe_received").update({
      manifestacao_status: tipo, manifestacao_data: new Date().toISOString(),
      manifestacao_protocolo: outcome.protocolo, manifestacao_justificativa: justificativa || null,
    }).eq("id", nfe.id);
  }
  if (transport) return json({ ok: false, incerto: true, error: "O Brasil NFe não respondeu. O envio ficou registrado como incerto." }, 502);
  return json({ ok: outcome.ok, protocolo: outcome.protocolo, error: outcome.ok ? null : (outcome.motivo || "A SEFAZ recusou a manifestação.") }, outcome.ok ? 200 : 422);
}));
