import { withAccessLog } from "../_shared/withAccessLog.ts";
import { requireStaffOrInternal } from "../_shared/staff-or-internal.ts";
import { pushColorPhotos } from "../_shared/shopify-photo-push.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { z } from "https://esm.sh/zod@3.25.76";

const Body = z.object({ master_id: z.string().uuid(), dry_run: z.boolean() });
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { ...corsHeaders, "Content-Type": "application/json" },
});

Deno.serve(withAccessLog("push-photos-to-shopify", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return reply({ error: "Método não permitido" }, 405);
  const denied = await requireStaffOrInternal(req, ["inventory"], false);
  if (denied) return denied;
  try {
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return reply({ error: "Informe master_id e dry_run válidos" }, 400);
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { status, ...result } = await pushColorPhotos(db, parsed.data.master_id, parsed.data.dry_run);
    return reply(result, result.success ? 200 : (status || 409));
  } catch (error) {
    console.error("push-photos-to-shopify", error instanceof Error ? error.message : "erro");
    return reply({ success: false, error: error instanceof Error ? error.message : "Não foi possível enviar as fotos" }, 409);
  }
}));
