import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { BarChart3, Eye, ListChecks, Loader2, Pencil, Plus, Send, Settings2, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { jpegCopyOfWebp } from "@/lib/whatsapp/webpToJpeg";
import { SizeOfferPanel } from "@/components/events/SizeOfferPanel";
import {
  RUN_REASON, RUN_STATUS, WEEK_DAYS, offerLinkMessage, offerPhotoCaption, offerPhotosClosing, offerVitrineUrl, previewTemplate, buildTestComponents, buildVariablesConfig, choicesFromConfig, missingVariable, templateProblem, templateSlots,
  CAL_SIZES, calendarFromLegacy, calendarSizes, cleanCalendar, fixedSizeProblem, launchPhotosClosing, toggleCalendar,
  type SizeCalendar, type VarChoice,
} from "@/lib/marketing/sizeCampaign";

const db = supabase as any;
const brl = (n: number) => Number(n || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const errText = (e: any) => String(e?.message || "Não foi possível salvar.").replace(/^[A-Z_]+:\s*/, "");
const dateTime = (iso: string | null) => iso ? new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
const day = (d: string) => d.split("-").reverse().slice(0, 2).join("/");

interface SizeRow { tamanho: string; clientes: number; produtos: number; pares: number; lancamentos?: number; lancamentos_pares?: number }
interface Run { id?: string; tamanhos?: string[] | null; dia: string; status: string; motivo: string | null; publico: number; controle: number; enviadas: number; aceitaram?: number; fotos?: number; cliques: number; pedidos: number; pagos: number; valor: number }
interface Campaign {
  id: string; nome: string; event_id: string; slug: string | null; tamanhos: string[]; whatsapp_number_id: string; template_name: string; template_language: string;
  template_category: string | null; template_components: any[]; variables_config: Record<string, any>; header_media_url: string | null;
  intervalo_dias: number; hora: number; minuto: number; dias_semana: number[]; max_clientes: number; acumula: "ate_10" | "nao"; controle: boolean;
  ativa: boolean; proxima_execucao: string | null; historico: Run[];
  ao_aceitar?: "link" | "fotos"; fotos_qtd?: number; fotos_repetir_dias?: number;
  assunto?: "oferta" | "lancamento"; calendario?: SizeCalendar | null; intervalo_cliente_dias?: number; botao_aceita?: string | null; botao_recusa?: string | null; botao_recusa_efeito?: "pular" | "descadastrar" | null;
  bloqueio_motivo?: string | null; link_ver_todos?: string | null;
}
interface Form {
  id: string | null; nome: string; tamanhos: string[]; whatsapp_number_id: string; template_name: string; intervalo_dias: string; horario: string;
  dias_semana: number[]; max_clientes: string; acumula: "ate_10" | "nao"; controle: boolean; header_media_url: string;
  ao_aceitar: "link" | "fotos"; fotos_qtd: string; fotos_repetir_dias: string;
  assunto: "oferta" | "lancamento"; calendario: SizeCalendar; intervalo_cliente_dias: string; botao_aceita: string; botao_recusa: string; botao_recusa_efeito: "pular" | "descadastrar"; link_ver_todos: string;
}
// Padrões das campanhas novas (30/12): 8h, 1 mensagem por cliente a cada 15 dias, grupo de comparação ligado, produto não repete por 60 dias.
const EMPTY: Form = { id: null, nome: "", tamanhos: [], whatsapp_number_id: "", template_name: "", intervalo_dias: "7", horario: "08:00", dias_semana: [1, 2, 3, 4, 5], max_clientes: "200", acumula: "ate_10", controle: true, header_media_url: "", ao_aceitar: "link", fotos_qtd: "6", fotos_repetir_dias: "60",
  assunto: "oferta", calendario: {}, intervalo_cliente_dias: "15", botao_aceita: "", botao_recusa: "", botao_recusa_efeito: "pular", link_ver_todos: "" };
// Rascunho pronto da primeira campanha (pedido do Matthews em 17/12): só preenche o formulário; nada é salvo nem enviado sem ele clicar.
const DRAFT_34 = {
  nome: "Ofertas número 34", tamanho: "34", instancia: "Meta Centro", template: "confirma_liv",
  texto: "com o número 34. Separei alguns pares do seu número e posso te mandar as fotos por aqui. Quer ver?",
};

interface PreviewPhoto { product_id: string; produto: string; cor: string | null; tamanho: string | null; preco_cheio: number; preco_oferta: number; desconto_pct: number; imagem: string }
interface Preview { tamanho: string; slug: string; ao_aceitar: string; fotos_qtd: number; produtos_com_foto: number; fotos: PreviewPhoto[]; fotos_sem_copia?: string[];
  assunto?: string; link_ver_todos?: string | null; modelos_aguardando?: number; modelos_vetados?: number }
interface ApprovalModel { modelo: string; situacao: "pendente" | "aprovado" | "vetado"; produto: string; tipo: string | null; cores: string[] | null; tamanhos: string[]; pares: number; preco_de: number; preco_cheio: number; desconto_max: number; imagem: string | null; foto_ok: boolean }
interface Approval { assunto: "oferta" | "lancamento"; totais: { pendente: number; aprovado: number; vetado: number }; modelos: ApprovalModel[] }
interface RunResult { enviadas: number; aceitaram: number; fotos: number; eu_quero: number; eu_quero_compraram: number; eu_quero_receita: number; janela_aberta: boolean;
  grupos: Record<"envio" | "controle", { clientes: number; compraram: number; receita: number; pct: number }> }
const SUBJECT = { oferta: "Ofertas", lancamento: "Lançamentos" } as const;

/** Mostra o texto como o WhatsApp mostra: *negrito* e ~riscado~. */
function WaText({ text }: { text: string }) {
  const parts = text.split(/(\*[^*\n]+\*|~[^~\n]+~)/g);
  return (
    <p className="whitespace-pre-wrap break-words text-sm">
      {parts.map((part, i) => part.length > 2 && part.startsWith("*") && part.endsWith("*") ? <strong key={i}>{part.slice(1, -1)}</strong>
        : part.length > 2 && part.startsWith("~") && part.endsWith("~") ? <s key={i}>{part.slice(1, -1)}</s> : <span key={i}>{part}</span>)}
    </p>
  );
}

/** Campanha por tamanho: uma tela só para escolher números, mensagem e rotina. Abre com 3 leituras, sem atualização automática. */
export function SizeCampaignPanel() {
  const [campaigns, setCampaigns] = useState<Campaign[] | null>(null);
  const [sizes, setSizes] = useState<SizeRow[]>([]);
  const [photo, setPhoto] = useState<{ date: string | null; today: boolean }>({ date: null, today: false });
  const [numbers, setNumbers] = useState<{ id: string; label: string | null; phone_display: string | null }[]>([]);
  const [templates, setTemplates] = useState<any[]>([]);
  const [loadingTemplates, setLoadingTemplates] = useState(false);
  const [form, setForm] = useState<Form | null>(null);
  const [choices, setChoices] = useState<Record<string, VarChoice>>({});
  const [busy, setBusy] = useState(false);
  const [productsOf, setProductsOf] = useState<Campaign | null>(null);
  const [testOf, setTestOf] = useState<Campaign | null>(null);
  const [testPhone, setTestPhone] = useState("");
  const [testSize, setTestSize] = useState("");
  const [previewOf, setPreviewOf] = useState<Campaign | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [approveOf, setApproveOf] = useState<Campaign | null>(null);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [approveFilter, setApproveFilter] = useState<{ size: string; status: "pendente" | "aprovado" | "vetado" }>({ size: "", status: "pendente" });
  const [resultOf, setResultOf] = useState<{ c: Campaign; run: Run } | null>(null);
  const [result, setResult] = useState<RunResult | null>(null);

  const load = useCallback(async () => {
    const [p, r] = await Promise.all([db.rpc("campanha_tamanho_painel"), db.rpc("campanha_tamanho_resumo", { p_event_id: null })]);
    if (p.error) { toast.error(p.error.message === "forbidden" ? "Só administrador abre esta tela." : "Não foi possível carregar as campanhas."); setCampaigns([]); return; }
    setCampaigns((p.data || []) as Campaign[]);
    if (!r.error && r.data) { setSizes((r.data.tamanhos || []) as SizeRow[]); setPhoto({ date: r.data.foto || null, today: !!r.data.foto_de_hoje }); }
  }, []);
  useEffect(() => {
    void load();
    db.from("whatsapp_numbers_safe").select("id, label, phone_display").eq("provider", "meta").eq("is_active", true).order("label")
      .then(({ data }: any) => setNumbers(data || []));
  }, [load]);

  const numberId = form?.whatsapp_number_id || "";
  useEffect(() => {
    if (!numberId) { setTemplates([]); return; }
    let alive = true;
    setLoadingTemplates(true);
    fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/meta-whatsapp-get-templates?whatsappNumberId=${numberId}`, { headers: { apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY } })
      .then((res) => res.json())
      .then((j) => { if (alive) setTemplates(j?.success ? (j.templates || []).filter((t: any) => t.status === "APPROVED") : []); })
      .catch(() => { if (alive) toast.error("Não foi possível buscar as mensagens aprovadas."); })
      .finally(() => { if (alive) setLoadingTemplates(false); });
    return () => { alive = false; };
  }, [numberId]);

  const editing = form?.id ? campaigns?.find((c) => c.id === form.id) || null : null;
  const template = useMemo(() => {
    if (!form?.template_name) return null;
    return templates.find((t) => t.name === form.template_name)
      || (editing && editing.template_name === form.template_name ? { name: editing.template_name, language: editing.template_language, category: editing.template_category, components: editing.template_components } : null);
  }, [templates, form?.template_name, editing]);
  const slots = useMemo(() => templateSlots(template?.components || []), [template]);
  const problem = template ? templateProblem(slots, form?.assunto) : null;

  const open = (c?: Campaign) => {
    if (!c) { setForm({ ...EMPTY }); setChoices({}); return; }
    setForm({
      id: c.id, nome: c.nome, tamanhos: c.tamanhos, whatsapp_number_id: c.whatsapp_number_id, template_name: c.template_name, intervalo_dias: String(c.intervalo_dias),
      horario: `${String(c.hora).padStart(2, "0")}:${String(c.minuto).padStart(2, "0")}`, dias_semana: c.dias_semana, max_clientes: String(c.max_clientes),
      acumula: c.acumula, controle: c.controle, header_media_url: c.header_media_url || "",
      ao_aceitar: c.ao_aceitar === "fotos" ? "fotos" : "link", fotos_qtd: String(c.fotos_qtd ?? 6), fotos_repetir_dias: String(c.fotos_repetir_dias ?? 60),
      assunto: c.assunto === "lancamento" ? "lancamento" : "oferta",
      // Campanha antiga (um bloco de números): aparece na grade com os mesmos números em todos os dias dela.
      calendario: cleanCalendar(c.calendario && Object.keys(c.calendario).length ? c.calendario : calendarFromLegacy(c.dias_semana, c.tamanhos)),
      intervalo_cliente_dias: String(c.intervalo_cliente_dias ?? 15), botao_aceita: c.botao_aceita || "", botao_recusa: c.botao_recusa || "", botao_recusa_efeito: c.botao_recusa_efeito === "descadastrar" ? "descadastrar" : "pular", link_ver_todos: c.link_ver_todos || "",
    });
    setChoices(choicesFromConfig(templateSlots(c.template_components), c.variables_config, c.slug));
  };
  const openDraft34 = () => {
    const n = numbers.find((x) => (x.label || "").trim().toLowerCase() === DRAFT_34.instancia.toLowerCase());
    setForm({ ...EMPTY, nome: DRAFT_34.nome, tamanhos: [DRAFT_34.tamanho], calendario: calendarFromLegacy([1, 2, 3, 4, 5], [DRAFT_34.tamanho]), whatsapp_number_id: n?.id || "", template_name: n ? DRAFT_34.template : "", ao_aceitar: "fotos" });
    setChoices({ body_1: { kind: "nome" }, body_2: { kind: "texto", text: DRAFT_34.texto } });
    if (!n) toast.info("Escolha o WhatsApp oficial e a mensagem aprovada.");
  };
  const set = (patch: Partial<Form>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const save = async () => {
    if (!form) return;
    if (!form.nome.trim()) { toast.error("Dê um nome para a campanha."); return; }
    const calendario = cleanCalendar(form.calendario), numeros = calendarSizes(calendario);
    if (!numeros.length) { toast.error("Marque pelo menos um número."); return; }
    if (!template) { toast.error("Escolha o WhatsApp e a mensagem aprovada."); return; }
    if (problem) { toast.error(problem); return; }
    const missing = missingVariable(slots, choices);
    if (missing) { toast.error(missing); return; }
    const fixed = fixedSizeProblem(slots, choices, numeros);
    if (fixed) { toast.error(fixed); return; }
    if (slots.headerMedia && !form.header_media_url.trim()) { toast.error("Essa mensagem tem imagem: informe o link da imagem."); return; }
    const fotos = form.assunto === "lancamento" || form.ao_aceitar === "fotos";
    const fotosQtd = Number(form.fotos_qtd), fotosDias = Number(form.fotos_repetir_dias), cliDias = Number(form.intervalo_cliente_dias);
    if (fotos && (!(fotosQtd >= 1 && fotosQtd <= 10) || !(fotosDias >= 1 && fotosDias <= 365))) { toast.error("Fotos: de 1 a 10 por cliente, e de 1 a 365 dias para repetir um produto."); return; }
    if (!(cliDias >= 1 && cliDias <= 90)) { toast.error("O intervalo por cliente fica entre 1 e 90 dias."); return; }
    if (slots.quickReplies.length >= 2 && form.botao_aceita && form.botao_aceita === form.botao_recusa) { toast.error("O botão que aceita e o botão negativo precisam ser diferentes."); return; }
    const [h, m] = form.horario.split(":").map(Number);
    setBusy(true);
    const { error } = await db.rpc("campanha_tamanho_salvar", { p: {
      id: form.id, nome: form.nome.trim(), assunto: form.assunto, calendario, whatsapp_number_id: form.whatsapp_number_id,
      template_name: template.name, template_language: template.language, template_category: template.category || null, template_components: template.components,
      variables_config: buildVariablesConfig(slots, choices), header_media_url: form.header_media_url.trim() || null,
      intervalo_cliente_dias: cliDias, hora: h, minuto: m || 0, max_clientes: Number(form.max_clientes),
      acumula: form.acumula, controle: form.controle,
      // Sem escolha na tela vale a ordem da mensagem: 1º botão aceita, 2º é o negativo (por padrão só pula esta vez).
      botao_aceita: form.botao_aceita || slots.quickReplies[0] || null, botao_recusa: form.botao_recusa || slots.quickReplies[1] || null,
      botao_recusa_efeito: form.botao_recusa_efeito,
      ao_aceitar: fotos ? "fotos" : "link", ...(fotos ? { fotos_qtd: fotosQtd, fotos_repetir_dias: fotosDias } : {}),
      ...(form.assunto === "lancamento" ? { link_ver_todos: form.link_ver_todos.trim() || null } : {}),
    } });
    setBusy(false);
    if (error) { toast.error(errText(error)); return; }
    toast.success(form.id ? "Campanha salva." : "Campanha criada. Ela começa desligada.");
    setForm(null);
    await load();
  };

  const switchOn = async (c: Campaign, on: boolean) => {
    if (on && !window.confirm(`Ligar a campanha "${c.nome}"? A partir da próxima foto do dia ela envia sozinha, nos dias do calendário, para até ${c.max_clientes} clientes por envio. Cada cliente recebe no máximo 1 mensagem de campanha a cada ${c.intervalo_cliente_dias ?? 15} dias.`)) return;
    const { error } = await db.rpc("campanha_tamanho_ligar", { p_id: c.id, p_on: on });
    if (error) { toast.error(errText(error)); return; }
    toast.success(on ? "Campanha ligada." : "Campanha desligada. Envio que ainda não saiu foi cancelado.");
    await load();
  };

  const sendTest = async () => {
    if (!testOf || !testOf.slug) return;
    setBusy(true);
    try {
      // O servidor confere na Meta se a mensagem ainda é de utilidade ANTES de qualquer coisa; se não for, nada sai.
      const { data: sess } = await supabase.auth.getSession();
      const call = async (body: Record<string, unknown>) => {
        const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/campanha-tamanho-teste`, {
          method: "POST",
          headers: { apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${sess.session?.access_token ?? ""}`, "Content-Type": "application/json" },
          body: JSON.stringify({ rotina_id: testOf.id, phone: testPhone.replace(/\D/g, ""), size: testSize, ...body }),
        });
        const j = await res.json().catch(() => null);
        if (!j?.ok) { if (j?.blocked) void load(); throw new Error(typeof j?.error === "string" ? j.error : "Falha no envio do teste."); }
        return j;
      };
      const prep = await call({ action: "preparar" });
      const s = templateSlots(testOf.template_components);
      const components = buildTestComponents(s, testOf.variables_config, { firstName: "Teste", slug: testOf.slug, size: testSize, token: String(prep.token), headerMediaUrl: testOf.header_media_url });
      await call({ action: "enviar", components });
      toast.success("Teste enviado só para esse telefone.");
      setTestOf(null);
    } catch (e: any) { toast.error(errText(e)); }
    setBusy(false);
  };

  // Prévia: 1 leitura só ao abrir; não reserva, não grava e não envia nada.
  const previewReq = useRef(0);
  const [preparing, setPreparing] = useState(0);
  const closePreview = () => { previewReq.current++; setPreviewOf(null); setPreview(null); setPreparing(0); };
  const openPreview = async (c: Campaign, size?: string, prepare = true) => {
    const req = ++previewReq.current;
    setPreviewOf(c); setPreview(null); setPreparing(0);
    const { data, error } = await db.rpc("campanha_tamanho_previa", { p_id: c.id, p_size: size || c.tamanhos[0] || null });
    if (req !== previewReq.current) return; // resposta atrasada de outra campanha, outro número ou prévia já fechada
    if (error) { toast.error(errText(error)); closePreview(); return; }
    setPreview(data as Preview);
    // Fotos geradas por IA só existem em WebP: prepara a cópia JPG (uma vez por foto) e relê a prévia uma única vez.
    const missing = (data as Preview).fotos_sem_copia || [];
    if (!missing.length || !prepare) return;
    setPreparing(missing.length);
    let done = 0;
    for (const url of missing) {
      if (req !== previewReq.current) return;
      if (await jpegCopyOfWebp(url)) done++;
    }
    if (req !== previewReq.current) return;
    setPreparing(0);
    if (done) await openPreview(c, size, false);
  };

  // Aprovação dos produtos: 1 leitura ao abrir ou trocar o filtro; aprovar/vetar grava quem decidiu.
  const loadApproval = async (c: Campaign, f = approveFilter) => {
    setApproveOf(c); setApproveFilter(f); setApproval(null);
    const { data, error } = await db.rpc("campanha_tamanho_aprovacao_lista", { p_rotina: c.id, p_size: f.size || null, p_status: f.status, p_limit: 100, p_offset: 0 });
    if (error) { toast.error(errText(error)); setApproveOf(null); return; }
    setApproval(data as Approval);
  };
  const decide = async (modelos: string[], status: "aprovado" | "vetado" | "pendente") => {
    if (!approveOf || !approval || !modelos.length) return;
    setBusy(true);
    const { error } = await db.rpc("campanha_tamanho_aprovar", { p_assunto: approval.assunto, p_modelos: modelos, p_status: status });
    setBusy(false);
    if (error) { toast.error(errText(error)); return; }
    toast.success(status === "aprovado" ? "Aprovado." : status === "vetado" ? "Vetado: não entra na campanha." : "Voltou para aguardando.");
    await loadApproval(approveOf);
  };
  // Resultado de um envio: 1 leitura, só quando pedido.
  const openResult = async (c: Campaign, run: Run) => {
    if (!run.id) return;
    setResultOf({ c, run }); setResult(null);
    const { data, error } = await db.rpc("campanha_tamanho_resultado", { p_execucao: run.id });
    if (error) { toast.error(errText(error)); setResultOf(null); return; }
    setResult(data as RunResult);
  };

  const sizeInfo = (t: string) => sizes.find((s) => s.tamanho === t);
  const gridSizes = sizes.length ? sizes.map((x) => x.tamanho) : CAL_SIZES;
  const formSizes = calendarSizes(form?.calendario);
  const total = formSizes.reduce((acc, t) => { const s = sizeInfo(t); return { c: acc.c + (s?.clientes || 0), p: acc.p + ((form?.assunto === "lancamento" ? s?.lancamentos : s?.produtos) || 0) }; }, { c: 0, p: 0 });

  if (!campaigns) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>Campanha por tamanho</CardTitle>
            <CardDescription>
              Escolha em que dia cada número recebe e a mensagem. Cada cliente recebe no máximo 1 mensagem a cada 15 dias, alternando ofertas e lançamentos, só com produtos aprovados.
              {" "}{photo.date ? `Ofertas lidas em ${day(photo.date)}${photo.today ? " (hoje)" : ""}.` : "Ainda não há ofertas lidas: a leitura acontece de madrugada."}
            </CardDescription>
          </div>
          {!form && (
            <div className="flex flex-wrap gap-2">
              {campaigns.length === 0 && <Button variant="outline" onClick={openDraft34}>Usar rascunho “Ofertas número 34”</Button>}
              <Button onClick={() => open()}><Plus className="mr-1 h-4 w-4" />Nova campanha</Button>
            </div>
          )}
        </CardHeader>
        {!form && (
          <CardContent className="space-y-3">
            {campaigns.length === 0 && <p className="text-sm text-muted-foreground">Nenhuma campanha criada ainda.</p>}
            {campaigns.map((c) => (
              <div key={c.id} className="space-y-3 rounded-md border p-3">
                <div className="flex flex-wrap items-center gap-3">
                  <Switch id={`on-${c.id}`} checked={c.ativa} onCheckedChange={(v) => void switchOn(c, v)} aria-label={`Ligar ${c.nome}`} />
                  <Label htmlFor={`on-${c.id}`} className="text-base font-semibold">{c.nome}</Label>
                  <Badge variant={c.ativa ? "default" : "secondary"}>{c.ativa ? "Ligada" : "Desligada"}</Badge>
                  <Badge variant="outline">{SUBJECT[c.assunto === "lancamento" ? "lancamento" : "oferta"]}</Badge>
                  <span className="text-sm text-muted-foreground">Números {c.tamanhos.join(", ")} · 1 mensagem por cliente a cada {c.intervalo_cliente_dias ?? 15} dias · até {c.max_clientes} clientes por envio · ao aceitar: {c.ao_aceitar === "fotos" ? `${c.fotos_qtd ?? 6} fotos no WhatsApp` : "link da vitrine"}</span>
                </div>
                {(c.bloqueio_motivo || String(c.template_category || "").toUpperCase() !== "UTILITY") && (
                  <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive bg-destructive/10 p-3 text-sm font-medium text-destructive">
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>Campanha barrada: a mensagem “{c.template_name}” não é de utilidade na Meta{c.template_category ? ` (agora: ${c.template_category})` : ""}. Nada é enviado enquanto estiver assim. Edite a campanha e escolha uma mensagem de utilidade.</span>
                  </div>
                )}
                <p className="text-sm">{c.ativa ? <>Próximo envio: <strong>{dateTime(c.proxima_execucao)}</strong> (se houver ofertas lidas no dia)</> : "Desligada: não envia nada."}</p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => open(c)}><Pencil className="mr-1 h-4 w-4" />Editar</Button>
                  <Button size="sm" variant="outline" onClick={() => void loadApproval(c, { size: "", status: "pendente" })}><ListChecks className="mr-1 h-4 w-4" />Aprovar produtos</Button>
                  {c.assunto !== "lancamento" && <Button size="sm" variant="outline" onClick={() => setProductsOf(c)}><Settings2 className="mr-1 h-4 w-4" />Ajustar produtos</Button>}
                  <Button size="sm" variant="outline" onClick={() => void openPreview(c)}><Eye className="mr-1 h-4 w-4" />Ver prévia</Button>
                  <Button size="sm" variant="outline" onClick={() => { setTestOf(c); setTestSize(c.tamanhos[0] || "36"); }}><Send className="mr-1 h-4 w-4" />Enviar teste para mim</Button>
                </div>
                {c.historico.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1 pr-3">Dia</th><th className="pr-3">Situação</th><th className="pr-3">Enviadas</th><th className="pr-3">Aceitaram</th><th className="pr-3">Fotos</th><th className="pr-3">Cliques</th><th className="pr-3">Pedidos</th><th className="pr-3">Pagos</th><th className="pr-3">Valor</th><th /></tr></thead>
                      <tbody>
                        {c.historico.map((h) => (
                          <tr key={h.dia} className="border-t">
                            <td className="py-1 pr-3">{day(h.dia)}{h.tamanhos?.length ? ` · ${h.tamanhos.join(", ")}` : ""}</td>
                            <td className="pr-3">{RUN_STATUS[h.status] || h.status}{h.motivo ? ` — ${RUN_REASON[h.motivo] || h.motivo}` : ""}</td>
                            <td className="pr-3">{h.enviadas}{h.publico ? ` de ${h.publico}` : ""}</td>
                            <td className="pr-3">{h.aceitaram ?? 0}</td><td className="pr-3">{h.fotos ?? 0}</td>
                            <td className="pr-3">{h.cliques}</td><td className="pr-3">{h.pedidos}</td><td className="pr-3">{h.pagos}</td><td className="pr-3">{brl(h.valor)}</td>
                            <td>{h.id && <Button size="sm" variant="ghost" onClick={() => void openResult(c, h)}><BarChart3 className="mr-1 h-4 w-4" />Resultado</Button>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ))}
          </CardContent>
        )}
      </Card>

      {form && (
        <Card>
          <CardHeader><CardTitle>{form.id ? "Editar campanha" : "Nova campanha"}</CardTitle></CardHeader>
          <CardContent className="space-y-6">
            <div className="space-y-1">
              <Label htmlFor="sc-nome">Nome da campanha</Label>
              <Input id="sc-nome" className="max-w-sm" maxLength={60} value={form.nome} onChange={(e) => set({ nome: e.target.value })} placeholder="Ex.: Ofertas 34 a 39" />
            </div>
            <div className="space-y-1">
              <Label>Assunto</Label>
              <Select value={form.assunto} disabled={!!form.id} onValueChange={(v) => set({ assunto: v as Form["assunto"], ...(v === "lancamento" ? { ao_aceitar: "fotos" as const } : {}) })}>
                <SelectTrigger className="w-72" aria-label="Assunto"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="oferta">Ofertas (produtos com desconto)</SelectItem><SelectItem value="lancamento">Lançamentos (chegaram nos últimos 15 dias)</SelectItem></SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">A cliente recebe uma mensagem a cada {form.intervalo_cliente_dias || 15} dias, alternando os assuntos: se a última foi oferta, a próxima é lançamento, e vice-versa.</p>
            </div>

            <section className="space-y-2">
              <h3 className="font-semibold">1. Calendário: em que dia cada número recebe</h3>
              <div className="overflow-x-auto">
                <table className="text-sm">
                  <thead><tr><th className="pr-2 text-left text-xs text-muted-foreground">Número</th>{WEEK_DAYS.map((d) => <th key={d.n} className="px-1 text-xs font-medium">{d.label}</th>)}<th className="pl-3 text-left text-xs text-muted-foreground">Hoje</th></tr></thead>
                  <tbody>
                    {gridSizes.map((t) => {
                      const s = sizeInfo(t);
                      return (
                        <tr key={t} className="border-t">
                          <td className="pr-2 text-base font-bold">{t}</td>
                          {WEEK_DAYS.map((d) => {
                            const on = (form.calendario[String(d.n)] || []).includes(t);
                            return (
                              <td key={d.n} className="p-1">
                                <button type="button" aria-pressed={on} aria-label={`${d.label} ${t}`} onClick={() => set({ calendario: toggleCalendar(form.calendario, d.n, t) })}
                                  className={`h-7 w-9 rounded border-2 text-xs font-bold transition ${on ? "border-primary bg-primary text-primary-foreground" : "border-border"}`}>{on ? "✓" : ""}</button>
                              </td>
                            );
                          })}
                          <td className="pl-3 text-xs text-muted-foreground">{s?.clientes ?? 0} clientes · {form.assunto === "lancamento" ? `${s?.lancamentos ?? 0} lançamentos · ${s?.lancamentos_pares ?? 0} pares` : `${s?.produtos ?? 0} produtos · ${s?.pares ?? 0} pares`}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <p className="text-sm text-muted-foreground">
                {formSizes.length ? `Marcado: cerca de ${total.c} clientes e ${total.p} ${form.assunto === "lancamento" ? "lançamentos" : "produtos em oferta"} hoje.` : "Marque em que dia cada número recebe."}
                {" "}Pode espalhar os números pela semana: quem já recebeu nos últimos {form.intervalo_cliente_dias || 15} dias não recebe de novo. Número sem produto aprovado no dia não recebe mensagem.
              </p>
            </section>

            <section className="space-y-1">
              <h3 className="font-semibold">2. Produtos</h3>
              <p className="text-sm text-muted-foreground">
                {form.assunto === "lancamento"
                  ? "Automático: produtos da Loja Pérola com foto que chegaram pela primeira vez nos últimos 15 dias (entrada de nota, grade ou etiqueta), a preço cheio."
                  : "Automático: entram os produtos parados ou em excesso da Loja Pérola que têm foto, lidos toda madrugada."}
                {" "}<strong>A campanha só envia produto aprovado:</strong> depois de salvar, use “Aprovar produtos” na lista para aprovar ou vetar cada modelo.
              </p>
            </section>

            <section className="space-y-3">
              <h3 className="font-semibold">3. Mensagem</h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label>WhatsApp oficial</Label>
                  <Select value={form.whatsapp_number_id} onValueChange={(v) => { set({ whatsapp_number_id: v, template_name: "" }); setChoices({}); }}>
                    <SelectTrigger aria-label="WhatsApp oficial"><SelectValue placeholder="Escolha" /></SelectTrigger>
                    <SelectContent>{numbers.map((n) => <SelectItem key={n.id} value={n.id}>{n.label || n.phone_display || n.id}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label>Mensagem aprovada</Label>
                  <Select value={form.template_name} onValueChange={(v) => { set({ template_name: v }); setChoices({}); }} disabled={!form.whatsapp_number_id || loadingTemplates}>
                    <SelectTrigger aria-label="Mensagem aprovada"><SelectValue placeholder={loadingTemplates ? "Carregando..." : "Escolha"} /></SelectTrigger>
                    <SelectContent>
                      {editing && form.template_name === editing.template_name && !templates.some((t) => t.name === editing.template_name) && <SelectItem value={editing.template_name}>{editing.template_name}</SelectItem>}
                      {templates.map((t) => <SelectItem key={`${t.name}-${t.language}`} value={t.name}>{t.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              {template && (
                <div className="space-y-3 rounded-md border p-3 text-sm">
                  <p className="whitespace-pre-wrap">{(template.components || []).find((c: any) => String(c.type).toUpperCase() === "BODY")?.text}</p>
                  {problem ? <p className="font-medium text-destructive">{problem}</p> : (
                    <p className="text-muted-foreground">
                      {slots.quickReplies.length > 0 && `Botões: ${slots.quickReplies.join(" / ")}. Quem tocar em “quero” recebe ${form.ao_aceitar === "fotos" ? "as fotos dos produtos do número dela" : "o link das ofertas do número dela"}. `}
                      {slots.urlButtons.length > 0 && "Botão de link: abre a vitrine já no número de cada cliente."}
                    </p>
                  )}
                  {[...slots.headerVars.map((n) => [`header_${n}`, n] as const), ...slots.bodyVars.map((n) => [`body_${n}`, n] as const)].map(([key, n]) => {
                    const c = choices[key] || (n === 1 ? { kind: "nome" } : { kind: "texto", text: "" }) as VarChoice;
                    return (
                      <div key={key} className="flex flex-wrap items-center gap-2">
                        <Label className="w-28">{`{{${n}}}`} {key.startsWith("header") ? "(título)" : ""}</Label>
                        <Select value={c.kind} onValueChange={(v) => setChoices((p) => ({ ...p, [key]: { kind: v as VarChoice["kind"], text: v === "texto" ? c.text || "" : undefined } }))}>
                          <SelectTrigger className="w-56" aria-label={`Conteúdo da variável ${n}`}><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="nome">Primeiro nome da cliente</SelectItem>
                            <SelectItem value="numero">Número que ela calça</SelectItem>
                            {form.assunto !== "lancamento" && <SelectItem value="link">Link das ofertas dela</SelectItem>}
                            <SelectItem value="texto">Texto fixo</SelectItem>
                          </SelectContent>
                        </Select>
                        {c.kind === "texto" && <Input className="w-64" aria-label={`Texto da variável ${n}`} value={c.text || ""} onChange={(e) => setChoices((p) => ({ ...p, [key]: { kind: "texto", text: e.target.value } }))} />}
                      </div>
                    );
                  })}
                  {fixedSizeProblem(slots, choices, formSizes) && <p role="alert" className="font-medium text-destructive">{fixedSizeProblem(slots, choices, formSizes)}</p>}
                  {slots.quickReplies.length >= 2 && (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <Label>Botão que aceita (manda {form.assunto === "lancamento" || form.ao_aceitar === "fotos" ? "as fotos" : "o link"})</Label>
                        <Select value={form.botao_aceita || slots.quickReplies[0]} onValueChange={(v) => set({ botao_aceita: v })}>
                          <SelectTrigger aria-label="Botão que aceita"><SelectValue /></SelectTrigger>
                          <SelectContent>{slots.quickReplies.map((b) => <SelectItem key={b} value={b}>{b}</SelectItem>)}</SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1">
                        <Label>Botão negativo</Label>
                        <Select value={form.botao_recusa || slots.quickReplies[1]} onValueChange={(v) => set({ botao_recusa: v })}>
                          <SelectTrigger aria-label="Botão negativo"><SelectValue /></SelectTrigger>
                          <SelectContent>{slots.quickReplies.map((b) => <SelectItem key={b} value={b}>{b}</SelectItem>)}</SelectContent>
                        </Select>
                      </div>
                      <div className="space-y-1 sm:col-span-2">
                        <Label>O que o botão negativo faz</Label>
                        <Select value={form.botao_recusa_efeito} onValueChange={(v) => set({ botao_recusa_efeito: v as "pular" | "descadastrar" })}>
                          <SelectTrigger aria-label="O que o botão negativo faz"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="pular">Pula só esta vez (ela continua no rodízio)</SelectItem>
                            <SelectItem value="descadastrar">Descadastra (igual a responder PARAR)</SelectItem>
                          </SelectContent>
                        </Select>
                        <p className="text-muted-foreground">Quem responder PARAR é descadastrada de qualquer forma.</p>
                      </div>
                    </div>
                  )}
                  {String(template.category || "").toUpperCase() !== "UTILITY" && <p role="alert" className="font-medium text-destructive">Essa mensagem está como {template.category || "sem categoria"} na Meta. A campanha só envia com mensagem de utilidade.</p>}
                  {slots.headerMedia && (
                    <div className="space-y-1">
                      <Label htmlFor="sc-img">Link da imagem da mensagem</Label>
                      <Input id="sc-img" value={form.header_media_url} onChange={(e) => set({ header_media_url: e.target.value })} placeholder="https://..." />
                    </div>
                  )}
                </div>
              )}
            </section>

            <section className="space-y-3">
              <h3 className="font-semibold">4. Quando a cliente aceitar</h3>
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1">
                  <Label>Ao aceitar</Label>
                  <Select value={form.assunto === "lancamento" ? "fotos" : form.ao_aceitar} disabled={form.assunto === "lancamento"} onValueChange={(v) => set({ ao_aceitar: v as Form["ao_aceitar"] })}>
                    <SelectTrigger className="w-64" aria-label="Ao aceitar"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="link">Enviar o link da vitrine</SelectItem><SelectItem value="fotos">Enviar fotos no WhatsApp</SelectItem></SelectContent>
                  </Select>
                </div>
                {(form.ao_aceitar === "fotos" || form.assunto === "lancamento") && (
                  <>
                    <div className="space-y-1"><Label htmlFor="sc-fotos">Fotos por cliente (até 10)</Label><Input id="sc-fotos" className="w-32" type="number" min={1} max={10} value={form.fotos_qtd} onChange={(e) => set({ fotos_qtd: e.target.value })} /></div>
                    <div className="space-y-1"><Label htmlFor="sc-fotos-dias">Não repetir o mesmo produto por (dias)</Label><Input id="sc-fotos-dias" className="w-32" type="number" min={1} max={365} value={form.fotos_repetir_dias} onChange={(e) => set({ fotos_repetir_dias: e.target.value })} /></div>
                  </>
                )}
              </div>
              {form.assunto === "lancamento" && (
                <div className="space-y-1">
                  <Label htmlFor="sc-link-todos">Link “ver todos” (opcional)</Label>
                  <Input id="sc-link-todos" className="max-w-md" value={form.link_ver_todos} onChange={(e) => set({ link_ver_todos: e.target.value })} placeholder="https://..." />
                </div>
              )}
              <p className="text-sm text-muted-foreground">
                {form.assunto === "lancamento"
                  ? "Ela recebe de 3 a 6 fotos dos lançamentos do número dela, misturando tipos de produto, com nome, cor, número e preço cheio, e a chamada “Responde EU QUERO nessa foto”. Número com menos de 3 lançamentos aprovados não recebe."
                  : form.ao_aceitar === "fotos"
                  ? "Ela recebe uma foto por produto do número dela, com preço de/por e a chamada “Responde EU QUERO nessa foto”, e no fim o link para ver todos. Não repete produto que ela já recebeu no período acima e mostra primeiro o que ela nunca viu. Também vale se ela responder escrevendo “sim”, “quero” ou “pode mandar”."
                  : "Ela recebe o link da vitrine já no número dela."}
              </p>
            </section>

            <section className="space-y-3">
              <h3 className="font-semibold">5. Rotina</h3>
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1"><Label htmlFor="sc-cli">Cada cliente recebe 1 mensagem a cada (dias)</Label><Input id="sc-cli" className="w-28" type="number" min={1} max={90} value={form.intervalo_cliente_dias} onChange={(e) => set({ intervalo_cliente_dias: e.target.value })} /></div>
                <div className="space-y-1"><Label htmlFor="sc-hora">Horário</Label><Input id="sc-hora" className="w-28" type="time" min="08:00" max="19:59" value={form.horario} onChange={(e) => set({ horario: e.target.value })} /></div>
                <div className="space-y-1"><Label htmlFor="sc-max">Máximo de clientes por envio</Label><Input id="sc-max" className="w-36" type="number" min={1} max={5000} value={form.max_clientes} onChange={(e) => set({ max_clientes: e.target.value })} /></div>
              </div>
              <p className="text-sm text-muted-foreground">O intervalo vale somando ofertas e lançamentos de todas as campanhas (convite de live é contado à parte). Nunca envia durante live nem junto de outro disparo: espera e tenta de novo. Antes de cada envio o sistema confere na Meta se a mensagem ainda é de utilidade; se não for, não envia.</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label>Acumula descontos (cupom e prêmio)</Label>
                  <Select value={form.acumula} onValueChange={(v) => set({ acumula: v as Form["acumula"] })}>
                    <SelectTrigger aria-label="Acumula descontos"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="ate_10">Só em oferta de até 10%</SelectItem><SelectItem value="nao">Não</SelectItem></SelectContent>
                  </Select>
                </div>
                <div className="flex items-center gap-2 pt-6">
                  <Switch id="sc-controle" checked={form.controle} onCheckedChange={(v) => set({ controle: v })} />
                  <Label htmlFor="sc-controle">Deixar 10% sem receber para medir o resultado</Label>
                </div>
              </div>
            </section>

            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void save()} disabled={busy}>{busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Salvar</Button>
              <Button variant="outline" onClick={() => setForm(null)} disabled={busy}>Cancelar</Button>
            </div>
            <p className="text-xs text-muted-foreground">Salvar não envia nada. A campanha só começa quando você ligar o botão dela na lista.</p>
          </CardContent>
        </Card>
      )}

      <Dialog open={!!productsOf} onOpenChange={(o) => !o && setProductsOf(null)}>
        <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
          <DialogHeader><DialogTitle>Ajustar produtos — {productsOf?.nome}</DialogTitle></DialogHeader>
          {productsOf && <SizeOfferPanel eventId={productsOf.event_id} simple />}
        </DialogContent>
      </Dialog>

      <Dialog open={!!previewOf} onOpenChange={(o) => !o && closePreview()}>
        <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
          <DialogHeader><DialogTitle>Prévia — {previewOf?.nome}</DialogTitle></DialogHeader>
          {previewOf && (() => {
            const isLaunch = previewOf.assunto === "lancamento";
            const msg = previewTemplate(previewOf.template_components, previewOf.variables_config, "Maria", preview?.tamanho || previewOf.tamanhos[0]);
            const info = preview ? sizeInfo(preview.tamanho) : undefined;
            const allUrl = preview ? offerVitrineUrl(preview.slug, preview.tamanho) : "";
            return (
              <div className="space-y-5">
                <p className="text-sm text-muted-foreground">Só para conferir: abrir esta prévia não envia nada e não separa produto para ninguém.</p>
                {previewOf.tamanhos.length > 1 && (
                  <div className="flex flex-wrap gap-2">
                    {previewOf.tamanhos.map((t) => <Button key={t} size="sm" variant={preview?.tamanho === t ? "default" : "outline"} onClick={() => void openPreview(previewOf, t)}>{t}</Button>)}
                  </div>
                )}
                <section className="space-y-2">
                  <h3 className="font-semibold">1. Mensagem que a cliente do número {preview?.tamanho || previewOf.tamanhos[0]} recebe</h3>
                  <div className="max-w-md space-y-2 rounded-md border bg-muted/40 p-3">
                    {msg.header && <p className="text-sm font-semibold">{msg.header}</p>}
                    <WaText text={msg.body} />
                    {msg.footer && <p className="text-xs text-muted-foreground">{msg.footer}</p>}
                    {msg.buttons.length > 0 && <div className="flex flex-wrap gap-2 border-t pt-2">{msg.buttons.map((b) => <Badge key={b} variant="outline">{b}</Badge>)}</div>}
                  </div>
                  <p className="text-xs text-muted-foreground">“Maria” é só exemplo: cada cliente recebe com o primeiro nome dela. O texto acima é exatamente o que quem calça {preview?.tamanho || previewOf.tamanhos[0]} vai ler; troque o número nos botões para conferir os outros.</p>
                </section>
                {!preview ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (
                  <>
                    <section className="space-y-2">
                      <h3 className="font-semibold">2. Depois que ela aceitar {preview.ao_aceitar === "fotos" ? `— ${preview.fotos.length} foto(s) do número ${preview.tamanho}, hoje` : "— link da vitrine"}</h3>
                      {preparing > 0 && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Preparando {preparing} foto(s) gerada(s) por IA para o WhatsApp…</p>}
                      {preparing === 0 && (preview.fotos_sem_copia?.length || 0) > 0 && <p className="text-sm text-destructive">{preview.fotos_sem_copia!.length} foto(s) gerada(s) por IA não puderam ser preparadas; esses produtos ficam de fora. Abra a prévia de novo para tentar outra vez.</p>}
                      {(preview.modelos_aguardando || 0) > 0 && <p className="text-sm text-destructive">{preview.modelos_aguardando} modelo(s) deste número aguardam aprovação e ficam de fora até serem aprovados (botão “Aprovar produtos”).</p>}
                      {preview.ao_aceitar === "fotos" && preview.fotos.length === 0 && <p className="text-sm text-destructive">{isLaunch ? "Hoje não há lançamento aprovado com foto para este número: quem calça esse número não recebe a mensagem." : "Hoje não há produto aprovado em oferta com foto que possa ser enviada neste número: quem calça esse número não recebe a mensagem."}</p>}
                      {preview.ao_aceitar === "fotos" && (
                        <div className="grid gap-3 sm:grid-cols-2">
                          {preview.fotos.map((f) => (
                            <div key={f.product_id} className="space-y-2 rounded-md border bg-muted/40 p-2">
                              <img src={f.imagem} alt={f.produto} loading="lazy" className="aspect-square w-full rounded object-cover" />
                              <WaText text={offerPhotoCaption(f)} />
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="max-w-md rounded-md border bg-muted/40 p-3">
                        <WaText text={isLaunch ? launchPhotosClosing(preview.tamanho, preview.link_ver_todos)
                          : preview.ao_aceitar === "fotos" && preview.fotos.length > 0 ? offerPhotosClosing(preview.tamanho, allUrl)
                          : offerLinkMessage(preview.tamanho, allUrl)} />
                      </div>
                      <p className="text-xs text-muted-foreground">No envio de verdade cada link leva também o código de acompanhamento da cliente, e o preço é conferido de novo na hora de cada foto.</p>
                    </section>
                    <section className="space-y-1">
                      <h3 className="font-semibold">3. Totais de hoje — número {preview.tamanho}</h3>
                      <p className="text-sm">
                        <strong>{info?.clientes ?? 0}</strong> clientes com esse número na ficha (saem até {previewOf.max_clientes} por envio) ·{" "}
                        {isLaunch ? <><strong>{info?.lancamentos ?? 0}</strong> lançamentos ({info?.lancamentos_pares ?? 0} pares)</> : <><strong>{info?.produtos ?? 0}</strong> produtos em oferta ({info?.pares ?? 0} pares)</>} ·{" "}
                        <strong>{preview.produtos_com_foto}</strong> aprovados e com foto que pode ir pelo WhatsApp.
                      </p>
                    </section>
                  </>
                )}
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      <Dialog open={!!approveOf} onOpenChange={(o) => !o && setApproveOf(null)}>
        <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
          <DialogHeader><DialogTitle>Aprovar produtos — {approveOf?.nome}</DialogTitle></DialogHeader>
          {approveOf && (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">A campanha só envia modelo aprovado. Vetado nunca entra. A decisão vale para todos os números e cores do modelo e fica gravada com quem decidiu.</p>
              <div className="flex flex-wrap items-center gap-2">
                {(["pendente", "aprovado", "vetado"] as const).map((st) => (
                  <Button key={st} size="sm" variant={approveFilter.status === st ? "default" : "outline"} onClick={() => void loadApproval(approveOf, { ...approveFilter, status: st })}>
                    {st === "pendente" ? "Aguardando aprovação" : st === "aprovado" ? "Aprovados" : "Vetados"}{approval ? ` (${approval.totais[st]})` : ""}
                  </Button>
                ))}
                <Select value={approveFilter.size || "todos"} onValueChange={(v) => void loadApproval(approveOf, { ...approveFilter, size: v === "todos" ? "" : v })}>
                  <SelectTrigger className="w-40" aria-label="Número"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="todos">Todos os números</SelectItem>{approveOf.tamanhos.map((t) => <SelectItem key={t} value={t}>Número {t}</SelectItem>)}</SelectContent>
                </Select>
                {approval && approveFilter.status === "pendente" && approval.modelos.length > 0 && (
                  <Button size="sm" disabled={busy} onClick={() => void decide(approval.modelos.map((m) => m.modelo), "aprovado")}>Aprovar os {approval.modelos.length} desta lista</Button>
                )}
              </div>
              {!approval ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : approval.modelos.length === 0 ? (
                <p className="text-sm text-muted-foreground">{approveFilter.status === "pendente" ? "Nenhum modelo aguardando aprovação." : "Nenhum modelo nesta lista."}</p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  {approval.modelos.map((m) => (
                    <div key={m.modelo} className="flex gap-3 rounded-md border p-2">
                      {m.imagem ? <img src={m.imagem} alt={m.produto} loading="lazy" className="h-24 w-24 shrink-0 rounded object-cover" /> : <div className="h-24 w-24 shrink-0 rounded bg-muted" />}
                      <div className="min-w-0 space-y-1 text-sm">
                        <p className="font-semibold leading-tight">{m.produto}</p>
                        <p className="text-xs text-muted-foreground">{(m.cores || []).join(", ")} · nº {m.tamanhos.join(", ")} · {m.pares} par(es)</p>
                        <p>{approval.assunto === "oferta" && m.desconto_max > 0 ? <>a partir de <strong>{brl(m.preco_de)}</strong> (até {Math.round(m.desconto_max)}% off)</> : <strong>{brl(m.preco_cheio)}</strong>}</p>
                        {!m.foto_ok && <p className="text-xs text-destructive">Foto ainda não pode ir pelo WhatsApp (abra a prévia para preparar).</p>}
                        <div className="flex flex-wrap gap-2">
                          {m.situacao !== "aprovado" && <Button size="sm" disabled={busy} onClick={() => void decide([m.modelo], "aprovado")}>Aprovar</Button>}
                          {m.situacao !== "vetado" && <Button size="sm" variant="outline" disabled={busy} onClick={() => void decide([m.modelo], "vetado")}>Vetar</Button>}
                          {m.situacao !== "pendente" && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void decide([m.modelo], "pendente")}>Desfazer</Button>}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {approval && approval.modelos.length >= 100 && <p className="text-xs text-muted-foreground">Mostrando os 100 primeiros. Filtre por número para ver os outros.</p>}
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!resultOf} onOpenChange={(o) => !o && setResultOf(null)}>
        <DialogContent className="max-w-xl">
          <DialogHeader><DialogTitle>Resultado — {resultOf?.c.nome} — {resultOf ? day(resultOf.run.dia) : ""}</DialogTitle></DialogHeader>
          {!result ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (
            <div className="space-y-4 text-sm">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {[["Enviadas", result.enviadas], ["Aceitaram", result.aceitaram], ["Fotos", result.fotos], ["“EU QUERO” na foto", result.eu_quero]].map(([label, v]) => (
                  <div key={String(label)} className="rounded-md border p-2"><p className="text-xs text-muted-foreground">{label}</p><p className="text-lg font-bold">{v}</p></div>
                ))}
              </div>
              <table className="w-full">
                <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1">Compra em 7 dias</th><th>Clientes</th><th>Compraram</th><th>%</th><th>Receita</th></tr></thead>
                <tbody>
                  <tr className="border-t"><td className="py-1">Receberam a campanha</td><td>{result.grupos.envio.clientes}</td><td>{result.grupos.envio.compraram}</td><td>{result.grupos.envio.pct}%</td><td>{brl(result.grupos.envio.receita)}</td></tr>
                  <tr className="border-t"><td className="py-1">Grupo de comparação (não receberam)</td><td>{result.grupos.controle.clientes}</td><td>{result.grupos.controle.compraram}</td><td>{result.grupos.controle.pct}%</td><td>{brl(result.grupos.controle.receita)}</td></tr>
                </tbody>
              </table>
              <p>Das que responderam “EU QUERO” numa foto, <strong>{result.eu_quero_compraram}</strong> compraram em 7 dias ({brl(result.eu_quero_receita)}).</p>
              <p className="text-xs text-muted-foreground">
                {result.janela_aberta ? "Os 7 dias deste envio ainda não terminaram: os números de compra podem subir. " : ""}
                {result.grupos.controle.clientes === 0 ? "Este envio não teve grupo de comparação. " : ""}
                Conta qualquer compra da cliente no PDV, na live ou no site nesses 7 dias, fechada pela equipe ou pelo link.
              </p>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!testOf} onOpenChange={(o) => !o && setTestOf(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Enviar teste para mim</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">Envia a mensagem só para o telefone abaixo, com o texto do número escolhido. Não conta como envio para cliente nem entra no resultado. Antes de enviar, o sistema confere na Meta se a mensagem ainda é de utilidade; se não for, o teste não sai.</p>
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1"><Label htmlFor="sc-test-phone">Seu WhatsApp (DDD + número)</Label><Input id="sc-test-phone" inputMode="tel" value={testPhone} onChange={(e) => setTestPhone(e.target.value)} /></div>
            <div className="space-y-1">
              <Label>Número do calçado</Label>
              <Select value={testSize} onValueChange={setTestSize}>
                <SelectTrigger className="w-24" aria-label="Número do calçado do teste"><SelectValue /></SelectTrigger>
                <SelectContent>{(testOf?.tamanhos || []).map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>
          <Button onClick={() => void sendTest()} disabled={busy || testPhone.replace(/\D/g, "").length < 10}>{busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Enviar teste</Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
