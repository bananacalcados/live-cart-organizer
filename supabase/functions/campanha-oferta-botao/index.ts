// Ofertas por tamanho: trata a resposta da cliente ao template — botões "quero receber / não quero" e,
// só em campanha com "enviar fotos", resposta escrita positiva ("sim", "quero", "pode mandar", 👍).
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
import { classifyOfferButton, classifyOfferText, isExplicitOfferOptOut, launchPhotosClosing, offerLinkMessage, offerPhotoCaption, offerPhotosClosing, offerVitrineUrl, offerWindowOpen } from "../_shared/size-offer.ts";

const Body = z.object({
  phone: z.string().min(8).max(30),
  text: z.string().max(200).nullish(),
  payload: z.string().max(200).nullish(),
  whatsapp_number_id: z.string().uuid().nullish(),
  message_id: z.string().min(1).max(200),
  source: z.enum(["button", "text"]).nullish(),
});
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PHOTO_GAP_MS = 2500;

Deno.serve(withAccessLog("campanha-oferta-botao", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const denied = await requireStaffOrInternal(req, [], true);
  if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return json({ error: parsed.error.flatten().fieldErrors }, 400);
  const { phone, text, payload, whatsapp_number_id, message_id } = parsed.data;
  const isText = parsed.data.source === "text";

  const SB_URL = Deno.env.get("SUPABASE_URL")!;
  const sb = createClient(SB_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  // Botão: primeiro a configuração da campanha (qual botão aceita e qual descadastra); sem configuração, os textos de sempre.
  const buttonKind = async (t: unknown, p: unknown): Promise<"quero" | "nao_quero" | null> => {
    if (whatsapp_number_id) {
      const { data, error } = await sb.rpc("campanha_oferta_botao_tipo", { p_phone: phone, p_whatsapp_number_id: whatsapp_number_id, p_text: String(t ?? "") });
      if (error) throw error;
      if (data === "quero" || data === "nao_quero") return data;
    }
    return classifyOfferButton(t, p);
  };
  try {
    const kind = isText ? classifyOfferText(text) : await buttonKind(text, payload);
    if (!kind) return json({ ok: true, handled: false, reason: "nao_e_botao_de_oferta" });
    if (!whatsapp_number_id) return json({ok:true,handled:false,reason:"sem_instancia"});
    const {data:incoming,error:incomingError}=await sb.from("whatsapp_messages").select("phone,message,direction,button_payload,whatsapp_number_id,created_at").eq("message_id",message_id).eq("whatsapp_number_id",whatsapp_number_id).eq("direction","incoming").limit(1).maybeSingle();
    if(incomingError) throw incomingError;
    const proven = !!incoming && phoneKey(incoming.phone)===phoneKey(phone) && (isText
      ? !incoming.button_payload && classifyOfferText(incoming.message)===kind
      : (await buttonKind(incoming.message,incoming.button_payload))===kind);
    if(!proven) return json({ok:true,handled:false,reason:"resposta_nao_comprovada"});
    // A resposta só pode sair na instância explicitamente configurada neste evento.
    const {data: member,error: memberError}=await sb.from("campanha_oferta_publico").select("event_id").eq("phone_key", phoneKey(phone)).eq("grupo","envio").order("created_at",{ascending:false}).limit(1).maybeSingle();
    if(memberError) throw memberError;
    if(!member) return json({ok:true,handled:false,reason:"sem_campanha"});
    const {data: ev}=await sb.from("events").select("whatsapp_number_id").eq("id",member.event_id).maybeSingle();
    if(ev?.whatsapp_number_id!==whatsapp_number_id) return json({ok:true,handled:false,reason:"instancia_diferente"});

    if (isText) {
      // Texto só vale para quem recebeu a campanha há pouco, ainda não respondeu, e se esta for a PRIMEIRA
      // mensagem dela depois da campanha. Qualquer outra situação fica para a equipe responder.
      const { data: pend, error: pendError } = await sb.rpc("campanha_oferta_texto_pendente", { p_phone: phone, p_whatsapp_number_id: whatsapp_number_id });
      if (pendError) throw pendError;
      if (!(pend as any)?.ok) return json({ ok: true, handled: false, reason: "texto_sem_campanha_pendente" });
      const { data: since, error: sinceError } = await sb.from("whatsapp_messages").select("message_id")
        .eq("phone", incoming!.phone).eq("whatsapp_number_id", whatsapp_number_id).eq("direction", "incoming")
        .gte("created_at", (pend as any).desde).order("created_at", { ascending: false }).limit(2);
      if (sinceError) throw sinceError;
      if ((since || []).length !== 1 || since![0].message_id !== message_id) return json({ ok: true, handled: false, reason: "texto_nao_e_a_primeira_resposta" });
    }
    // Mensagem livre só dentro da conversa aberta pela resposta dela; fora disso não envia nada.
    if (kind === "quero" && !offerWindowOpen(incoming!.created_at, Date.now())) return json({ ok: true, handled: false, reason: "janela_fechada" });

    const { data: claim, error } = await sb.rpc("campanha_oferta_botao_claim", { p_phone: phone, p_kind: kind, p_message_id: message_id });
    if (error) throw error;
    const c = (claim || {}) as any;
    if (c.action !== "send_link" && c.action !== "opt_out" && c.action !== "skip") return json({ ok: true, handled: false, reason: c.reason || "sem_acao" });
    // "Não quis desta vez": só fica registrado (o servidor já marcou). Ela segue no rodízio normal e nenhuma mensagem sai.
    // Pedido explícito de sair continua descadastrando, como o PARAR.
    if (c.action === "skip" && !isExplicitOfferOptOut(text)) return json({ ok: true, handled: true, action: "skip", is_test: !!c.is_test });
    if (c.action === "skip") c.action = "opt_out";

    const headers = { ...(await internalCallHeaders()), "Content-Type": "application/json" };
    const send = async (body: Record<string, unknown>) => {
      const r = await fetch(`${SB_URL}/functions/v1/meta-whatsapp-send`, { method: "POST", headers, body: JSON.stringify({ phone, whatsapp_number_id, ...body }) });
      const out = await r.json().catch(() => null) as any;
      if (!r.ok) console.error(`[campanha-oferta-botao] envio falhou [${r.status}]: ${JSON.stringify(out).slice(0, 400)}`);
      return { ok: r.ok && !!out?.messageId, status: r.status, messageId: out?.messageId as string | undefined, error: r.ok ? null : JSON.stringify(out?.details || out).slice(0, 300) };
    };

    if (c.action === "opt_out") {
      // Teste individual não grava descadastro real, para o número de teste continuar recebendo.
      if (!c.is_test) {
        const registered=await registerOptOut(sb as any, phone, { keyword: String(text || "não quero receber").slice(0, 60), whatsappNumberId: whatsapp_number_id, source: "botao_oferta" });
        if(!registered) return json({ok:false,error:"descadastro_nao_gravado"},503);
      }
      if (!c.first) return json({ ok: true, handled: true, action: "opt_out", repeated: true });
      const r = await send({ message: c.is_test
        ? "Combinado! (teste) Aqui o descadastro seria gravado e você não receberia mais ofertas."
        : "Combinado! Não vou mais te mandar ofertas por aqui. 💛" });
      return json({ ok: true, handled: true, action: "opt_out", sent: r.ok, is_test: !!c.is_test });
    }

    const isLaunch = c.assunto === "lancamento";
    const slug = String(c.slug), size = c.size ? String(c.size) : null, code = c.code ? String(c.code) : null;
    let allUrl = isLaunch ? "" : offerVitrineUrl(slug, size, code);
    if (c.is_test && !isLaunch) allUrl += `${allUrl.includes("?") ? "&" : "?"}t=${c.member_id}`;

    // Opção da campanha "enviar fotos": reserva os produtos antes de enviar. Qualquer falha aqui cai no link de sempre.
    let photos: any[] = [];
    const { data: plan, error: planError } = await sb.rpc("campanha_oferta_fotos_reservar", { p_member_id: c.member_id, p_tipo: isText ? "texto" : "botao" });
    if (planError) console.error("[campanha-oferta-botao] reserva das fotos falhou:", planError.message);
    else if ((plan as any)?.modo === "fotos") photos = (plan as any).fotos || [];

    let sentPhotos = 0;
    if (photos.length) {
      let failures = 0;
      for (let i = 0; i < photos.length && failures < 2; i++) {
        if (i > 0) await sleep(PHOTO_GAP_MS);
        const fotoId = photos[i].id as string;
        // Preço e lote conferidos na hora de cada foto.
        const { data: chk } = await sb.rpc("campanha_oferta_foto_conferir", { p_foto_id: fotoId });
        const row = chk as any;
        if (!row?.ok) continue;
        const caption = offerPhotoCaption(row);
        // Marca como incerto ANTES de chamar: sem confirmação do WhatsApp a foto nunca é reenviada.
        const { data: mine } = await sb.from("campanha_oferta_fotos").update({ status: "incerto" }).eq("id", fotoId).eq("status", "reservado").select("id");
        if (!mine?.length) continue;
        const r = await send({ type: "image", mediaUrl: row.imagem, caption });
        if (r.ok) {
          sentPhotos++; failures = 0;
          await sb.from("campanha_oferta_fotos").update({ status: "enviado", message_id: r.messageId, sent_at: new Date().toISOString() }).eq("id", fotoId);
          // Aparece na conversa para a equipe atender quem responder na foto.
          await sb.from("whatsapp_messages").insert({ phone: incoming!.phone, message: caption, direction: "outgoing", status: "sent", message_id: r.messageId,
            media_type: "image", media_url: row.imagem, is_group: false, whatsapp_number_id });
        } else {
          failures++;
          // Recusa clara do WhatsApp (4xx) = não saiu. Sem resposta clara continua "incerto".
          if (r.status >= 400 && r.status < 500) await sb.from("campanha_oferta_fotos").update({ status: "falhou", erro: r.error }).eq("id", fotoId);
        }
      }
      await sb.rpc("campanha_oferta_fotos_fechar", { p_member_id: c.member_id });
      if (sentPhotos > 0) await sleep(PHOTO_GAP_MS);
    }

    // Lançamento não tem vitrine de oferta: sem foto enviada não há o que mandar; a resposta dela fica para a equipe.
    if (isLaunch && sentPhotos === 0) return json({ ok: true, handled: false, reason: "lancamento_sem_fotos", is_test: !!c.is_test });
    const message = isLaunch ? launchPhotosClosing(size, c.link ? String(c.link) : null)
      : sentPhotos > 0
      ? offerPhotosClosing(size, allUrl)
      : offerLinkMessage(size, allUrl);
    const last = await send({ message });
    if (last.ok && sentPhotos > 0) {
      await sb.from("whatsapp_messages").insert({ phone: incoming!.phone, message, direction: "outgoing", status: "sent", message_id: last.messageId, is_group: false, whatsapp_number_id });
    }
    return json({ ok: true, handled: true, action: sentPhotos > 0 ? "send_photos" : "send_link", photos: sentPhotos, sent: last.ok, is_test: !!c.is_test });
  } catch (e) {
    console.error("[campanha-oferta-botao]", e);
    return json({ ok: false, error: "falha" }, 500);
  }
}));
