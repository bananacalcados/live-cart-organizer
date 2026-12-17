// Edge function: nfe-puxar-destinadas
// Lê no Brasil NFe as NF-e de mercadoria (modelo 55) emitidas contra os CNPJs do grupo e grava em
// public.nfe_received. O Brasil NFe só tem essas notas quando o serviço de sincronização de documentos
// da conta está ativo; sem ele a busca responde normalmente, mas sem NF-e.
// - sem body / {company_id}: busca (cron diário ou botão);
// - {action:"status"}: última busca e quando a próxima é permitida;
// - {action:"fetch_xml", nfe_received_id}: baixa o XML completo de uma nota;
// - {action:"file", nfe_received_id, kind: xml|danfe}: link temporário do arquivo (baixa na hora se faltar);
// - {action:"zip", company_id, from, to}: junta os XMLs do período em lotes pequenos e devolve o link do zip.
// Os arquivos ficam no bucket privado; o token do Brasil NFe nunca sai do servidor.
// Nunca manifesta nada: ciência e demais manifestações só saem por ação de um usuário (nfe-manifestar).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { z } from "https://esm.sh/zod@3.23.8";
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { zipSync } from "npm:fflate@0.8.2";
import { withAccessLog } from "../_shared/withAccessLog.ts";
import { requireStaffOrInternal } from "../_shared/staff-or-internal.ts";
import { authenticateCronRequest } from "../_shared/cron-auth.ts";
import {
  BRASILNFE_FISCAL, decodeArquivo, digits, looksLikeNfeXml, mapNotas, MAX_XML_PER_RUN, MIN_INTERVAL_MS, searchWindow,
} from "../_shared/fiscal/nfe-recebidas.ts";

const XML_BUCKET = "fiscal-documents";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const Body = z.object({
  action: z.enum(["sync", "status", "fetch_xml", "file", "zip"]).default("sync"),
  company_id: z.string().uuid().optional(),
  nfe_received_id: z.string().uuid().optional(),
  kind: z.enum(["xml", "danfe"]).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  force: z.boolean().optional(),
  skip: z.number().int().min(0).max(500).optional(),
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
  const path = xmlPath(company.id, row.chave_acesso);
  const { error } = await supabase.storage.from(XML_BUCKET)
    .upload(path, new Blob([bytes], { type: "application/xml" }), { upsert: true, contentType: "application/xml" });
  if (error) throw new Error(`guardar XML: ${error.message}`);
  await supabase.from("nfe_received").update({ xml_path: path, xml_baixado_em: new Date().toISOString() }).eq("id", row.id);
  return true;
}

const xmlPath = (companyId: string, chave: string) => `recebidas/${companyId}/${chave}.xml`;
const danfePath = (companyId: string, chave: string) => `recebidas/${companyId}/${chave}.pdf`;

async function stored(supabase: any, path: string): Promise<boolean> {
  const i = path.lastIndexOf("/");
  const { data } = await supabase.storage.from(XML_BUCKET).list(path.slice(0, i), { search: path.slice(i + 1), limit: 1 });
  return (data || []).some((f: any) => f.name === path.slice(i + 1));
}

/** DANFE em PDF, guardado fora do banco. Devolve false quando o provedor não tem o arquivo. */
async function ensureDanfe(supabase: any, company: Company, chave: string): Promise<boolean> {
  const path = danfePath(company.id, chave);
  if (await stored(supabase, path)) return true;
  const r = await provider(company, "ObterArquivoNotaFiscal", { ChaveNF: chave, FileType: 2, TipoDocumentoFiscal: 0 });
  if (!r.ok) throw new Error(`Brasil NFe respondeu ${r.status} ao baixar o DANFE`);
  const bytes = decodeArquivo(r.text);
  if (!bytes || new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-") return false;
  const { error } = await supabase.storage.from(XML_BUCKET)
    .upload(path, new Blob([bytes], { type: "application/pdf" }), { upsert: true, contentType: "application/pdf" });
  if (error) throw new Error(`guardar DANFE: ${error.message}`);
  return true;
}

const MAX_ZIP_NOTAS = 500;
const spDay = (d: string, end = false) => new Date(`${d}T${end ? "23:59:59.999" : "00:00:00"}-03:00`).toISOString();

/** Zip dos XMLs do período: cada chamada baixa no máximo um lote do provedor; só monta o zip quando não falta nada (ou com force). */
async function zipPeriod(supabase: any, company: Company, from: string, to: string, force: boolean, skip: number) {
  const { data: rows, error } = await supabase.from("nfe_received")
    .select("id, chave_acesso, xml_path").eq("company_id", company.id)
    .gte("data_emissao", spDay(from)).lte("data_emissao", spDay(to, true))
    .order("data_emissao", { ascending: true }).order("id").limit(MAX_ZIP_NOTAS + 1);
  if (error) throw new Error(error.message);
  if (!rows?.length) return { ok: false, error: "Nenhuma nota nesse período." };
  if (rows.length > MAX_ZIP_NOTAS) return { ok: false, error: `Período com mais de ${MAX_ZIP_NOTAS} notas. Escolha um período menor.` };

  let faltam = rows.filter((x: any) => !x.xml_path);
  // `skip` = notas já tentadas sem arquivo no provedor: o próximo lote começa depois delas, e o zip
  // só fecha quando todas as que faltam foram tentadas uma vez.
  const batch = faltam.slice(skip, skip + MAX_XML_PER_RUN);
  if (batch.length && !force) {
    let baixados = 0;
    for (const x of batch) {
      if (await downloadXml(supabase, company, x)) { x.xml_path = xmlPath(company.id, x.chave_acesso); baixados++; }
    }
    faltam = rows.filter((x: any) => !x.xml_path);
    const nextSkip = skip + (batch.length - baixados);
    if (nextSkip < faltam.length) return { ok: true, done: false, total: rows.length, prontos: rows.length - faltam.length, faltam: faltam.length, baixados, skip: nextSkip };
  }

  const files: Record<string, Uint8Array> = {};
  const ready = rows.filter((x: any) => x.xml_path);
  for (let i = 0; i < ready.length; i += 10) {
    await Promise.all(ready.slice(i, i + 10).map(async (x: any) => {
      const { data, error: dErr } = await supabase.storage.from(XML_BUCKET).download(x.xml_path);
      if (dErr || !data) throw new Error(`ler XML guardado: ${dErr?.message || x.chave_acesso}`);
      files[`${x.chave_acesso}.xml`] = new Uint8Array(await data.arrayBuffer());
    }));
  }
  if (!Object.keys(files).length) return { ok: false, error: "Nenhum XML disponível para esse período ainda." };
  const zipPath = `recebidas/zips/${company.id}/${from}_${to}.zip`;
  const { error: upErr } = await supabase.storage.from(XML_BUCKET)
    .upload(zipPath, new Blob([zipSync(files, { level: 6 })], { type: "application/zip" }), { upsert: true, contentType: "application/zip" });
  if (upErr) throw new Error(`guardar zip: ${upErr.message}`);
  const filename = `nfe-entrada-${digits(company.cnpj)}-${from}-a-${to}.zip`;
  const { data: signed, error: sErr } = await supabase.storage.from(XML_BUCKET).createSignedUrl(zipPath, 300, { download: filename });
  if (sErr || !signed?.signedUrl) throw new Error(`link do zip: ${sErr?.message || "indisponível"}`);
  return { ok: true, done: true, url: signed.signedUrl, filename, arquivos: ready.length, sem_xml: faltam.length };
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
  // A agenda gerenciada (bearer protegido da plataforma) só pode rodar a busca, nunca pedir arquivos.
  let managedCron = false;
  {
    const denied = await requireStaffOrInternal(req, ["inventory", "management"], false);
    if (denied) { if (authenticateCronRequest(req)) return denied; managedCron = true; }
  }
  try {
    let raw: unknown = {};
    if (req.method === "POST") { try { raw = await req.json(); } catch { raw = {}; } }
    const parsed = Body.safeParse(raw ?? {});
    if (!parsed.success) return json({ ok: false, error: parsed.error.flatten().fieldErrors }, 400);
    const { action, company_id, nfe_received_id } = parsed.data;
    if (managedCron && action !== "sync") return json({ error: "Unauthorized" }, 401);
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

    if (action === "file") {
      if (!nfe_received_id || !parsed.data.kind) return json({ ok: false, error: "nfe_received_id e kind obrigatórios" }, 400);
      const { data: nfe } = await supabase.from("nfe_received")
        .select("id, chave_acesso, xml_path, numero, companies(id, cnpj, ambiente_nfe, brasilnfe_token)").eq("id", nfe_received_id).maybeSingle();
      if (!nfe) return json({ ok: false, error: "Nota não encontrada" }, 404);
      const company = nfe.companies as unknown as Company;
      if (!company?.brasilnfe_token) return json({ ok: false, error: "Empresa sem token do Brasil NFe" }, 400);
      const isXml = parsed.data.kind === "xml";
      let path = isXml ? nfe.xml_path : danfePath(company.id, nfe.chave_acesso);
      if (isXml && !path) {
        if (!(await downloadXml(supabase, company, nfe))) return json({ ok: false, error: "O XML completo desta nota ainda não está disponível no Brasil NFe." });
        path = xmlPath(company.id, nfe.chave_acesso);
      }
      if (!isXml && !(await ensureDanfe(supabase, company, nfe.chave_acesso))) {
        return json({ ok: false, error: "O DANFE desta nota ainda não está disponível no Brasil NFe." });
      }
      const filename = `${nfe.chave_acesso}.${isXml ? "xml" : "pdf"}`;
      const { data: signed, error: sErr } = await supabase.storage.from(XML_BUCKET).createSignedUrl(path!, 120, { download: filename });
      if (sErr || !signed?.signedUrl) return json({ ok: false, error: `Não consegui gerar o link do arquivo: ${sErr?.message || ""}` }, 500);
      return json({ ok: true, url: signed.signedUrl, filename });
    }

    if (action === "zip") {
      const { from, to } = parsed.data;
      if (!company_id || !from || !to || from > to) return json({ ok: false, error: "Informe empresa e período (de/até)." }, 400);
      const { data: company } = await supabase.from("companies").select("id, cnpj, ambiente_nfe, brasilnfe_token").eq("id", company_id).maybeSingle();
      if (!company?.brasilnfe_token) return json({ ok: false, error: "Empresa sem token do Brasil NFe" }, 400);
      return json(await zipPeriod(supabase, company as Company, from, to, !!parsed.data.force, parsed.data.skip ?? 0));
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
