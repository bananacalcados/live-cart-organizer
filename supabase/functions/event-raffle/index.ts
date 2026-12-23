import { withAccessLog } from "../_shared/withAccessLog.ts";
// Sorteios do Evento (painel interno).
// Diferente da Roleta: um pool de participantes concorre a N prêmios, sorteado pela equipe.
// Públicos: confirmed_orders | payers | live_leads.
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "npm:zod@3";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

const RequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("preview"), raffle_id: z.string().uuid() }),
  z.object({ action: z.literal("draw"), raffle_id: z.string().uuid() }),
  z.object({ action: z.literal("void"), raffle_id: z.string().uuid() }),
  z.object({ action: z.literal("configure"), raffle_id: z.string().uuid(),
    handles: z.array(z.string().trim().min(1).max(31)).max(200), selected: z.string().max(100).nullable() }),
]);

Deno.serve(withAccessLog("event-raffle", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) return json({ ok: false, error: "unauthorized" }, 401);

  const authClient = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: authHeader } } },
  );

  // Validação do JWT tolerante: getClaims pode lançar (JWKS/chaves assimétricas),
  // então caímos para getUser antes de recusar o acesso.
  let userId: string | null = null;
  try {
    const { data: claimsData } = await authClient.auth.getClaims(
      authHeader.replace("Bearer ", ""),
    );
    userId = (claimsData?.claims?.sub as string) || null;
  } catch (e) {
    console.error("[event-raffle] getClaims falhou, tentando getUser", e);
  }
  if (!userId) {
    try {
      const { data: userData } = await authClient.auth.getUser();
      userId = userData?.user?.id || null;
    } catch (e) {
      console.error("[event-raffle] getUser falhou", e);
    }
  }
  if (!userId) return json({ ok: false, error: "unauthorized" }, 401);


  const { data: isStaff, error: staffError } = await authClient.rpc("is_team_member", { _uid: userId });
  if (staffError || !isStaff) return json({ ok: false, error: "Apenas a equipe pode administrar sorteios" }, 403);

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  try {
    const parsed = RequestSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return json({ ok: false, error: "Dados inválidos", details: parsed.error.flatten() }, 400);
    const body = parsed.data;
    const action = String(body?.action || "");

    /** Pool pela regra única do banco (mesma da barra do overlay e da aba Participantes). */
    async function poolRows(raffle: any): Promise<any[]> {
      const { data, error } = await supabase.rpc("event_raffle_pool", { p_raffle_id: raffle.id });
      if (error) throw new Error(error.message);
      return data || [];
    }
    async function getRaffle(id: string) {
      const { data } = await supabase.from("event_raffles").select("*").eq("id", id).maybeSingle();
      return data;
    }

    // ---------- PREVIEW ----------
    if (action === "preview") {
      const raffle = await getRaffle(body.raffle_id);
      if (!raffle) return json({ ok: false, error: "raffle_not_found" }, 404);
      if (!raffle.id) return json({ ok: false, error: "save_first" }, 400);
      const rows = await poolRows(raffle);
      const eligible = rows.filter((r: any) => r.eligible);
      return json({
        ok: true,
        count: eligible.length,
        participants: eligible.slice(0, 300),
        all: rows.slice(0, 500),
      });
    }

    if (action === "configure" && body.action === "configure") {
      const { error } = await supabase.rpc("event_raffle_configure", {
        p_raffle_id: body.raffle_id, p_handles: body.handles, p_selected: body.selected,
      });
      if (error) return json({ ok: false, error: error.message }, 400);
      return json({ ok: true });
    }

    // Snapshot, selection and prizes commit together; a failed draw leaves no partial winners.
    if (action === "draw") {
      const { data, error } = await supabase.rpc("event_raffle_execute", {
        p_raffle_id: body.raffle_id, p_user_id: userId,
      });
      if (error) return json({ ok: false, error: error.message }, 400);
      return json(data);
    }

    // ---------- VOID ----------
    if (action === "void") {
      const raffleId = String(body?.raffle_id || "");
      const { data: winners } = await supabase
        .from("event_raffle_winners")
        .select("id, customer_prize_id")
        .eq("raffle_id", raffleId)
        .is("voided_at", null);

      for (const w of winners || []) {
        if (w.customer_prize_id) {
          await supabase
            .from("customer_prizes")
            .update({ fulfillment_status: "forfeited", forfeited_at: new Date().toISOString(), forfeit_reason: "Sorteio anulado" })
            .eq("id", w.customer_prize_id);
        }
      }
      await supabase
        .from("event_raffle_winners")
        .update({ voided_at: new Date().toISOString() })
        .eq("raffle_id", raffleId)
        .is("voided_at", null);
      await supabase.from("event_raffles").update({ status: "draft", drawn_at: null }).eq("id", raffleId);
      await supabase.from("event_raffle_entries").delete().eq("raffle_id", raffleId);

      return json({ ok: true });
    }

    return json({ ok: false, error: "unknown_action" }, 400);
  } catch (e) {
    console.error("event-raffle error", e);
    return json({ ok: false, error: String((e as Error).message || e) }, 500);
  }
}));
