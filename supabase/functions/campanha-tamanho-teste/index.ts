// Campanha por tamanho — "Enviar teste para mim" e "Conferir modelo": só administrador.
// Antes de qualquer envio de teste, pergunta à Meta a categoria ATUAL do modelo. Se não for utilidade (ou a consulta
// falhar), nada é enviado, a campanha fica barrada e o aviso é registrado. O teste vai só para o telefone digitado.
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { z } from "npm:zod@3";
import { withAccessLog } from "../_shared/withAccessLog.ts";
import { requireStaffOrInternal } from "../_shared/staff-or-internal.ts";
import { checkTemplateUtility } from "../_shared/template-utility.ts";

const Body = z.object({
  action: z.enum(["conferir", "preparar", "enviar"]),
  rotina_id: z.string().uuid(),
  phone: z.string().min(10).max(20).optional(),
  size: z.string().regex(/^\d{2}$/).optional(),
  components: z.array(z.record(z.unknown())).max(12).optional(),
});
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(withAccessLog("campanha-tamanho-teste", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const denied = await requireStaffOrInternal(req, [], true);
  if (denied) return denied;
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return json({ error: parsed.error.flatten().fieldErrors }, 400);
  const { action, rotina_id, phone, size, components } = parsed.data;
  const SB_URL = Deno.env.get("SUPABASE_URL")!;
  const sb = createClient(SB_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    const { data: r, error: rErr } = await sb.from("campanha_tamanho_rotinas")
      .select("id, tamanhos, template_name, template_language, whatsapp_number_id").eq("id", rotina_id).maybeSingle();
    if (rErr) throw rErr;
    if (!r) return json({ ok: false, error: "Campanha não encontrada." }, 404);
    const { data: num, error: nErr } = await sb.from("whatsapp_numbers").select("access_token, business_account_id")
      .eq("id", r.whatsapp_number_id).eq("provider", "meta").eq("is_active", true).maybeSingle();
    if (nErr) throw nErr;

    const chk = await checkTemplateUtility({ accessToken: num?.access_token || "", businessAccountId: num?.business_account_id }, r.template_name, r.template_language || "pt_BR");
    const { error: cErr } = await sb.rpc("campanha_tamanho_categoria", { p_rotina: rotina_id, p_categoria: chk.ok ? "UTILITY" : chk.failed || chk.category === "UTILITY" ? null : chk.category, p_detalhe: chk.reason });
    if (cErr) throw cErr;
    if (!chk.ok) {
      return json({ ok: false, blocked: true, failed: chk.failed, category: chk.category, status: chk.status,
        error: chk.failed ? "Não foi possível conferir a categoria do modelo na Meta. Nada foi enviado." : "Este modelo não é de utilidade na Meta agora. Nada foi enviado e a campanha ficou barrada." });
    }
    if (action === "conferir") return json({ ok: true, category: chk.category, status: chk.status });

    if (!phone || !size || !(r.tamanhos || []).includes(size)) return json({ ok: false, error: "Informe o telefone e um número da campanha." }, 400);
    const auth = req.headers.get("Authorization") || "";
    // "preparar": cria o teste individual (fora da medição e da cota) e devolve o código do link de teste.
    if (action === "preparar") {
      const { data: userData } = await sb.auth.getUser(auth.replace(/^Bearer\s+/i, ""));
      const { data: t, error: tErr } = await sb.rpc("campanha_tamanho_op", {
        p_acao: "teste", p: { id: rotina_id, telefone: phone, tamanho: size }, p_ator: `admin:${userData?.user?.id || "interno"}`,
      });
      if (tErr) return json({ ok: false, error: tErr.message }, 400);
      return json({ ok: true, token: (t as any)?.token, slug: (t as any)?.slug });
    }
    // Mesma função de envio de modelo de sempre, com a sessão de quem pediu o teste.
    const res = await fetch(`${SB_URL}/functions/v1/meta-whatsapp-send-template`, {
      method: "POST",
      headers: { apikey: req.headers.get("apikey") || "", Authorization: auth, "Content-Type": "application/json" },
      body: JSON.stringify({ phone: phone.replace(/\D/g, ""), templateName: r.template_name, language: r.template_language, whatsappNumberId: r.whatsapp_number_id,
        components: components?.length ? components : undefined }),
    });
    const out = await res.json().catch(() => null) as any;
    if (!out?.success) return json({ ok: false, error: out?.error || out?.details?.error?.message || "Falha no envio do teste." });
    return json({ ok: true, category: chk.category });
  } catch (e) {
    console.error("[campanha-tamanho-teste]", e);
    return json({ ok: false, error: "falha" }, 500);
  }
}));
