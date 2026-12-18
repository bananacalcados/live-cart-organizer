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
import { Eye, Loader2, Pencil, Plus, Send, Settings2 } from "lucide-react";
import { toast } from "sonner";
import { jpegCopyOfWebp } from "@/lib/whatsapp/webpToJpeg";
import { SizeOfferPanel } from "@/components/events/SizeOfferPanel";
import {
  RUN_REASON, RUN_STATUS, WEEK_DAYS, offerLinkMessage, offerPhotoCaption, offerPhotosClosing, offerProductUrl, offerVitrineUrl, previewTemplate, buildTestComponents, buildVariablesConfig, choicesFromConfig, missingVariable, templateProblem, templateSlots,
  type VarChoice,
} from "@/lib/marketing/sizeCampaign";

const db = supabase as any;
const brl = (n: number) => Number(n || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const errText = (e: any) => String(e?.message || "Não foi possível salvar.").replace(/^[A-Z_]+:\s*/, "");
const dateTime = (iso: string | null) => iso ? new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
const day = (d: string) => d.split("-").reverse().slice(0, 2).join("/");

interface SizeRow { tamanho: string; clientes: number; produtos: number; pares: number }
interface Run { dia: string; status: string; motivo: string | null; publico: number; controle: number; enviadas: number; aceitaram?: number; fotos?: number; cliques: number; pedidos: number; pagos: number; valor: number }
interface Campaign {
  id: string; nome: string; event_id: string; slug: string | null; tamanhos: string[]; whatsapp_number_id: string; template_name: string; template_language: string;
  template_category: string | null; template_components: any[]; variables_config: Record<string, any>; header_media_url: string | null;
  intervalo_dias: number; hora: number; minuto: number; dias_semana: number[]; max_clientes: number; acumula: "ate_10" | "nao"; controle: boolean;
  ativa: boolean; proxima_execucao: string | null; historico: Run[];
  ao_aceitar?: "link" | "fotos"; fotos_qtd?: number; fotos_repetir_dias?: number;
}
interface Form {
  id: string | null; nome: string; tamanhos: string[]; whatsapp_number_id: string; template_name: string; intervalo_dias: string; horario: string;
  dias_semana: number[]; max_clientes: string; acumula: "ate_10" | "nao"; controle: boolean; header_media_url: string;
  ao_aceitar: "link" | "fotos"; fotos_qtd: string; fotos_repetir_dias: string;
}
const EMPTY: Form = { id: null, nome: "", tamanhos: [], whatsapp_number_id: "", template_name: "", intervalo_dias: "7", horario: "10:00", dias_semana: [1, 2, 3, 4, 5], max_clientes: "200", acumula: "ate_10", controle: false, header_media_url: "", ao_aceitar: "link", fotos_qtd: "6", fotos_repetir_dias: "30" };
// Rascunho pronto da primeira campanha (pedido do Matthews em 17/12): só preenche o formulário; nada é salvo nem enviado sem ele clicar.
const DRAFT_34 = {
  nome: "Ofertas número 34", tamanho: "34", instancia: "Meta Centro", template: "confirma_liv",
  texto: "com o número 34. Separei alguns pares do seu número e posso te mandar as fotos por aqui. Quer ver?",
};

interface PreviewPhoto { product_id: string; produto: string; cor: string | null; tamanho: string | null; preco_cheio: number; preco_oferta: number; desconto_pct: number; imagem: string }
interface Preview { tamanho: string; slug: string; ao_aceitar: string; fotos_qtd: number; produtos_com_foto: number; fotos: PreviewPhoto[]; fotos_sem_copia?: string[] }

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
  const problem = template ? templateProblem(slots) : null;

  const open = (c?: Campaign) => {
    if (!c) { setForm({ ...EMPTY }); setChoices({}); return; }
    setForm({
      id: c.id, nome: c.nome, tamanhos: c.tamanhos, whatsapp_number_id: c.whatsapp_number_id, template_name: c.template_name, intervalo_dias: String(c.intervalo_dias),
      horario: `${String(c.hora).padStart(2, "0")}:${String(c.minuto).padStart(2, "0")}`, dias_semana: c.dias_semana, max_clientes: String(c.max_clientes),
      acumula: c.acumula, controle: c.controle, header_media_url: c.header_media_url || "",
      ao_aceitar: c.ao_aceitar === "fotos" ? "fotos" : "link", fotos_qtd: String(c.fotos_qtd ?? 6), fotos_repetir_dias: String(c.fotos_repetir_dias ?? 30),
    });
    setChoices(choicesFromConfig(templateSlots(c.template_components), c.variables_config, c.slug));
  };
  const openDraft34 = () => {
    const n = numbers.find((x) => (x.label || "").trim().toLowerCase() === DRAFT_34.instancia.toLowerCase());
    setForm({ ...EMPTY, nome: DRAFT_34.nome, tamanhos: [DRAFT_34.tamanho], whatsapp_number_id: n?.id || "", template_name: n ? DRAFT_34.template : "", ao_aceitar: "fotos" });
    setChoices({ body_1: { kind: "nome" }, body_2: { kind: "texto", text: DRAFT_34.texto } });
    if (!n) toast.info("Escolha o WhatsApp oficial e a mensagem aprovada.");
  };
  const set = (patch: Partial<Form>) => setForm((f) => (f ? { ...f, ...patch } : f));
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const save = async () => {
    if (!form) return;
    if (!form.nome.trim()) { toast.error("Dê um nome para a campanha."); return; }
    if (!form.tamanhos.length) { toast.error("Marque pelo menos um número."); return; }
    if (!template) { toast.error("Escolha o WhatsApp e a mensagem aprovada."); return; }
    if (problem) { toast.error(problem); return; }
    const missing = missingVariable(slots, choices);
    if (missing) { toast.error(missing); return; }
    if (slots.headerMedia && !form.header_media_url.trim()) { toast.error("Essa mensagem tem imagem: informe o link da imagem."); return; }
    const fotosQtd = Number(form.fotos_qtd), fotosDias = Number(form.fotos_repetir_dias);
    if (form.ao_aceitar === "fotos" && (!(fotosQtd >= 1 && fotosQtd <= 10) || !(fotosDias >= 1 && fotosDias <= 365))) { toast.error("Fotos: de 1 a 10 por cliente, e de 1 a 365 dias para repetir um produto."); return; }
    const [h, m] = form.horario.split(":").map(Number);
    setBusy(true);
    const { data: saved, error } = await db.rpc("campanha_tamanho_salvar", { p: {
      id: form.id, nome: form.nome.trim(), tamanhos: form.tamanhos, whatsapp_number_id: form.whatsapp_number_id,
      template_name: template.name, template_language: template.language, template_category: template.category || null, template_components: template.components,
      variables_config: buildVariablesConfig(slots, choices), header_media_url: form.header_media_url.trim() || null,
      intervalo_dias: Number(form.intervalo_dias), hora: h, minuto: m || 0, dias_semana: form.dias_semana, max_clientes: Number(form.max_clientes),
      acumula: form.acumula, controle: form.controle,
    } });
    if (error) { setBusy(false); toast.error(errText(error)); return; }
    // A opção "ao aceitar" é gravada à parte e só quando mudou (campanha nova nasce com "link").
    const before = editing ? { m: editing.ao_aceitar || "link", q: editing.fotos_qtd ?? 6, d: editing.fotos_repetir_dias ?? 30 } : { m: "link", q: 6, d: 30 };
    const qtd = form.ao_aceitar === "fotos" ? fotosQtd : before.q, dias = form.ao_aceitar === "fotos" ? fotosDias : before.d;
    if (saved?.id && (before.m !== form.ao_aceitar || before.q !== qtd || before.d !== dias)) {
      const r = await db.rpc("campanha_tamanho_aceite", { p_id: saved.id, p_modo: form.ao_aceitar, p_qtd: qtd, p_dias: dias });
      if (r.error) { setBusy(false); toast.error(`Campanha salva, mas a opção de fotos não: ${errText(r.error)}`); await load(); return; }
    }
    setBusy(false);
    toast.success(form.id ? "Campanha salva." : "Campanha criada. Ela começa desligada.");
    setForm(null);
    await load();
  };

  const switchOn = async (c: Campaign, on: boolean) => {
    if (on && !window.confirm(`Ligar a campanha "${c.nome}"? A partir da próxima foto do dia ela envia sozinha para até ${c.max_clientes} clientes a cada ${c.intervalo_dias} dia(s).`)) return;
    const { error } = await db.rpc("campanha_tamanho_ligar", { p_id: c.id, p_on: on });
    if (error) { toast.error(errText(error)); return; }
    toast.success(on ? "Campanha ligada." : "Campanha desligada. Envio que ainda não saiu foi cancelado.");
    await load();
  };

  const sendTest = async () => {
    if (!testOf || !testOf.slug) return;
    setBusy(true);
    try {
      const { data, error } = await db.rpc("campanha_tamanho_teste", { p_id: testOf.id, p_phone: testPhone, p_size: testSize });
      if (error) throw error;
      const s = templateSlots(testOf.template_components);
      const components = buildTestComponents(s, testOf.variables_config, { firstName: "Teste", slug: testOf.slug, size: testSize, token: String(data.token), headerMediaUrl: testOf.header_media_url });
      const { data: sess } = await supabase.auth.getSession();
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/meta-whatsapp-send-template`, {
        method: "POST",
        headers: { apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${sess.session?.access_token ?? ""}`, "Content-Type": "application/json" },
        body: JSON.stringify({ phone: testPhone.replace(/\D/g, ""), templateName: testOf.template_name, language: testOf.template_language, whatsappNumberId: testOf.whatsapp_number_id, components: components.length ? components : undefined }),
      });
      const j = await res.json();
      if (!j?.success) throw new Error(j?.error || j?.details?.error?.message || "Falha no envio");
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

  const sizeInfo = (t: string) => sizes.find((s) => s.tamanho === t);
  const total = (form?.tamanhos || []).reduce((acc, t) => { const s = sizeInfo(t); return { c: acc.c + (s?.clientes || 0), p: acc.p + (s?.produtos || 0) }; }, { c: 0, p: 0 });

  if (!campaigns) return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>Campanha por tamanho</CardTitle>
            <CardDescription>
              Escolha os números, a mensagem e de quantos em quantos dias enviar. Cada cliente recebe as ofertas do número dela.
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
                  <span className="text-sm text-muted-foreground">Números {c.tamanhos.join(", ")} · a cada {c.intervalo_dias} dia(s) · até {c.max_clientes} clientes por envio · ao aceitar: {c.ao_aceitar === "fotos" ? `${c.fotos_qtd ?? 6} fotos no WhatsApp` : "link da vitrine"}</span>
                </div>
                <p className="text-sm">{c.ativa ? <>Próximo envio: <strong>{dateTime(c.proxima_execucao)}</strong> (se houver ofertas lidas no dia)</> : "Desligada: não envia nada."}</p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={() => open(c)}><Pencil className="mr-1 h-4 w-4" />Editar</Button>
                  <Button size="sm" variant="outline" onClick={() => setProductsOf(c)}><Settings2 className="mr-1 h-4 w-4" />Ajustar produtos</Button>
                  <Button size="sm" variant="outline" onClick={() => void openPreview(c)}><Eye className="mr-1 h-4 w-4" />Ver prévia</Button>
                  <Button size="sm" variant="outline" onClick={() => { setTestOf(c); setTestSize(c.tamanhos[0] || "36"); }}><Send className="mr-1 h-4 w-4" />Enviar teste para mim</Button>
                </div>
                {c.historico.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1 pr-3">Dia</th><th className="pr-3">Situação</th><th className="pr-3">Enviadas</th><th className="pr-3">Aceitaram</th><th className="pr-3">Fotos</th><th className="pr-3">Cliques</th><th className="pr-3">Pedidos</th><th className="pr-3">Pagos</th><th>Valor</th></tr></thead>
                      <tbody>
                        {c.historico.map((h) => (
                          <tr key={h.dia} className="border-t">
                            <td className="py-1 pr-3">{day(h.dia)}</td>
                            <td className="pr-3">{RUN_STATUS[h.status] || h.status}{h.motivo ? ` — ${RUN_REASON[h.motivo] || h.motivo}` : ""}</td>
                            <td className="pr-3">{h.enviadas}{h.publico ? ` de ${h.publico}` : ""}</td>
                            <td className="pr-3">{h.aceitaram ?? 0}</td><td className="pr-3">{h.fotos ?? 0}</td>
                            <td className="pr-3">{h.cliques}</td><td className="pr-3">{h.pedidos}</td><td className="pr-3">{h.pagos}</td><td>{brl(h.valor)}</td>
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

            <section className="space-y-2">
              <h3 className="font-semibold">1. Tamanhos</h3>
              <div className="flex flex-wrap gap-2">
                {sizes.map((s) => {
                  const on = form.tamanhos.includes(s.tamanho);
                  return (
                    <button key={s.tamanho} type="button" aria-pressed={on} onClick={() => set({ tamanhos: toggle(form.tamanhos, s.tamanho).sort() })}
                      className={`min-w-24 rounded-md border-2 px-3 py-2 text-left text-xs transition ${on ? "border-primary bg-primary/10" : "border-border"}`}>
                      <span className="block text-base font-bold">{s.tamanho}</span>
                      <span className="block text-muted-foreground">{s.clientes} clientes</span>
                      <span className="block text-muted-foreground">{s.produtos} produtos · {s.pares} pares</span>
                    </button>
                  );
                })}
              </div>
              <p className="text-sm text-muted-foreground">
                {form.tamanhos.length ? `Selecionado: cerca de ${total.c} clientes e ${total.p} produtos em oferta hoje.` : "Marque um ou vários números."}
                {" "}Número sem produto em oferta no dia não recebe mensagem.
              </p>
            </section>

            <section className="space-y-1">
              <h3 className="font-semibold">2. Produtos</h3>
              <p className="text-sm text-muted-foreground">
                Automático: entram os produtos parados ou em excesso da Loja Pérola que têm foto, lidos toda madrugada.
                {form.id ? " Para esconder ou acrescentar um produto, salve e use “Ajustar produtos” na lista." : " Depois de salvar, o botão “Ajustar produtos” deixa esconder ou acrescentar itens."}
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
                            <SelectItem value="link">Link das ofertas dela</SelectItem>
                            <SelectItem value="texto">Texto fixo</SelectItem>
                          </SelectContent>
                        </Select>
                        {c.kind === "texto" && <Input className="w-64" aria-label={`Texto da variável ${n}`} value={c.text || ""} onChange={(e) => setChoices((p) => ({ ...p, [key]: { kind: "texto", text: e.target.value } }))} />}
                      </div>
                    );
                  })}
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
                  <Select value={form.ao_aceitar} onValueChange={(v) => set({ ao_aceitar: v as Form["ao_aceitar"] })}>
                    <SelectTrigger className="w-64" aria-label="Ao aceitar"><SelectValue /></SelectTrigger>
                    <SelectContent><SelectItem value="link">Enviar o link da vitrine</SelectItem><SelectItem value="fotos">Enviar fotos no WhatsApp</SelectItem></SelectContent>
                  </Select>
                </div>
                {form.ao_aceitar === "fotos" && (
                  <>
                    <div className="space-y-1"><Label htmlFor="sc-fotos">Fotos por cliente (até 10)</Label><Input id="sc-fotos" className="w-32" type="number" min={1} max={10} value={form.fotos_qtd} onChange={(e) => set({ fotos_qtd: e.target.value })} /></div>
                    <div className="space-y-1"><Label htmlFor="sc-fotos-dias">Não repetir o mesmo produto por (dias)</Label><Input id="sc-fotos-dias" className="w-32" type="number" min={1} max={365} value={form.fotos_repetir_dias} onChange={(e) => set({ fotos_repetir_dias: e.target.value })} /></div>
                  </>
                )}
              </div>
              <p className="text-sm text-muted-foreground">
                {form.ao_aceitar === "fotos"
                  ? "Ela recebe uma foto por produto do número dela, com preço de/por e o link para comprar aquele par, e no fim o link para ver todos. Também vale se ela responder escrevendo “sim”, “quero” ou “pode mandar”."
                  : "Ela recebe o link da vitrine já no número dela."}
              </p>
            </section>

            <section className="space-y-3">
              <h3 className="font-semibold">5. Rotina</h3>
              <div className="flex flex-wrap items-end gap-3">
                <div className="space-y-1"><Label htmlFor="sc-int">Repetir a cada (dias)</Label><Input id="sc-int" className="w-28" type="number" min={1} max={90} value={form.intervalo_dias} onChange={(e) => set({ intervalo_dias: e.target.value })} /></div>
                <div className="space-y-1"><Label htmlFor="sc-hora">Horário</Label><Input id="sc-hora" className="w-28" type="time" min="08:00" max="19:59" value={form.horario} onChange={(e) => set({ horario: e.target.value })} /></div>
                <div className="space-y-1"><Label htmlFor="sc-max">Máximo de clientes por envio</Label><Input id="sc-max" className="w-36" type="number" min={1} max={5000} value={form.max_clientes} onChange={(e) => set({ max_clientes: e.target.value })} /></div>
              </div>
              <div className="flex flex-wrap gap-2">
                {WEEK_DAYS.map((d) => {
                  const on = form.dias_semana.includes(d.n);
                  return <button key={d.n} type="button" aria-pressed={on} onClick={() => set({ dias_semana: toggle(form.dias_semana, d.n) })} className={`rounded-md border-2 px-3 py-1 text-sm ${on ? "border-primary bg-primary/10 font-semibold" : "border-border"}`}>{d.label}</button>;
                })}
              </div>
              <p className="text-sm text-muted-foreground">A mesma cliente não recebe de novo antes desse intervalo. Nunca envia durante live nem junto de outro disparo: espera e tenta de novo.</p>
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
            const msg = previewTemplate(previewOf.template_components, previewOf.variables_config, "Maria");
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
                  <h3 className="font-semibold">1. Mensagem que a cliente recebe</h3>
                  <div className="max-w-md space-y-2 rounded-md border bg-muted/40 p-3">
                    {msg.header && <p className="text-sm font-semibold">{msg.header}</p>}
                    <WaText text={msg.body} />
                    {msg.footer && <p className="text-xs text-muted-foreground">{msg.footer}</p>}
                    {msg.buttons.length > 0 && <div className="flex flex-wrap gap-2 border-t pt-2">{msg.buttons.map((b) => <Badge key={b} variant="outline">{b}</Badge>)}</div>}
                  </div>
                  <p className="text-xs text-muted-foreground">“Maria” é só exemplo: cada cliente recebe com o primeiro nome dela.</p>
                </section>
                {!preview ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (
                  <>
                    <section className="space-y-2">
                      <h3 className="font-semibold">2. Depois que ela aceitar {preview.ao_aceitar === "fotos" ? `— ${preview.fotos.length} foto(s) do número ${preview.tamanho}, hoje` : "— link da vitrine"}</h3>
                      {preparing > 0 && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Preparando {preparing} foto(s) gerada(s) por IA para o WhatsApp…</p>}
                      {preparing === 0 && (preview.fotos_sem_copia?.length || 0) > 0 && <p className="text-sm text-destructive">{preview.fotos_sem_copia!.length} foto(s) gerada(s) por IA não puderam ser preparadas; esses produtos ficam de fora. Abra a prévia de novo para tentar outra vez.</p>}
                      {preview.ao_aceitar === "fotos" && preview.fotos.length === 0 && <p className="text-sm text-destructive">Hoje não há produto em oferta com foto que possa ser enviada neste número. Ela receberia só o link.</p>}
                      {preview.ao_aceitar === "fotos" && (
                        <div className="grid gap-3 sm:grid-cols-2">
                          {preview.fotos.map((f) => (
                            <div key={f.product_id} className="space-y-2 rounded-md border bg-muted/40 p-2">
                              <img src={f.imagem} alt={f.produto} loading="lazy" className="aspect-square w-full rounded object-cover" />
                              <WaText text={offerPhotoCaption(f, offerProductUrl(preview.slug, preview.tamanho, f.product_id))} />
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="max-w-md rounded-md border bg-muted/40 p-3">
                        <WaText text={preview.ao_aceitar === "fotos" && preview.fotos.length > 0 ? offerPhotosClosing(preview.tamanho, allUrl)
                          : offerLinkMessage(preview.tamanho, allUrl)} />
                      </div>
                      <p className="text-xs text-muted-foreground">No envio de verdade cada link leva também o código de acompanhamento da cliente, e o preço é conferido de novo na hora de cada foto.</p>
                    </section>
                    <section className="space-y-1">
                      <h3 className="font-semibold">3. Totais de hoje — número {preview.tamanho}</h3>
                      <p className="text-sm">
                        <strong>{info?.clientes ?? 0}</strong> clientes com esse número na ficha (saem até {previewOf.max_clientes} por envio) ·{" "}
                        <strong>{info?.produtos ?? 0}</strong> produtos em oferta ({info?.pares ?? 0} pares) ·{" "}
                        <strong>{preview.produtos_com_foto}</strong> com foto que pode ir pelo WhatsApp.
                      </p>
                    </section>
                  </>
                )}
              </div>
            );
          })()}
        </DialogContent>
      </Dialog>

      <Dialog open={!!testOf} onOpenChange={(o) => !o && setTestOf(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Enviar teste para mim</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">Envia a mensagem só para o telefone abaixo. Não conta como envio para cliente nem entra no resultado.</p>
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
