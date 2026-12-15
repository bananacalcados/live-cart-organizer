import { withAccessLog } from "../_shared/withAccessLog.ts";
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@3';
import { freightAuth } from '../_shared/freight-auth.ts';
import { loadCorreiosSettings, getCorreiosToken, createCorreiosFetch } from '../_shared/correios.ts';
import { extractPdfBase64 } from '../_shared/correios-prepost-domain.ts';
import { buildReversePayload, reverseValidity, reverseReturnItems, REVERSE_SERVICES, REVERSE_DEFAULT_PACKAGE } from '../_shared/correios-reverse-domain.ts';
import { internalCallHeaders } from '../_shared/requireAuth.ts';
import { isAuthorizedCron } from '../_shared/cron-guard.ts';
import { createClient } from 'npm:@supabase/supabase-js@2';

const BUCKET = 'correios-labels';
const customer = z.object({
  nome: z.string().trim().min(3).max(80), cpf: z.string().max(20).optional().nullable(), telefone: z.string().min(10).max(20), email: z.string().max(255).optional().nullable(),
  cep: z.string().max(10), logradouro: z.string().trim().min(1).max(120), numero: z.string().trim().max(20), complemento: z.string().max(60).optional().nullable(),
  bairro: z.string().trim().min(1).max(80), cidade: z.string().trim().min(1).max(80), uf: z.string().trim().length(2),
});
const body = z.discriminatedUnion('action', [
  z.object({ action: z.literal('services') }),
  z.object({ action: z.literal('quote'), cep: z.string().regex(/^\d{5}-?\d{3}$/) }),
  z.object({ action: z.literal('inspect'), codigo_objeto: z.string().regex(/^[A-Z]{2}\d{9}[A-Z]{2}$/) }),
  z.object({ action: z.literal('list'), phone: z.string().min(8).max(20) }),
  z.object({
    action: z.literal('create'), idempotency_key: z.string().min(8).max(80), customer, service_code: z.string().regex(/^\d{5}$/),
    package: z.object({ peso_g: z.number().int().min(100).max(30000), c: z.number().min(15).max(100), l: z.number().min(10).max(100), a: z.number().min(1).max(100) }).optional(),
    return_items: z.array(z.object({ sale_item_id: z.string().uuid(), quantidade: z.number().int().min(1).max(99) })).min(1).max(30),
    reason: z.string().max(200).optional().nullable(), sale_id: z.string().uuid(), dry_run: z.boolean().optional(),
    // Pacote com vários pedidos: um só código; cada pedido extra ganha a própria linha e a própria nota de devolução.
    extra_sales: z.array(z.object({ sale_id: z.string().uuid(), return_items: z.array(z.object({ sale_item_id: z.string().uuid(), quantidade: z.number().int().min(1).max(99) })).min(1).max(30) })).max(9).optional(),
  }),
  z.object({ action: z.literal('sales'), phone: z.string().min(8).max(20) }),
  z.object({ action: z.literal('retry'), id: z.string().uuid() }),
  z.object({ action: z.literal('label'), id: z.string().uuid() }),
  z.object({ action: z.literal('check'), id: z.string().uuid() }),
  z.object({ action: z.literal('mark_sent'), id: z.string().uuid() }),
  z.object({ action: z.literal('link_troca'), troca_id: z.string().uuid(), codigo_objeto: z.string().regex(/^[A-Z]{2}\d{9}[A-Z]{2}$/) }),
  z.object({ action: z.literal('cancel'), id: z.string().uuid() }),
]);
const COLS = 'id,created_at,customer_name,customer_phone,servico_codigo,servico_nome,valid_until,status,codigo_objeto,label_path,error_message,sent_at,reason,sale_id,devolucao_doc_id';
const NO_PDF_MSG = 'Na logística reversa os Correios não geram PDF antes da postagem: a cliente só informa o código na agência.';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fail = (msg: string, status = 400) => Object.assign(new Error(msg), { status });
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** CNPJs aceitos como destinatário da reversa no contrato (app_settings.correios_reverse_allowed_cnpjs). */
export function reverseAllowedCnpjs(value: unknown, contractCnpj: string): string[] {
  const list = Array.isArray(value) ? value : Array.isArray((value as any)?.cnpjs) ? (value as any).cnpjs : ['16941125000156'];
  return [...new Set([...list, contractCnpj].map((v) => String(v || '').replace(/\D/g, '')).filter((v) => v.length === 14))];
}

/** Destinatário da reversa: o emitente da NF se vinculado ao cartão; senão o primeiro CNPJ vinculado. */
export function reverseDestinationCnpj(emitCnpj: string, allowed: string[]): string {
  return allowed.includes(emitCnpj) ? emitCnpj : allowed[0];
}

Deno.serve(withAccessLog("correios-reverse", async (req) => {
  const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  try {
    const raw = await req.json().catch(() => null);
    // Rotina interna (segredo do cron) só pode consultar preço ou conferir um objeto (leitura); todo o resto exige equipe logada.
    const internalQuote = (raw?.action === 'quote' || raw?.action === 'inspect') && !req.headers.get('Authorization') && await isAuthorizedCron(req);
    const { db, userId } = internalQuote
      ? { db: createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!), userId: null }
      : await freightAuth(req, false);
    const parsed = body.safeParse(raw);
    if (!parsed.success) return reply({ error: 'Requisição inválida', details: parsed.error.flatten().fieldErrors }, 400);
    const b = parsed.data;
    const sign = async (p: string | null) => p ? (await db.storage.from(BUCKET).createSignedUrl(p, 3600)).data?.signedUrl || null : null;
    const docInfo = async (ids: string[]) => {
      const m = new Map<string, any>();
      const u = [...new Set(ids.filter(Boolean))];
      if (u.length) { const { data } = await db.from('fiscal_documents').select('id,status,numero,chave_acesso,danfe_url,rejection_message').in('id', u); for (const d of data || []) m.set(d.id, d); }
      return m;
    };
    const decorate = (r: any, docs: Map<string, any>) => { const d = r.devolucao_doc_id ? docs.get(r.devolucao_doc_id) : null; return { nfe_devolucao: d ? { status: d.status, numero: d.numero, chave: d.chave_acesso, danfe_url: d.danfe_url, erro: d.rejection_message } : null }; };
    const withUrl = async (r: any) => ({ ...r, label_url: await sign(r.label_path), ...decorate(r, await docInfo([r.devolucao_doc_id])) });
    const get = async (id: string) => {
      const { data } = await db.from('correios_reverse_shipments').select('*').eq('id', id).maybeSingle();
      if (!data) throw fail('Reversa não encontrada', 404);
      return data;
    };
    const cws = async () => { const settings = await loadCorreiosSettings(db); if (!settings.enabled) throw fail('Integração Correios desativada no Admin'); const auth = await getCorreiosToken(db, { settings }); return { settings: auth.settings, cf: createCorreiosFetch(auth.settings, auth.token) }; };

    const emitLabel = async (row: any) => {
      const { settings, cf } = await cws();
      let recibo = row.response?.label_recibo as string | undefined;
      if (!recibo) {
        const r: any = await cf('/prepostagem/v1/prepostagens/rotulo/assincrono/pdf', { method: 'POST', body: JSON.stringify({ idsPrePostagem: [row.prepostagem_id], numeroCartaoPostagem: settings.cartao_postagem, tipoRotulo: 'P', formatoRotulo: 'ET', imprimeRemetente: 'S', layoutImpressao: 'LINEAR_100_150' }) });
        recibo = r?.idRecibo || r?.reciboSolicitacao || r?.id;
        if (!recibo) throw new Error('Correios: não retornou o recibo da etiqueta');
        row.response = { ...(row.response || {}), label_recibo: recibo };
        await db.from('correios_reverse_shipments').update({ response: row.response, updated_at: new Date().toISOString() }).eq('id', row.id);
      }
      let pdf: Uint8Array | null = null, lastErr = '';
      for (let i = 0; i < 6 && !pdf; i++) {
        if (i) await sleep(1500);
        try {
          const d: any = await cf(`/prepostagem/v1/prepostagens/rotulo/download/assincrono/${encodeURIComponent(recibo)}`, { method: 'GET' });
          // Reverse pre-postages stay "Pendente" until the customer posts: Correios refuse the PDF (PPN-288) — the code alone is what the agency uses.
          if (typeof d?.mensagem === 'string' && d.mensagem.includes('PPN-288')) throw Object.assign(new Error(NO_PDF_MSG), { noPdf: true });
          if (d?.pdfBytes) pdf = d.pdfBytes; else { const s = extractPdfBase64(d); if (s) pdf = fromB64(s); }
        }
        catch (e) { if ((e as any)?.noPdf) throw e; lastErr = e instanceof Error ? e.message : String(e); continue; }
      }
      if (!pdf) throw new Error(lastErr || 'Correios: etiqueta ainda em processamento. Tente de novo em instantes');
      const path = `reversa/${row.id}/etiqueta.pdf`;
      const up = await db.storage.from(BUCKET).upload(path, pdf, { contentType: 'application/pdf', upsert: true });
      if (up.error) throw new Error('Não foi possível salvar a etiqueta');
      let code = row.codigo_objeto as string | null;
      if (!code) {
        const one: any = await cf(`/prepostagem/v1/prepostagens/${encodeURIComponent(row.prepostagem_id)}`, { method: 'GET' }).catch(() => null);
        code = one?.codigoObjeto || null;
      }
      const patch = { label_path: path, codigo_objeto: code, status: 'rotulo_emitido', error_message: null, updated_at: new Date().toISOString() };
      await db.from('correios_reverse_shipments').update(patch).eq('id', row.id);
      return { ...row, ...patch };
    };

    if (b.action === 'services') {
      // Diagnostic: shows which reverse services this contract/card accepts (no pre-postage created).
      const { settings, cf } = await cws();
      const cnpj = String((settings.token_meta as any)?.cnpj || settings.remetente?.cnpj || '').replace(/\D/g, '');
      const tries = [
        `/meucontrato/v1/empresas/${cnpj}/contratos/${settings.contrato}/cartoes/${settings.cartao_postagem}/servicos?page=0&size=100`,
        `/meucontrato/v1/empresas/${cnpj}/contratos/${settings.contrato}/servicos?page=0&size=100`,
      ];
      const out: any[] = [];
      for (const p of tries) { try { out.push({ path: p.split('?')[0], data: await cf(p, { method: 'GET' }) }); break; } catch (e) { out.push({ path: p.split('?')[0], error: e instanceof Error ? e.message : String(e) }); } }
      return reply({ known: REVERSE_SERVICES, results: out });
    }

    if (b.action === 'inspect') {
      // Conferência (somente leitura): eventos do SRO e a pré-postagem do contrato para um código, sem gravar nada.
      const { cf } = await cws();
      const safe = (p: string, init: RequestInit) => cf(p, init).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
      const [sro, pp] = await Promise.all([
        safe(`/srorastro/v1/objetos/${b.codigo_objeto}?resultado=T`, { method: 'GET', headers: { 'Accept-Language': 'pt-BR' } }),
        safe(`/prepostagem/v2/prepostagens?codigoObjeto=${b.codigo_objeto}&page=0&size=5`, { method: 'GET' }),
      ]);
      return reply({ sro, prepostagem: pp });
    }

    if (b.action === 'quote') {
      // Só consulta de preço/prazo (cliente → loja) para trocas em que a cliente paga a postagem; não cria pré-postagem.
      const { settings, cf } = await cws();
      const p = REVERSE_DEFAULT_PACKAGE;
      const common = (s: typeof REVERSE_SERVICES[number], i: number) => ({ coProduto: s.codigo, nuRequisicao: String(i + 1), cepOrigem: b.cep.replace(/\D/g, ''), cepDestino: settings.remetente.cep.replace(/\D/g, '') });
      const [prices, days]: any[] = await Promise.all([
        cf('/preco/v1/nacional', { method: 'POST', body: JSON.stringify({ idLote: '1', parametrosProduto: REVERSE_SERVICES.map((s, i) => ({ ...common(s, i), psObjeto: String(p.peso_g), tpObjeto: '2', comprimento: String(p.c), largura: String(p.l), altura: String(p.a), vlDeclarado: '0' })) }) }).catch((e) => ({ error: e instanceof Error ? e.message : String(e) })),
        cf('/prazo/v1/nacional', { method: 'POST', body: JSON.stringify({ idLote: '1', parametrosPrazo: REVERSE_SERVICES.map(common) }) }).catch(() => []),
      ]);
      if (!Array.isArray(prices)) return reply({ error: prices?.error || 'Correios: cotação indisponível' }, 502);
      return reply({ package: p, options: REVERSE_SERVICES.map((s) => {
        const pr = prices.find((r: any) => r.coProduto === s.codigo), dz = Array.isArray(days) ? days.find((r: any) => r.coProduto === s.codigo) : null;
        const price = Number(String(pr?.pcFinal ?? '').replace(/\./g, '').replace(',', '.'));
        return { ...s, price: Number.isFinite(price) && price > 0 && !pr?.txMsg ? price : null, error: pr?.txMsg || null, delivery_days: dz?.prazoEntrega ?? null };
      }) });
    }

    if (b.action === 'list') {
      const key = b.phone.replace(/\D/g, '').slice(-8);
      const { data, error } = await db.from('correios_reverse_shipments').select(COLS).eq('phone_key', key).order('created_at', { ascending: false }).limit(20);
      if (error) throw new Error('Não foi possível listar as reversas');
      const docs = await docInfo((data || []).map((r: any) => r.devolucao_doc_id));
      return reply({ items: await Promise.all((data || []).map(async (r: any) => ({ ...r, label_url: await sign(r.label_path), ...decorate(r, docs) }))) });
    }

    if (b.action === 'sales') {
      // Vendas da cliente (últimas 15, por final do telefone) com NF-e autorizada — base da devolução.
      const key = b.phone.replace(/\D/g, '').slice(-8);
      const { data: sales } = await db.from('pos_sales').select('id,created_at,total,discount,customer_name,customer_cpf').eq('phone_suffix8', key).order('created_at', { ascending: false }).limit(15);
      const ids = (sales || []).map((x: any) => x.id);
      if (!ids.length) return reply({ sales: [] });
      const [{ data: its }, { data: nfs }] = await Promise.all([
        db.from('pos_sale_items').select('id,sale_id,product_name,quantity,unit_price,sku,barcode').in('sale_id', ids).limit(500),
        db.from('fiscal_documents').select('pos_sale_id,numero,modelo,chave_acesso').in('pos_sale_id', ids).eq('status', 'authorized').eq('tipo_operacao', 'saida').in('modelo', [55, 65]).not('chave_acesso', 'is', null),
      ]);
      return reply({ sales: (sales || []).map((x: any) => ({ ...x, nfe: (nfs || []).find((n: any) => n.pos_sale_id === x.id) || null, items: (its || []).filter((i: any) => i.sale_id === x.id) })) });
    }

    // Emite (ou reaproveita) a NF-e de devolução e só então registra a pré-postagem nos Correios.
    const finish = async (row: any) => {
      const settings = await loadCorreiosSettings(db);
      const store = { ...(settings.remetente as any), nome: (settings.remetente as any)?.nome_etiqueta || 'Banana Calçados' };
      const markErr = async (msg: string) => { await db.from('correios_reverse_shipments').update({ status: 'erro', error_message: msg, updated_at: new Date().toISOString() }).eq('id', row.id); throw Object.assign(fail(msg, 502), { marked: true }); };
      const doc = await emitReturnNf(row, markErr);
      row.devolucao_doc_id = doc.id;
      // Reversa agrupada: cada pedido do mesmo pacote tem a própria nota (linhas-membro), mesma pré-postagem.
      const { data: members } = await db.from('correios_reverse_shipments').select('*').eq('group_parent_id', row.id).order('created_at');
      for (const m of members || []) {
        const memberErr = async (msg: string) => { await db.from('correios_reverse_shipments').update({ status: 'erro', error_message: msg, updated_at: new Date().toISOString() }).eq('id', m.id); return markErr(`Pedido agrupado: ${msg}`); };
        const md = await emitReturnNf(m, memberErr);
        m.devolucao_doc_id = md.id;
      }
      // Quem recebe a mercadoria é quem emitiu a nota de entrada: o CNPJ do destinatário precisa ser o da chave da nota.
      // A NF pode ser de CNPJ diferente do contrato (Correios aceitam). O DESTINATÁRIO da pré-postagem,
      // porém, precisa ser um CNPJ vinculado ao cartão: se o emitente da nota não for, usa o destinatário padrão.
      const emitCnpj = String(doc!.chave_acesso).slice(6, 20);
      const { data: cfgRow } = await db.from('app_settings').select('value').eq('key', 'correios_reverse_allowed_cnpjs').maybeSingle();
      store.cnpj = reverseDestinationCnpj(emitCnpj, reverseAllowedCnpjs(cfgRow?.value, String((settings.token_meta as any)?.cnpj || '')));
      const diag = { cartao_postagem: settings.cartao_postagem, contrato: settings.contrato, destinatario_cnpj: store.cnpj, nf_emitente_cnpj: emitCnpj, nf_numero: doc!.numero, agrupada: (members || []).map((m: any) => m.sale_id) };
      const ad = row.address || {};
      const cust = { nome: row.customer_name, cpf: row.customer_cpf, telefone: row.customer_phone, email: row.request?.remetente?.email || null, cep: ad.cep, logradouro: ad.logradouro, numero: ad.numero, complemento: ad.complemento, bairro: ad.bairro, cidade: ad.cidade, uf: ad.uf };
      const valid = reverseValidity(new Date());
      const decl = [row, ...(members || [])].flatMap((r: any) => (r.return_items || []).map((i: any) => ({ conteudo: i.nome, quantidade: i.quantidade, valor: i.valor_pago })));
      const { payload, problems } = buildReversePayload({ customer: cust, store, serviceCode: row.servico_codigo, pkg: row.package || REVERSE_DEFAULT_PACKAGE, items: decl, validUntilBr: valid.br, reference: row.idempotency_key.slice(0, 8), invoice: { numero: doc!.numero, chave: doc!.chave_acesso } });
      if (problems.length) await markErr(problems.join('; '));
      await db.from('correios_reverse_shipments').update({ request: payload, valid_until: valid.iso, status: 'criada', error_message: null, updated_at: new Date().toISOString() }).eq('id', row.id);
      row = { ...row, request: payload, valid_until: valid.iso, status: 'criada', error_message: null };
      try {
        const { cf } = await cws();
        const res: any = await cf('/prepostagem/v1/prepostagens', { method: 'POST', body: JSON.stringify({ ...payload, numeroCartaoPostagem: settings.cartao_postagem }) });
        if (!res?.id) throw new Error('Correios: pré-postagem reversa sem identificador');
        const patch = { prepostagem_id: String(res.id), codigo_objeto: res.codigoObjeto || null, response: { diag, id: res.id, codigoObjeto: res.codigoObjeto, statusAtual: res.statusAtual, prazoPostagem: res.prazoPostagem, dataValidadeLogReversa: res.dataValidadeLogReversa }, updated_at: new Date().toISOString() };
        await db.from('correios_reverse_shipments').update(patch).eq('id', row.id);
        row = { ...row, ...patch };
      } catch (e) {
        if ((e as any)?.marked) throw e;
        await markErr(e instanceof Error ? e.message : 'Correios: falha ao criar a reversa');
      }
      try { row = await emitLabel(row); }
      catch (e) { if (!(e as any)?.noPdf) { const msg = e instanceof Error ? e.message : 'Falha ao emitir etiqueta'; await db.from('correios_reverse_shipments').update({ error_message: msg }).eq('id', row.id); row.error_message = msg; } }
      if ((members || []).length) {
        await db.from('correios_reverse_shipments').update({ prepostagem_id: row.prepostagem_id, codigo_objeto: row.codigo_objeto, valid_until: row.valid_until, status: row.status === 'erro' ? 'criada' : row.status, label_path: row.label_path ?? null, error_message: null, response: { agrupada_em: row.id, diag }, updated_at: new Date().toISOString() }).eq('group_parent_id', row.id);
      }
      return row;
    };

    // Emite (ou reaproveita) a NF-e de devolução de UMA linha (venda) e liga à troca aberta dessa venda.
    const emitReturnNf = async (row: any, markErr: (msg: string) => Promise<never>) => {
      let nf: any = null;
      try {
        // Pré-checagem completa (XML/original, endereço, CFOP/CST e devolucao-guard) antes de qualquer emissão real.
        const preReq = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/nfe-devolucao-emitir`, { method: 'POST', headers: { ...(await internalCallHeaders()), 'Content-Type': 'application/json' }, body: JSON.stringify({ reverse_shipment_id: row.id, dry_run: true }) });
        const pre = await preReq.json().catch(() => null);
        if (pre?.skip) await markErr('A venda não tem NF-e autorizada; sem ela não dá para emitir a nota de devolução');
        if (pre?.precheck_ok !== true || pre?.decision?.action === 'block') {
          await markErr(String(pre?.precheck_error || pre?.warning || pre?.error || 'Pré-checagem da nota de devolução não passou').slice(0, 500));
        }
        const r = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/nfe-devolucao-emitir`, { method: 'POST', headers: { ...(await internalCallHeaders()), 'Content-Type': 'application/json' }, body: JSON.stringify({ reverse_shipment_id: row.id }) });
        nf = await r.json().catch(() => null);
      } catch (e) { nf = { error: e instanceof Error ? e.message : String(e) }; }
      if (nf?.skip) await markErr('A venda não tem NF-e autorizada; sem ela não dá para emitir a nota de devolução');
      if (nf?.status !== 'authorized') await markErr(nf?.contingencia ? 'Nota de devolução na fila da SEFAZ (fora do ar). Tente "Tentar de novo" em alguns minutos' : `Nota de devolução não autorizada: ${String(nf?.error || nf?.message || 'erro desconhecido').slice(0, 220)}`);
      const { data: doc } = await db.from('fiscal_documents').select('id,numero,chave_acesso').eq('id', nf.document_id).maybeSingle();
      if (!doc?.chave_acesso || !doc?.numero) await markErr('Nota de devolução autorizada sem número/chave — confira no Fiscal');
      await db.from('correios_reverse_shipments').update({ devolucao_doc_id: doc!.id }).eq('id', row.id);
      // Vincula a nota à troca/devolução ABERTA da mesma venda (só se for uma e ainda sem nota),
      // para a conferência reconhecer a nota e nunca emitir outra.
      try {
        const { data: open } = await db.from('trocas_devolucoes').select('id, devolucao_doc_id')
          .eq('pedido_original_id', row.sale_id).not('status', 'in', '(concluida,cancelada)').limit(2);
        const alvo = (open || []).length === 1 ? open![0] : null;
        let livre = !!alvo && !alvo.devolucao_doc_id;
        if (alvo?.devolucao_doc_id) {
          const { data: cur } = await db.from('fiscal_documents').select('status').eq('id', alvo.devolucao_doc_id).maybeSingle();
          livre = !cur || !['authorized', 'pending_sefaz'].includes(String(cur.status));
        }
        if (alvo && livre) {
          await db.from('fiscal_documents').update({ troca_devolucao_id: alvo.id }).eq('id', doc!.id).is('troca_devolucao_id', null);
          await db.from('trocas_devolucoes').update({ devolucao_doc_id: doc!.id, chave_devolucao: doc!.chave_acesso }).eq('id', alvo.id);
        }
      } catch (e) { console.error('[correios-reverse] vínculo com troca falhou', e); }
      return doc!;
    };

    if (b.action === 'create') {
      const svc = REVERSE_SERVICES.find((s) => s.codigo === b.service_code);
      if (!svc) throw fail('Serviço de reversa inválido');
      const { data: existing } = await db.from('correios_reverse_shipments').select('*').eq('idempotency_key', b.idempotency_key).maybeSingle();
      if (existing && !b.dry_run) return reply({ item: await withUrl(existing), existing: true });
      const key = b.customer.telefone.replace(/\D/g, '').slice(-8);
      const { data: sale } = await db.from('pos_sales').select('id,discount,phone_suffix8').eq('id', b.sale_id).maybeSingle();
      if (!sale) throw fail('Venda original não encontrada');
      // Solicitações de TESTE da Central nunca geram reversa.
      const { data: onlyTest } = await db.rpc('sale_has_only_test_requests', { p_sale: sale.id });
       if (onlyTest === true && !b.dry_run) throw fail('Esta venda só tem solicitação de TESTE: reversa bloqueada');
      if (sale.phone_suffix8 && sale.phone_suffix8 !== key) throw fail('Esta venda não é deste telefone');
      const { data: saleItems } = await db.from('pos_sale_items').select('id,product_name,quantity,unit_price,sku,barcode').eq('sale_id', sale.id).limit(200);
      const ret = reverseReturnItems(saleItems || [], b.return_items, Number(sale.discount || 0));
      if (ret.problems.length) throw fail(ret.problems.join('; '));
      // Pedidos extras do mesmo pacote: mesmo telefone, itens validados pela própria venda.
      const extras: { sale_id: string; items: any[] }[] = [];
      for (const x of b.extra_sales || []) {
        if (x.sale_id === sale.id || extras.some((e) => e.sale_id === x.sale_id)) throw fail('Pedido repetido na reversa agrupada');
        const { data: xs } = await db.from('pos_sales').select('id,discount,phone_suffix8').eq('id', x.sale_id).maybeSingle();
        if (!xs || (xs.phone_suffix8 && xs.phone_suffix8 !== key)) throw fail('Pedido agrupado não é deste telefone');
        const { data: xi } = await db.from('pos_sale_items').select('id,product_name,quantity,unit_price,sku,barcode').eq('sale_id', xs.id).limit(200);
        const xr = reverseReturnItems(xi || [], x.return_items, Number(xs.discount || 0));
        if (xr.problems.length) throw fail(xr.problems.join('; '));
        extras.push({ sale_id: xs.id, items: xr.items });
      }
      const cpf = String(b.customer.cpf || '').replace(/\D/g, '');
      if (cpf.length !== 11) throw fail('CPF da cliente é obrigatório: ela é a remetente e a nota de devolução sai no nome dela');
      const settings = await loadCorreiosSettings(db);
      const store = { ...(settings.remetente as any), nome: (settings.remetente as any)?.nome_etiqueta || 'Banana Calçados' };
      const valid = reverseValidity(new Date());
      const pkg = b.package || REVERSE_DEFAULT_PACKAGE;
      // Prévia sem nota (a nota real entra em finish): valida os dados antes de emitir qualquer documento fiscal.
      const decl = [...ret.items, ...extras.flatMap((e) => e.items)].map((i: any) => ({ conteudo: i.nome, quantidade: i.quantidade, valor: i.valor_pago }));
      const { payload, problems } = buildReversePayload({ customer: b.customer, store, serviceCode: svc.codigo, pkg, items: decl, validUntilBr: valid.br, reference: b.idempotency_key.slice(0, 8) });
      if (b.dry_run) return reply({ dry_run: true, ok: !problems.length, problems, payload, return_items: ret.items, extra_sales: extras });
      if (problems.length) throw fail(problems.join('; '));
      const ins = await db.from('correios_reverse_shipments').insert({
        created_by: userId, customer_name: b.customer.nome, customer_phone: b.customer.telefone, customer_cpf: cpf,
        address: { cep: b.customer.cep, logradouro: b.customer.logradouro, numero: b.customer.numero, complemento: b.customer.complemento, bairro: b.customer.bairro, cidade: b.customer.cidade, uf: b.customer.uf },
        sale_id: sale.id, return_items: ret.items, reason: b.reason || null, servico_codigo: svc.codigo, servico_nome: svc.nome, package: pkg, valid_until: valid.iso, request: payload, idempotency_key: b.idempotency_key,
      }).select('*').single();
      if (ins.error) {
        const { data: again } = await db.from('correios_reverse_shipments').select('*').eq('idempotency_key', b.idempotency_key).maybeSingle();
        if (again) return reply({ item: await withUrl(again), existing: true });
        throw new Error('Não foi possível registrar a reversa');
      }
      if (extras.length) {
        const base = ins.data;
        const { error: memErr } = await db.from('correios_reverse_shipments').insert(extras.map((e, n) => ({
          created_by: userId, customer_name: base.customer_name, customer_phone: base.customer_phone, customer_cpf: base.customer_cpf, address: base.address,
          sale_id: e.sale_id, return_items: e.items, reason: base.reason, servico_codigo: base.servico_codigo, servico_nome: base.servico_nome, package: base.package,
          valid_until: base.valid_until, idempotency_key: `${b.idempotency_key}-m${n + 1}`.slice(0, 120), group_parent_id: base.id, status: 'criada',
        })));
        if (memErr) {
          await db.from('correios_reverse_shipments').update({ status: 'erro', error_message: 'Falha ao registrar os pedidos agrupados' }).eq('id', base.id);
          throw new Error('Não foi possível registrar os pedidos agrupados da reversa');
        }
      }
      return reply({ item: await withUrl(await finish(ins.data)) });
    }

    if (b.action === 'retry') {
      // Reaproveita a mesma reversa (e a mesma nota, se já autorizada) — nunca emite nota em dobro.
      const row = await get(b.id);
      if (row.prepostagem_id || row.status !== 'erro') throw fail('Esta reversa não está com erro');
      if (!row.sale_id || !row.return_items) throw fail('Reversa antiga sem venda vinculada: gere uma nova');
      return reply({ item: await withUrl(await finish(row)) });
    }

    if (b.action === 'label') {
      let row = await get(b.id);
      if (!row.prepostagem_id || ['cancelada', 'erro'].includes(row.status)) throw fail('Esta reversa não está ativa');
      if (!row.label_path) { try { row = await emitLabel(row); } catch (e) { if ((e as any)?.noPdf) throw fail(NO_PDF_MSG); throw e; } }
      return reply({ item: await withUrl(row) });
    }

    if (b.action === 'check') {
      // Read-only: asks Correios what they have registered for this pre-postage.
      const row = await get(b.id);
      if (!row.prepostagem_id) throw fail('Esta reversa não chegou a ser registrada nos Correios');
      const { cf } = await cws();
      let one: any = null;
      const tries = [`/prepostagem/v2/prepostagens?codigoObjeto=${encodeURIComponent(row.codigo_objeto || '')}&page=0&size=1`, `/prepostagem/v2/prepostagens?id=${encodeURIComponent(row.prepostagem_id)}&page=0&size=1`];
      const errs: string[] = [];
      for (const p of tries) { try { const r: any = await cf(p, { method: 'GET' }); one = r?.itens?.[0] || r?.content?.[0] || r; break; } catch (e) { errs.push(e instanceof Error ? e.message : String(e)); } }
      if (!one) one = { errors: errs };
      let label: any = null;
      const recibo = row.response?.label_recibo;
      if (recibo) { try { const d: any = await cf(`/prepostagem/v1/prepostagens/rotulo/download/assincrono/${encodeURIComponent(recibo)}`, { method: 'GET' }); label = d?.pdfBytes ? { pdf: true } : (d && typeof d === 'object' ? Object.fromEntries(Object.entries(d).map(([k, v]) => [k, typeof v === 'string' && v.length > 200 ? `[${v.length} chars]` : v])) : d); } catch (e) { label = { error: e instanceof Error ? e.message : String(e) }; } }
      const pick = (o: any) => o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).filter(([k]) => /codigo|status|valid|prazo|autoriz|tipo|logReversa|servico/i.test(k))) : o;
      return reply({ correios: pick(one), raw_keys: one && typeof one === "object" ? Object.keys(one).slice(0, 40) : null, raw: JSON.stringify(one).slice(0, 1500), label });
    }

    if (b.action === 'link_troca') {
      // Liga a nota de devolução de uma reversa à troca aberta DA MESMA venda. Nunca emite nota.
      const { data: rv } = await db.from('correios_reverse_shipments').select('id, sale_id, devolucao_doc_id').eq('codigo_objeto', b.codigo_objeto).neq('status', 'cancelada').order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (!rv) return reply({ linked: false, reason: 'reversa não encontrada (código digitado à mão)' });
      const { data: td } = await db.from('trocas_devolucoes').select('id, pedido_original_id, devolucao_doc_id, status').eq('id', b.troca_id).maybeSingle();
      if (!td) return reply({ error: 'Troca não encontrada' }, 404);
      if (td.pedido_original_id !== rv.sale_id) return reply({ error: 'A reversa é de outra venda' }, 409);
      if (!rv.devolucao_doc_id) return reply({ linked: false, reason: 'reversa sem nota de devolução' });
      if (td.devolucao_doc_id && td.devolucao_doc_id !== rv.devolucao_doc_id) {
        const { data: cur } = await db.from('fiscal_documents').select('status').eq('id', td.devolucao_doc_id).maybeSingle();
        if (cur && ['authorized', 'pending_sefaz'].includes(String(cur.status))) return reply({ error: 'A troca já tem outra nota de devolução' }, 409);
      }
      const { data: doc } = await db.from('fiscal_documents').select('id, chave_acesso, troca_devolucao_id').eq('id', rv.devolucao_doc_id).maybeSingle();
      if (doc?.troca_devolucao_id && doc.troca_devolucao_id !== td.id) return reply({ error: 'A nota já está ligada a outra troca' }, 409);
      await db.from('fiscal_documents').update({ troca_devolucao_id: td.id }).eq('id', rv.devolucao_doc_id).is('troca_devolucao_id', null);
      await db.from('trocas_devolucoes').update({ devolucao_doc_id: rv.devolucao_doc_id, chave_devolucao: doc?.chave_acesso || null }).eq('id', td.id);
      return reply({ linked: true });
    }

    if (b.action === 'mark_sent') {
      const { data } = await db.from('correios_reverse_shipments').update({ sent_at: new Date().toISOString() }).eq('id', b.id).is('sent_at', null).select(COLS).maybeSingle();
      return reply({ item: data ? await withUrl(data) : await withUrl(await get(b.id)) });
    }

    if (b.action === 'cancel') {
      const row = await get(b.id);
      if (row.status === 'postada' || row.status === 'entregue') throw fail('Objeto já postado não pode ser cancelado');
      if (row.status === 'cancelada') return reply({ item: await withUrl(row) });
      if (row.prepostagem_id) { const { cf } = await cws(); await cf(`/prepostagem/v1/prepostagens/${encodeURIComponent(row.prepostagem_id)}`, { method: 'DELETE' }); }
      await db.from('correios_reverse_shipments').update({ status: 'cancelada', updated_at: new Date().toISOString() }).eq('id', row.id);
      return reply({ item: await withUrl({ ...row, status: 'cancelada' }) });
    }
    return reply({ error: 'Ação desconhecida' }, 400);
  } catch (e) {
    const status = (e as any)?.status || 500;
    return reply({ error: e instanceof Error ? e.message : 'Erro inesperado' }, status);
  }
}));
