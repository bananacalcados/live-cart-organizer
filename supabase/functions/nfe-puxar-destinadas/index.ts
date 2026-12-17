// Edge function: nfe-puxar-destinadas
// Lê no Brasil NFe as NF-e de mercadoria (modelo 55) emitidas contra os CNPJs do grupo e grava em
// public.nfe_received. O Brasil NFe só tem essas notas quando o serviço de sincronização de documentos
// da conta está ativo; sem ele a busca responde normalmente, mas sem NF-e.
// - sem body / {company_id}: busca (cron diário ou botão);
// - {action:"status"}: última busca e quando a próxima é permitida;
// - {action:"fetch_xml", nfe_received_id}: baixa o XML completo de uma nota.
// Nunca manifesta nada: ciência e demais manifestações só saem por ação de um usuário (nfe-manifestar).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { z } from "https://esm.sh/zod@3.23.8";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { withAccessLog } from "../_shared/withAccessLog.ts";
import { requireStaffOrInternal } from "../_shared/staff-or-internal.ts";
import {
  BRASILNFE_FISCAL, decodeArquivo, digits, looksLikeNfeXml, mapNotas, MAX_XML_PER_RUN, MIN_INTERVAL_MS, searchWindow,
} from "../_shared/fiscal/nfe-recebidas.ts";

const XML_BUCKET = "fiscal-documents";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const Body = z.object({
  action: z.enum(["sync", "status", "fetch_xml"]).default("sync"),
  company_id: z.string().uuid().optional(),
  nfe_received_id: z.string().uuid().optional(),
}).strict();

type Company = { id: string; cnpj: string; ambiente_nfe: string | null; brasilnfe_token: string | null };

async function provider(company: Company, path: string, body: unknown): Promise<{ ok: boolean; status: number; text: string }> {
  const resp = await fetch(`${BRASILNFE_FISCAL}/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Token": company.brasilnfe_token! },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });
  return { ok: resp.ok, status: resp.status, text: await resp.text() };
}

/** Baixa e guarda o XML completo (fora do banco). Devolve false quando o provedor ainda não tem o arquivo. */
async function downloadXml(supabase: any, company: Company, row: { id: string; chave_acesso: string }): Promise<boolean> {
  const r = await provider(company, "ObterArquivoNotaFiscal", { ChaveNF: row.chave_acesso, FileType: 1, TipoDocumentoFiscal: 0 });
  if (!r.ok) throw new Error(`Brasil NFe respondeu ${r.status} ao baixar o XML`);
  const bytes = decodeArquivo(r.text);
  if (!bytes || !looksLikeNfeXml(bytes)) return false;
  const path = `recebidas/${company.id}/${row.chave_acesso}.xml`;
  const { error } = await supabase.storage.from(XML_BUCKET)
    .upload(path, new Blob([bytes], { type: "application/xml" }), { upsert: true, contentType: "application/xml" });
  if (error) throw new Error(`guardar XML: ${error.message}`);
  await supabase.from("nfe_received").update({ xml_path: path, xml_baixado_em: new Date().toISOString() }).eq("id", row.id);
  return true;
}

async function syncCompany(supabase: any, company: Company) {
  if (!company.brasilnfe_token) return { company_id: company.id, ok: false, error: "Empresa sem token do Brasil NFe" };
  const now = new Date();
  await supabase.from("nfe_distribuicao_state").upsert({ company_id: company.id }, { onConflict: "company_id", ignoreDuplicates: true });

  // Reserva atômica: duas buscas ao mesmo tempo (cron + botão) não rodam em dobro.
  const { data: claimed, error: claimErr } = await supabase.from("nfe_distribuicao_state")
    .update({ last_attempt_at: now.toISOString(), next_allowed_at: new Date(now.getTime() + MIN_INTERVAL_MS).toISOString() })
    .eq("company_id", company.id)
    .or(`next_allowed_at.is.null,next_allowed_at.lte.${now.toISOString()}`)
    .select("last_sync_at").maybeSingle();
  if (claimErr) return { company_id: company.id, ok: false, error: claimErr.message };
  if (!claimed) {
    const { data: st } = await supabase.from("nfe_distribuicao_state").select("next_allowed_at, last_sync_at").eq("company_id", company.id).maybeSingle();
    return { company_id: company.id, ok: false, error: "aguardar_janela", blocked_until: st?.next_allowed_at ?? null, last_sync_at: st?.last_sync_at ?? null };
  }

  const out = { company_id: company.id, ok: false, error: null as string | null, recebidas: 0, novas: 0, ignoradas: 0, xml_baixados: 0, sem_xml: 0, de: null as string | null, ate: null as string | null, avisos: [] as string[] };
  try {
    const win = searchWindow(now);
    out.de = win.DtInicio; out.ate = win.DtFim;
    const r = await provider(company, "ObterNotasFiscais", { TipoDocumentoFiscal: 0, ...win, TipoAmbiente: company.ambiente_nfe === "producao" ? 1 : 2 });
    if (!r.ok) throw new Error(`Brasil NFe respondeu ${r.status}: ${r.text.slice(0, 160)}`);
    let payload: any; try { payload = JSON.parse(r.text); } catch { throw new Error("Resposta do Brasil NFe fora do formato esperado"); }
    if (payload?.Error) throw new Error(`Brasil NFe: ${String(payload.Error).slice(0, 200)}`);
    out.avisos = Array.isArray(payload?.Avisos) ? payload.Avisos.slice(0, 5) : [];

    const { rows, ignoradas } = mapNotas(payload?.Notas, company.cnpj);
    out.recebidas = rows.length; out.ignoradas = ignoradas;

    const existing = new Map<string, { id: string; chave_acesso: string; xml_path: string | null; situacao_nfe: string }>();
    for (let i = 0; i < rows.length; i += 200) {
      const { data, error } = await supabase.from("nfe_received")
        .select("id, chave_acesso, xml_path, situacao_nfe").in("chave_acesso", rows.slice(i, i + 200).map((x) => x.chave_acesso));
      if (error) throw new Error(`leitura das notas: ${error.message}`);
      for (const e of data || []) existing.set(e.chave_acesso, e);
    }
    const fresh = rows.filter((x) => !existing.has(x.chave_acesso));
    for (let i = 0; i < fresh.length; i += 200) {
      const { data, error } = await supabase.from("nfe_received")
        .upsert(fresh.slice(i, i + 200).map((x) => ({ ...x, company_id: company.id })), { onConflict: "chave_acesso", ignoreDuplicates: true })
        .select("id, chave_acesso, xml_path, situacao_nfe");
      if (error) throw new Error(`gravar notas: ${error.message}`);
      for (const e of data || []) existing.set(e.chave_acesso, e);
      out.novas += (data || []).length;
    }
    // Só regrava quando a situação mudou (ex.: nota que deixou de estar autorizada).
    for (const x of rows) {
      const e = existing.get(x.chave_acesso);
      if (e && e.situacao_nfe === "autorizada" && x.situacao_nfe !== "autorizada") {
        await supabase.from("nfe_received").update({ situacao_nfe: x.situacao_nfe }).eq("id", e.id);
      }
    }

    const pending = rows.map((x) => existing.get(x.chave_acesso)!).filter((e) => e && !e.xml_path);
    for (const e of pending.slice(0, MAX_XML_PER_RUN)) {
      if (await downloadXml(supabase, company, e)) out.xml_baixados++; else out.sem_xml++;
    }
    out.sem_xml += Math.max(0, pending.length - MAX_XML_PER_RUN);
    out.ok = true;
  } catch (e) {
    out.error = (e as Error).message.slice(0, 300);
  }
  await supabase.from("nfe_distribuicao_state").update({
    last_error: out.error, ...(out.ok ? { last_sync_at: now.toISOString() } : {}),
  }).eq("company_id", company.id);
  return out;
}

Deno.serve(withAccessLog("nfe-puxar-destinadas", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  // Funcionário com o módulo Estoque/gestão (admin sempre passa), cron ou chamada interna.
  { const denied = await requireStaffOrInternal(req, ["inventory", "management"], false); if (denied) return denied; }
  try {
    let raw: unknown = {};
    if (req.method === "POST") { try { raw = await req.json(); } catch { raw = {}; } }
    const parsed = Body.safeParse(raw ?? {});
    if (!parsed.success) return json({ ok: false, error: parsed.error.flatten().fieldErrors }, 400);
    const { action, company_id, nfe_received_id } = parsed.data;
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    if (action === "fetch_xml") {
      if (!nfe_received_id) return json({ ok: false, error: "nfe_received_id obrigatório" }, 400);
      const { data: nfe } = await supabase.from("nfe_received")
        .select("id, chave_acesso, xml_path, companies(id, cnpj, ambiente_nfe, brasilnfe_token)").eq("id", nfe_received_id).maybeSingle();
      if (!nfe) return json({ ok: false, error: "Nota não encontrada" }, 404);
      if (nfe.xml_path) return json({ ok: true, already: true });
      const company = nfe.companies as unknown as Company;
      if (!company?.brasilnfe_token) return json({ ok: false, error: "Empresa sem token do Brasil NFe" }, 400);
      const got = await downloadXml(supabase, company, nfe);
      return json({ ok: got, error: got ? null : "O XML completo desta nota ainda não está disponível." });
    }

    let q = supabase.from("companies").select("id, cnpj, trade_name, legal_name, ambiente_nfe, brasilnfe_token").eq("is_active", true);
    if (company_id) q = q.eq("id", company_id);
    const { data: companies, error } = await q;
    if (error) throw error;

    if (action === "status") {
      const { data: states } = await supabase.from("nfe_distribuicao_state")
        .select("company_id, last_sync_at, last_attempt_at, next_allowed_at, last_error")
        .in("company_id", (companies || []).map((c: any) => c.id));
      return json({
        ok: true, now: new Date().toISOString(),
        companies: (companies || []).map((c: any) => ({
          id: c.id, cnpj: c.cnpj, nome: c.trade_name || c.legal_name,
          ...((states || []).find((s: any) => s.company_id === c.id) || {}),
        })),
      });
    }

    const results = [];
    for (const c of companies || []) results.push(await syncCompany(supabase, c as Company));
    return json({ ok: results.every((r: any) => r.ok || r.error === "aguardar_janela"), results });
  } catch (e) {
    return json({ ok: false, error: (e as Error).message }, 500);
  }
}));
