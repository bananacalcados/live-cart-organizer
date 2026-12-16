// Ofertas por tamanho: trata o toque nos botões "quero receber / não quero" do template.
// Chamada só de dentro (webhook oficial do WhatsApp). A chave do evento (size_offer_buttons_enabled)
// é conferida no banco; com ela desligada nada acontece. Nunca repete envio: a reserva é feita antes.
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { z } from "npm:zod@3";
import { withAccessLog } from "../_shared/withAccessLog.ts";
import { requireStaffOrInternal } from "../_shared/staff-or-internal.ts";
import { internalCallHeaders } from "../_shared/requireAuth.ts";
import { phoneKey } from "../_shared/blocked-guard.ts";
import { registerOptOut } from "../_shared/opt-out.ts";
import { classifyOfferButton, offerVitrineUrl } from "../_shared/size-offer.ts";

const Body = z.object({
  phone: z.string().min(8).max(30),
  text: z.string().max(200).nullish(),
  payload: z.string().max(200).nullish(),
  whatsapp_number_id: z.string().uuid().nullish(),
  message_id: z.string().min(1).max(200),
});
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(withAccessLog("campanha-oferta-botao", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const denied = await requireStaffOrInternal(req, [], true);
  if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return json({ error: parsed.error.flatten().fieldErrors }, 400);
  const { phone, text, payload, whatsapp_number_id, message_id } = parsed.data;

  const kind = classifyOfferButton(text, payload);
  if (!kind) return json({ ok: true, handled: false, reason: "nao_e_botao_de_oferta" });

  const SB_URL = Deno.env.get("SUPABASE_URL")!;
  const sb = createClient(SB_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    if (!whatsapp_number_id) return json({ok:true,handled:false,reason:"sem_instancia"});
    const {data:incoming,error:incomingError}=await sb.from("whatsapp_messages").select("phone,message,direction,button_payload,whatsapp_number_id").eq("message_id",message_id).eq("whatsapp_number_id",whatsapp_number_id).eq("direction","incoming").limit(1).maybeSingle();
    if(incomingError) throw incomingError;
    if(!incoming || phoneKey(incoming.phone)!==phoneKey(phone) || classifyOfferButton(incoming.message,incoming.button_payload)!==kind) return json({ok:true,handled:false,reason:"resposta_nao_comprovada"});
    // A resposta só pode sair na instância explicitamente configurada neste evento.
    const {data: member,error: memberError}=await sb.from("campanha_oferta_publico").select("event_id").eq("phone_key", phoneKey(phone)).eq("grupo","envio").order("created_at",{ascending:false}).limit(1).maybeSingle();
    if(memberError) throw memberError;
    if(!member) return json({ok:true,handled:false,reason:"sem_campanha"});
    const {data: ev}=await sb.from("events").select("whatsapp_number_id").eq("id",member.event_id).maybeSingle();
    if(ev?.whatsapp_number_id!==whatsapp_number_id) return json({ok:true,handled:false,reason:"instancia_diferente"});
    const { data: claim, error } = await sb.rpc("campanha_oferta_botao_claim", { p_phone: phone, p_kind: kind, p_message_id: message_id });
    if (error) throw error;
    const c = (claim || {}) as any;
    if (c.action !== "send_link" && c.action !== "opt_out") return json({ ok: true, handled: false, reason: c.reason || "sem_acao" });
    if (!whatsapp_number_id) return json({ ok: true, handled: false, reason: "sem_instancia" });

    let message = "";
    if (c.action === "opt_out") {
      // Teste individual não grava descadastro real, para o número de teste continuar recebendo.
      if (!c.is_test) {
        const registered=await registerOptOut(sb as any, phone, { keyword: String(text || "não quero receber").slice(0, 60), whatsappNumberId: whatsapp_number_id, source: "botao_oferta" });
        if(!registered) return json({ok:false,error:"descadastro_nao_gravado"},503);
      }
      if (!c.first) return json({ ok: true, handled: true, action: "opt_out", repeated: true });
      message = c.is_test
        ? "Combinado! (teste) Aqui o descadastro seria gravado e você não receberia mais ofertas."
        : "Combinado! Não vou mais te mandar ofertas por aqui. 💛";
    } else {
      let url = offerVitrineUrl(String(c.slug), c.size ? String(c.size) : null, c.code ? String(c.code) : null);
      if(c.is_test) url += `${url.includes("?") ? "&" : "?"}t=${c.member_id}`;
      message = `Oba! 😍 Separei as ofertas do seu número (${c.size}):\n${url}\n\nSe você calça outro número, é só trocar lá na página.`;
    }

    const headers = await internalCallHeaders();
    const r = await fetch(`${SB_URL}/functions/v1/meta-whatsapp-send`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ phone, message, whatsapp_number_id }),
    });
    const sendBody = await r.text();
    if (!r.ok) console.error(`[campanha-oferta-botao] envio falhou [${r.status}]: ${sendBody.slice(0, 400)}`);
    return json({ ok: true, handled: true, action: c.action, sent: r.ok, is_test: !!c.is_test });
  } catch (e) {
    console.error("[campanha-oferta-botao]", e);
    return json({ ok: false, error: "falha" }, 500);
  }
}));
