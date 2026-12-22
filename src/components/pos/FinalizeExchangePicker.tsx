// Fase 4 — Etapa 2: Finalizar Troca/Devolução (wizard)
// list → confer → nfe (reposição) → tracking (WhatsApp) → concluída
import { loadReverseStates, reverseSituation, type ReverseSituation, type ReverseStateRow } from "@/lib/pos/reverseArrival";
import { useState, useEffect, useCallback, useMemo } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Loader2, Search, CheckCircle2, ChevronRight, PackageCheck, AlertTriangle, Undo2,
  FileText, Truck, MessageCircle, ExternalLink,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { ExchangeInProgressCard } from "./ExchangeInProgressCard";
import { finalizeExchange, type ConferItemInput } from "@/lib/pos/finalizeExchange";
import { initialExchangeResolution } from "@/lib/pos/exchangeResolution";
import { loadExchangeNfes } from "@/lib/pos/exchangeNfe";
import { WhatsAppNumberSelector } from "@/components/WhatsAppNumberSelector";
import { useWhatsAppNumberStore } from "@/stores/whatsappNumberStore";
import { posSendText } from "@/lib/pos/posWhatsappSend";
import { recordOutgoingWhatsappMessage } from "@/lib/pos/recordOutgoingWhatsappMessage";
import type { Database } from "@/integrations/supabase/types";
import {
  FINALIZE_PAGE_SIZE, FINALIZE_SEARCH_CAP, buildFinalizeSearchFilters, buildIdsOr, isSearchActive,
} from "@/lib/pos/finalizeExchangeSearch";

type TdEvent = Database["public"]["Tables"]["trocas_devolucoes"]["Row"];
type TdItem = Database["public"]["Tables"]["trocas_devolucoes_itens"]["Row"];
type WizardPhase = "list" | "confer" | "nfe" | "tracking";

const OPEN_STATUSES: Database["public"]["Enums"]["td_status"][] = [
  "iniciada", "aguardando_retorno", "recebido_conferencia", "aguardando_envio",
];

const STORE_NAMES: Record<string, string> = {
  "4ade7b44-5043-4ab1-a124-7a6ab5468e29": "Loja Centro",
  "1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2": "Loja Perola",
  "2bd2c08d-321c-47ee-98a9-e27e936818ab": "Site (Online)",
};

/** Valor pago por unidade do item devolvido (servidor); sem resposta do servidor, o do registro. */
function returnedUnitPaid(item: { id: string; valor_unitario: number | null }, paid: Record<string, number>) {
  const v = paid[item.id];
  return Number.isFinite(v) ? v : Number(item.valor_unitario || 0);
}
function returnedPaidLabel(item: { id: string; valor_unitario: number | null }, paid: Record<string, number>) {
  const full = Number(item.valor_unitario || 0);
  const p = returnedUnitPaid(item, paid);
  return Math.abs(full - p) < 0.01 ? `R$ ${full.toFixed(2)}` : `Pago R$ ${p.toFixed(2)} (cheio R$ ${full.toFixed(2)})`;
}

interface EventRow extends TdEvent {
  customer_name?: string | null;
  order_label?: string | null;
  /** Situação da reversa (só nas que ainda esperam o par), para o aviso da lista. */
  reverse?: ReverseSituation | null;
}

interface ConferRow {
  item: TdItem;
  confirmado: boolean;
  condicao: "vendavel" | "avaria";
  quantidade: number;
}

interface ShippingCustomerForm {
  name: string;
  cpf: string;
  whatsapp: string;
  cep: string;
  address: string;
  number: string;
  complement: string;
  neighborhood: string;
  city: string;
  state: string;
}

const EMPTY_CUSTOMER: ShippingCustomerForm = {
  name: "", cpf: "", whatsapp: "", cep: "", address: "", number: "",
  complement: "", neighborhood: "", city: "", state: "",
};

interface Props {
  open: boolean;
  sellerId?: string;
  sellerName?: string;
  /** Vinda do estorno: restringe à venda e abre direto quando há uma única devolução. */
  initialSaleId?: string;
  onCancel: () => void;
  onDone: () => void;
}

export function FinalizeExchangePicker({ open, sellerId, sellerName, initialSaleId, onCancel, onDone }: Props) {
  const [phase, setPhase] = useState<WizardPhase>("list");
  const [events, setEvents] = useState<EventRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [totalOpen, setTotalOpen] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selected, setSelected] = useState<EventRow | null>(null);
  const [devolvidos, setDevolvidos] = useState<ConferRow[]>([]);
  const [paidUnit, setPaidUnit] = useState<Record<string, number>>({});
  const [reposicoes, setReposicoes] = useState<TdItem[]>([]);
  const [loadingItems, setLoadingItems] = useState(false);
  const [saving, setSaving] = useState(false);
  // Fase 6: resolução da diferença a favor do cliente
  const [resolucao, setResolucao] = useState<"voucher" | "estorno_financeiro">(() => initialExchangeResolution("devolucao"));
  const [estornoForma, setEstornoForma] = useState<"pix" | "cartao" | "dinheiro">("pix");

  // Wizard: NF-e da reposição + rastreio
  const [posSaleId, setPosSaleId] = useState<string | null>(null);
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [shipCustomer, setShipCustomer] = useState<ShippingCustomerForm>(EMPTY_CUSTOMER);
  const [savingCustomer, setSavingCustomer] = useState(false);
  const [nfeDoc, setNfeDoc] = useState<{ id: string; status: string; chave: string | null; danfe_url: string | null; xml_content: string | null; rejection_message: string | null } | null>(null);
  const [emittingNfe, setEmittingNfe] = useState(false);
  const [nfeObs, setNfeObs] = useState<string>("");
  const [trackingCode, setTrackingCode] = useState("");
  const [trackingCarrier, setTrackingCarrier] = useState("");
  const [waNumberId, setWaNumberId] = useState<string | null>(null);
  const [waMessage, setWaMessage] = useState<string>("");
  const [sendingWa, setSendingWa] = useState(false);
  const [autoOpenDone, setAutoOpenDone] = useState(false);
  const { numbers: waNumbers } = useWhatsAppNumberStore();

  useEffect(() => {
    if (open) {
      setPhase("list"); setSearch(""); setDebouncedSearch(""); setSelected(null); setAutoOpenDone(false);
      setDevolvidos([]); setReposicoes([]);
      setResolucao(initialExchangeResolution("devolucao")); setEstornoForma("pix");
      setPosSaleId(null); setCustomerId(null); setShipCustomer(EMPTY_CUSTOMER);
      setNfeDoc(null); setNfeObs(""); setTrackingCode(""); setTrackingCarrier("");
      setWaNumberId(null); setWaMessage("");
    }
  }, [open, initialSaleId]);


  useEffect(() => {
    const id = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(id);
  }, [search]);

  const enrich = useCallback(async (rows: EventRow[]) => {
    // Situação da reversa da página inteira numa leitura só; se falhar, a lista abre sem o aviso.
    const waiting = rows.filter((r) => r.status === "iniciada" || r.status === "aguardando_retorno");
    if (waiting.length) {
      const states: ReverseStateRow[] = await loadReverseStates({ tdIds: waiting.map((r) => r.id) }).catch(() => []);
      const byId = new Map(states.map((st) => [st.td_id, st]));
      for (const r of waiting) { const st = byId.get(r.id); r.reverse = st ? reverseSituation(st) : null; }
    }
    const saleIds = [...new Set(rows.map((r) => r.pedido_original_id).filter(Boolean))] as string[];
    if (saleIds.length === 0) return rows;
    const { data: sales } = await supabase
      .from("pos_sales")
      .select("id, customer_name, external_order_id, notes")
      .in("id", saleIds);
    const map = new Map<string, { name: string | null; label: string | null }>();
    for (const s of sales || []) {
      const m = ((s as any).notes || "").match(/#\s*(\d+)/);
      const label = m ? `#${m[1]}` : (s as any).external_order_id ? `#${(s as any).external_order_id}` : null;
      map.set((s as any).id, { name: (s as any).customer_name || null, label });
    }
    for (const r of rows) {
      const info = r.pedido_original_id ? map.get(r.pedido_original_id) : undefined;
      r.customer_name = info?.name || null;
      r.order_label = info?.label || null;
    }
    return rows;
  }, []);

  const baseQuery = useCallback((count = false) => {
    let q = supabase
      .from("trocas_devolucoes")
      .select("*", count ? { count: "exact" } : undefined)
      .in("status", OPEN_STATUSES);
    if (initialSaleId) q = q.eq("pedido_original_id", initialSaleId);
    return q;
  }, [initialSaleId]);

  const loadEvents = useCallback(async (term = "", offset = 0) => {
    const filters = buildFinalizeSearchFilters(term);
    if (offset === 0) setLoading(true); else setLoadingMore(true);
    try {
      if (filters) {
        // Busca no servidor entre todas as abertas
        const [salesRes, custRes] = await Promise.all([
          supabase.from("pos_sales").select("id").or(filters.saleOr).limit(FINALIZE_SEARCH_CAP),
          supabase.from("pos_customers").select("id").ilike("name", filters.customerNamePattern).limit(FINALIZE_SEARCH_CAP),
        ]);
        const idsOr = buildIdsOr(
          (salesRes.data || []).map((r: any) => r.id),
          (custRes.data || []).map((r: any) => r.id),
        );
        const orFilter = idsOr ? `${filters.codeOr},${idsOr}` : filters.codeOr;
        const { data, error } = await baseQuery()
          .or(orFilter)
          .order("created_at", { ascending: false })
          .limit(FINALIZE_SEARCH_CAP);
        if (error) throw error;
        setEvents(await enrich((data || []) as EventRow[]));
        setHasMore(false);
      } else {
        const { data, error, count } = await baseQuery(offset === 0)
          .order("created_at", { ascending: false })
          .range(offset, offset + FINALIZE_PAGE_SIZE - 1);
        if (error) throw error;
        const rows = await enrich((data || []) as EventRow[]);
        if (offset === 0) {
          setEvents(rows);
          setTotalOpen(count ?? null);
          setHasMore((count ?? 0) > rows.length);
        } else {
          setEvents((prev) => {
            const seen = new Set(prev.map((r) => r.id));
            const next = [...prev, ...rows.filter((r) => !seen.has(r.id))];
            setHasMore((totalOpen ?? 0) > next.length && rows.length === FINALIZE_PAGE_SIZE);
            return next;
          });
        }
      }
    } catch (e) {
      console.error("[FinalizeExchangePicker] loadEvents", e);
      toast.error("Erro ao carregar trocas/devoluções");
    } finally {
      setLoading(false); setLoadingMore(false);
    }
  }, [baseQuery, enrich, totalOpen]);

  const searching = isSearchActive(debouncedSearch);
  const effectiveTerm = searching ? debouncedSearch : "";

  useEffect(() => {
    if (open && phase === "list") loadEvents(effectiveTerm, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, phase, initialSaleId, effectiveTerm]);

  const filtered = events;

  const buildDefaultWaMessage = (ev: EventRow, code: string, carrier: string, name?: string | null) => {
    const cliente = (name || ev.customer_name || "").split(" ")[0] || "";
    const cc = carrier || "Correios";
    return `Oi${cliente ? " " + cliente : ""}! 💛\n\nSua troca já foi despachada!\n📦 Transportadora: ${cc}\n🔎 Código de rastreio: ${code}\n\nQualquer dúvida é só chamar.\nBanana Calçados 🍌`;
  };

  const loadCustomerIntoForm = useCallback(async (custId: string) => {
    const { data: c } = await supabase
      .from("pos_customers")
      .select("id, name, cpf, whatsapp, cep, address, address_number, complement, neighborhood, city, state")
      .eq("id", custId).maybeSingle();
    if (c) {
      setShipCustomer({
        name: (c as any).name || "",
        cpf: (c as any).cpf || "",
        whatsapp: (c as any).whatsapp || "",
        cep: (c as any).cep || "",
        address: (c as any).address || "",
        number: (c as any).address_number || "",
        complement: (c as any).complement || "",
        neighborhood: (c as any).neighborhood || "",
        city: (c as any).city || "",
        state: (c as any).state || "",
      });
    }
  }, []);

  const loadShippingState = useCallback(async (ev: EventRow) => {
    // Localiza a venda-espelho da reposição (external_source='troca')
    const { data: sale } = await supabase
      .from("pos_sales")
      .select("id, customer_id, customer_name, customer_phone, tracking_code, tracking_carrier")
      .eq("external_source", "troca")
      .eq("external_order_id", ev.id)
      .maybeSingle();
    const psid = (sale as any)?.id || null;
    setPosSaleId(psid);
    setTrackingCode((sale as any)?.tracking_code || "");
    setTrackingCarrier((sale as any)?.tracking_carrier || "");
    const custId = (sale as any)?.customer_id || ev.cliente_id || null;
    setCustomerId(custId);
    if (custId) await loadCustomerIntoForm(custId);
    // NF-e da reposição, se já existir (id gravado, venda-espelho ou vínculo pela troca)
    const { envio } = await loadExchangeNfes(ev as any);
    if (envio) setNfeDoc(envio);
    return { psid, nfeAuthorized: !!envio };
  }, [loadCustomerIntoForm]);

  const selectEvent = useCallback(async (ev: EventRow) => {
    setLoadingItems(true);
    setSelected(ev);
    setResolucao(initialExchangeResolution(ev.tipo, ev.resolucao_diferenca));
    try {
      const { data, error } = await supabase
        .from("trocas_devolucoes_itens")
        .select("*")
        .eq("troca_devolucao_id", ev.id);
      if (error) throw error;
      const items = (data || []) as TdItem[];
      // Crédito = valor realmente pago pelo produto (promoção/desconto da venda abatido), conferido no servidor.
      // Sem essa resposta a tela não abre: nunca cair no preço cheio.
      const { data: paidRows, error: paidErr } = await (supabase as any).rpc("exchange_returned_paid_items", { p_troca_ids: [ev.id] });
      if (paidErr) throw paidErr;
      const paid: Record<string, number> = {};
      for (const r of (paidRows || []) as any[]) paid[r.item_id] = Number(r.valor_pago);
      setPaidUnit(paid);
      setDevolvidos(
        items.filter((i) => i.direcao === "devolvido").map((i) => ({
          item: i,
          confirmado: true,
          condicao: i.repoe_estoque ? "vendavel" : (ev.motivo === "defeito_avaria" ? "avaria" : "vendavel"),
          quantidade: Number(i.quantidade || 1),
        })),
      );
      setReposicoes(items.filter((i) => i.direcao === "reposicao"));

      // Novo envio (Fase 4): o envio segue pela Expedição, não pelo assistente de NF/rastreio.
      if (ev.status === "aguardando_envio" && ev.pedido_novo_id) {
        toast.info(`${ev.codigo_devolucao}: novo envio já liberado. Conclua o envio pela Expedição.`);
        setSelected(null); setPhase("list");
        return;
      }
      // Reabrir aguardando_envio: pula direto pra NF-e ou pra rastreio.
      if (ev.status === "aguardando_envio") {
        await loadShippingState(ev);
        const nfeStatus = (ev as any).nfe_reposicao_id ? "linked" : "missing";
        // se já há doc autorizada carregada, pula pra tracking
        setPhase(nfeStatus === "linked" ? "tracking" : "nfe");
      } else {
        setPhase("confer");
      }
    } catch (e) {
      console.error("[FinalizeExchangePicker] selectEvent", e);
      toast.error("Erro ao carregar itens do evento");
    } finally {
      setLoadingItems(false);
    }
  }, [loadShippingState]);

  useEffect(() => {
    if (!open || !initialSaleId || autoOpenDone || phase !== "list" || loading || loadingItems || selected || events.length !== 1) return;
    setAutoOpenDone(true);
    void selectEvent(events[0]);
  }, [open, initialSaleId, autoOpenDone, phase, loading, loadingItems, selected, events, selectEvent]);


  // Fase 6 — duas camadas de valor
  const valorDevolvido = devolvidos
    .filter((d) => d.confirmado)
    .reduce((s, d) => s + returnedUnitPaid(d.item, paidUnit) * d.quantidade, 0);
  const valorReposicao = reposicoes
    .reduce((s, r) => s + Number(r.valor_unitario || 0) * Number(r.quantidade || 1), 0);
  const diferenca = Number((valorReposicao - valorDevolvido).toFixed(2));
  const isSite = selected?.origem_canal === "site";
  const faturamentoVendedoraTroca = !isSite && diferenca > 0 ? diferenca : 0;



  const finalize = async () => {
    if (!selected) return;
    const confirmados = devolvidos.filter((d) => d.confirmado);
    if (confirmados.length === 0) {
      toast.error("Confirme ao menos 1 item retornado");
      return;
    }
    setSaving(true);
    try {
      const conferidos: ConferItemInput[] = devolvidos.map((d) => ({
        itemId: d.item.id,
        produto_id: d.item.produto_id,
        sku: d.item.sku,
        barcode: d.item.barcode,
        produto_nome: d.item.produto_nome,
        quantidade: d.quantidade,
        confirmado: d.confirmado,
        condicao: d.condicao,
      }));

      const result = await finalizeExchange({
        eventId: selected.id,
        tipo: selected.tipo,
        loja_origem_id: selected.loja_origem_id || "",
        pedido_original_id: selected.pedido_original_id || "",
        modo_expedicao: selected.modo_expedicao,
        motivo_cancelamento: selected.tipo === "troca" ? "troca" : "devolucao",
        sellerName: sellerName || null,
        sellerId: sellerId || null,
        conferidos,
        reposicaoItemIds: reposicoes.map((r) => r.id),
        origem_canal: selected.origem_canal,
        cliente_id: selected.cliente_id,
        valor_devolvido: valorDevolvido,
        valor_reposicao: valorReposicao,
        resolucao_diferenca: diferenca < -0.009 ? resolucao : undefined,
        estorno_forma: diferenca < -0.009 && resolucao === "estorno_financeiro" ? estornoForma : null,
        codigo_devolucao: selected.codigo_devolucao,
        novoEnvioSaleId: selected.tipo === "troca" ? selected.pedido_novo_id : null,
      });

      const dev = result.devolucao;

      // Rejeição/erro fiscal → NÃO concluiu. Pedido original preservado. Reprocessável.
      if (!result.concluded && dev.status !== "pending_sefaz") {
        toast.error(
          `NF-e de devolução ${dev.status === "rejected" ? "rejeitada" : "falhou"}: ${dev.error || "erro desconhecido"}. ` +
          "O pedido original NÃO foi cancelado. Corrija e clique em Finalizar novamente para reemitir.",
          { duration: 9000 },
        );
        loadEvents(); // reflete o estado intermediário (fase2_erro)
        return; // mantém o diálogo aberto para reprocessar
      }

      // Contingência: estoque movimentado, mas devolução ainda em fila (SEFAZ offline).
      if (dev.status === "pending_sefaz") {
        toast.warning(
          `${selected.codigo_devolucao}: SEFAZ indisponível — devolução em fila de contingência. ` +
          "O pedido original só será cancelado quando a nota for autorizada. Reprocesse depois em Finalizar.",
          { duration: 9000 },
        );
        onDone();
        return;
      }

      // Sucesso (autorizada ou venda sem nota original).
      const fiscalMsg =
        dev.status === "authorized"
          ? " · NF-e de devolução autorizada"
          : dev.status === "skipped"
            ? " · sem estorno fiscal (venda sem nota)"
            : "";
      toast.success(
        `${selected.codigo_devolucao} concluída. ${result.restocked} item(ns) ao estoque` +
        `${result.totalReturn ? " · pedido original cancelado" : ""}${fiscalMsg}.`,
        { duration: 7000 },
      );

      // Fase 6: feedback da atribuição de faturamento / crédito ao cliente.
      const attr = result.atribuicao;
      if (attr) {
        if (attr.resolucao === "cliente_paga") {
          toast.info(
            `Cliente paga a diferença de R$ ${attr.diferenca.toFixed(2)}.` +
            (attr.faturamento_vendedora_troca > 0
              ? ` Faturamento da troca (R$ ${attr.faturamento_vendedora_troca.toFixed(2)}) creditado à vendedora.`
              : isSite ? " Canal site: sem vendedora." : ""),
            { duration: 8000 },
          );
        } else if (attr.resolucao === "voucher") {
          toast.success(
            `Voucher ${attr.voucher_codigo || ""} de R$ ${Math.abs(attr.diferenca).toFixed(2)} gerado para o cliente.`,
            { duration: 8000 },
          );
        } else if (attr.resolucao === "estorno_financeiro") {
          toast.success(
            `Estorno financeiro de R$ ${(attr.estorno_valor || 0).toFixed(2)} registrado (${estornoForma}).`,
            { duration: 8000 },
          );
        }
      }


      if (result.novoEnvio) {
        toast.success(`Novo envio liberado: o produto da troca ${selected.codigo_devolucao} já pode ter a Expedição concluída.`, { duration: 8000 });
        onDone();
        return;
      }

      // Se ficou aguardando envio (troca com reposição), abre Step 2 (NF-e).
      if (result.awaitingShipping && result.posSaleId) {
        setPosSaleId(result.posSaleId);
        // Recarrega o evento (agora com status aguardando_envio) e move pro wizard
        const { data: refreshed } = await supabase
          .from("trocas_devolucoes").select("*").eq("id", selected.id).maybeSingle();
        if (refreshed) {
          const evRow = { ...selected, ...(refreshed as any) } as EventRow;
          setSelected(evRow);
          await loadShippingState(evRow);
        }
        setPhase("nfe");
        return;
      }

      onDone();

    } catch (e: any) {
      console.error("[FinalizeExchangePicker] finalize", e);
      toast.error(e?.message || "Erro ao finalizar");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onCancel(); }}>
      <DialogContent className="bg-pos-black border-emerald-500/40 max-w-2xl">
        <DialogHeader>
          <DialogTitle className="text-pos-white text-xl flex items-center gap-2">
            <PackageCheck className="h-5 w-5 text-emerald-400" /> Finalizar Troca / Devolução
          </DialogTitle>
        </DialogHeader>

        {phase === "list" && (
          <div className="space-y-3 pt-1">
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-pos-white/40" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Código de devolução, cliente, pedido ou postagem reversa"
                className="pl-8 bg-pos-white/5 border-emerald-400/30 text-pos-white"
              />
            </div>

            <ScrollArea className="h-[52vh] pr-2">
              {loading ? (
                <div className="flex items-center justify-center py-10 text-pos-white/50">
                  <Loader2 className="h-5 w-5 animate-spin mr-2" /> Carregando...
                </div>
              ) : filtered.length === 0 ? (
                <p className="text-center text-pos-white/40 py-10 text-sm">
                  {searching ? "Nenhuma troca/devolução em aberto com esse termo" : "Nenhuma troca/devolução em aberto"}
                </p>
              ) : (
                <div className="space-y-2">
                  {filtered.map((ev) => (
                    <button
                      key={ev.id}
                      onClick={() => selectEvent(ev)}
                      disabled={loadingItems}
                      className="w-full text-left rounded-xl border border-emerald-400/20 bg-pos-white/5 hover:border-emerald-400/60 p-3 transition-all disabled:opacity-50"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-pos-white truncate flex items-center gap-2">
                            {ev.codigo_devolucao || "—"}
                            <Badge className={cn("border text-[10px]", ev.tipo === "troca" ? "bg-purple-500/15 text-purple-300 border-purple-400/40" : "bg-blue-500/15 text-blue-300 border-blue-400/40")}>
                              {ev.tipo === "troca" ? "Troca" : "Devolução"}
                            </Badge>
                          </p>
                          <p className="text-[11px] text-pos-white/40 truncate">
                            {ev.customer_name || "Cliente"} {ev.order_label || ""} · {STORE_NAMES[ev.loja_origem_id || ""] || "—"}
                          </p>
                          <p className="text-[10px] text-pos-white/30">
                            {ev.status} · {new Date(ev.created_at).toLocaleDateString("pt-BR")}
                            {ev.codigo_postagem_reversa && ` · ${ev.codigo_postagem_reversa}`}
                          </p>
                          {ev.reverse && (
                            <p className={cn("mt-1 inline-block rounded px-2 py-0.5 text-[11px] font-bold", ev.reverse.tone === "action" ? "bg-emerald-400 text-black" : "bg-pos-white/10 text-pos-white/70")}>
                              {ev.reverse.tone === "action" ? `📦 ${ev.reverse.short} — conferir o par e finalizar` : ev.reverse.short}
                            </p>
                          )}
                        </div>
                        <ChevronRight className="h-4 w-4 text-pos-white/30 shrink-0" />
                      </div>
                    </button>
                  ))}
                  {!searching && hasMore && (
                    <Button
                      variant="ghost"
                      className="w-full text-emerald-300"
                      disabled={loadingMore}
                      onClick={() => loadEvents("", events.length)}
                    >
                      {loadingMore ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : null}
                      Carregar mais
                    </Button>
                  )}
                </div>
              )}
            </ScrollArea>
            {!loading && (
              <p className="text-[11px] text-pos-white/40">
                {searching
                  ? `${events.length} resultado(s)${events.length >= FINALIZE_SEARCH_CAP ? " (refine a busca)" : ""}`
                  : `Mostrando ${events.length} de ${totalOpen ?? events.length} em aberto`}
              </p>
            )}

            <div className="flex justify-end">
              <Button variant="ghost" className="text-pos-white/70" onClick={onCancel}>Fechar</Button>
            </div>
          </div>
        )}

        {phase === "confer" && selected && (
          <ScrollArea className="max-h-[72vh] pr-2">
            <div className="space-y-4 pt-1">
              <div className="rounded-xl border border-emerald-400/20 bg-pos-white/5 p-3">
                <p className="text-sm font-bold text-pos-white">{selected.codigo_devolucao}</p>
                <p className="text-[11px] text-pos-white/40">
                  {selected.customer_name || "Cliente"} {selected.order_label || ""} · {STORE_NAMES[selected.loja_origem_id || ""] || "—"}
                </p>
              </div>

              <div>
                <p className="text-xs font-semibold text-pos-white/70 mb-2">Conferência do retorno</p>
                <div className="space-y-2">
                  {devolvidos.map((d, idx) => (
                    <div
                      key={d.item.id}
                      className={cn(
                        "rounded-lg border p-2.5 space-y-2 transition-colors",
                        d.confirmado ? "border-emerald-400/40 bg-emerald-500/5" : "border-pos-white/10 bg-pos-white/5 opacity-60",
                      )}
                    >
                      <div className="flex items-center gap-3">
                        <Checkbox
                          checked={d.confirmado}
                          onCheckedChange={(c) =>
                            setDevolvidos((arr) => arr.map((x, i) => i === idx ? { ...x, confirmado: !!c } : x))
                          }
                        />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm text-pos-white truncate">{d.item.produto_nome || d.item.sku || "Produto"}</p>
                          <p className="text-[10px] text-pos-white/40">
                            {d.item.sku && `SKU ${d.item.sku} · `}{d.item.tamanho && `Tam ${d.item.tamanho} · `}{returnedPaidLabel(d.item, paidUnit)}
                          </p>
                        </div>
                        <Input
                          type="number" min={1}
                          value={d.quantidade}
                          onChange={(e) =>
                            setDevolvidos((arr) => arr.map((x, i) => i === idx ? { ...x, quantidade: Math.max(1, Number(e.target.value) || 1) } : x))
                          }
                          className="h-8 w-14 text-xs bg-pos-white/5 border-emerald-400/30 text-pos-white"
                        />
                      </div>
                      {d.confirmado && (
                        <div className="grid grid-cols-2 gap-2 pl-7">
                          <button
                            onClick={() => setDevolvidos((arr) => arr.map((x, i) => i === idx ? { ...x, condicao: "vendavel" } : x))}
                            className={cn("rounded-lg border-2 p-1.5 text-[11px] font-medium flex items-center justify-center gap-1 transition-all",
                              d.condicao === "vendavel" ? "border-emerald-400 bg-emerald-500/15 text-pos-white" : "border-pos-white/10 bg-pos-white/5 text-pos-white/60")}
                          >
                            <CheckCircle2 className="h-3 w-3" /> Vendável (volta ao estoque)
                          </button>
                          <button
                            onClick={() => setDevolvidos((arr) => arr.map((x, i) => i === idx ? { ...x, condicao: "avaria" } : x))}
                            className={cn("rounded-lg border-2 p-1.5 text-[11px] font-medium flex items-center justify-center gap-1 transition-all",
                              d.condicao === "avaria" ? "border-amber-400 bg-amber-500/15 text-pos-white" : "border-pos-white/10 bg-pos-white/5 text-pos-white/60")}
                          >
                            <AlertTriangle className="h-3 w-3" /> Avaria (não volta)
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {reposicoes.length > 0 && (
                <div>
                  <p className="text-xs font-semibold text-pos-white/70 mb-2">
                    Reposição (troca) · {selected.modo_expedicao === "despacho_antecipado" ? "já despachada" : "despacha ao concluir"}
                  </p>
                  <div className="space-y-1">
                    {reposicoes.map((r) => (
                      <div key={r.id} className="rounded-lg border border-purple-400/20 bg-purple-500/5 p-2 flex items-center gap-2">
                        <Undo2 className="h-3.5 w-3.5 text-purple-400" />
                        <div className="min-w-0 flex-1">
                          <p className="text-sm text-pos-white truncate">{r.produto_nome || r.sku}</p>
                          <p className="text-[10px] text-pos-white/40">
                            {r.sku && `SKU ${r.sku} · `}{r.tamanho && `Tam ${r.tamanho} · `}Qtd {r.quantidade}
                          </p>
                        </div>
                        <Badge className="bg-purple-500/15 text-purple-300 border-purple-400/40 text-[10px] border">{r.estado_estoque}</Badge>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Fase 6 — Atribuição de faturamento (duas camadas) */}
              <div className="rounded-xl border border-emerald-400/20 bg-pos-white/5 p-3 space-y-2">
                <p className="text-xs font-semibold text-pos-white/70">Faturamento / crédito</p>
                <div className="flex items-center justify-between text-[12px] text-pos-white/70">
                  <span>Valor devolvido (o que a cliente pagou pelo produto)</span>
                  <span className="font-mono">R$ {valorDevolvido.toFixed(2)}</span>
                </div>
                <div className="flex items-center justify-between text-[12px] text-pos-white/70">
                  <span>Valor da reposição (cheio)</span>
                  <span className="font-mono">R$ {valorReposicao.toFixed(2)}</span>
                </div>
                <div className="h-px bg-pos-white/10" />

                {Math.abs(diferenca) < 0.01 ? (
                  <p className="text-[12px] text-pos-white/60">Sem diferença de valor.</p>
                ) : diferenca > 0 ? (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-[13px]">
                      <span className="text-pos-white">Cliente paga a diferença</span>
                      <span className="font-mono font-bold text-emerald-300">R$ {diferenca.toFixed(2)}</span>
                    </div>
                    <p className="text-[11px] text-pos-white/50">
                      {isSite
                        ? "Canal site: sem vendedora (equipe de expedição)."
                        : `Faturamento da troca (R$ ${faturamentoVendedoraTroca.toFixed(2)}) vai para ${sellerName || "a vendedora da troca"}. A venda original permanece com a vendedora original.`}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-[13px]">
                      <span className="text-pos-white">Diferença a favor do cliente</span>
                      <span className="font-mono font-bold text-amber-300">R$ {Math.abs(diferenca).toFixed(2)}</span>
                    </div>
                    <p className="rounded-md bg-amber-500/20 px-2 py-1.5 text-[13px] font-bold text-amber-200">
                      ⚠️ Escolha com atenção: se a cliente vai receber o dinheiro de volta, é ESTORNO FINANCEIRO.
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        onClick={() => setResolucao("estorno_financeiro")}
                        className={cn("rounded-lg border-4 p-3 text-[15px] font-extrabold uppercase transition-all",
                          resolucao === "estorno_financeiro" ? "border-amber-400 bg-amber-500 text-black shadow-lg" : "border-amber-400/50 bg-pos-white/5 text-pos-white/80")}
                      >
                        {resolucao === "estorno_financeiro" ? "✓ " : ""}Estorno financeiro
                        <span className="block text-[11px] font-semibold normal-case">Dinheiro de volta</span>
                      </button>
                      <button
                        onClick={() => setResolucao("voucher")}
                        className={cn("rounded-lg border-4 p-3 text-[15px] font-extrabold uppercase transition-all",
                          resolucao === "voucher" ? "border-emerald-400 bg-emerald-500 text-black shadow-lg" : "border-emerald-400/50 bg-pos-white/5 text-pos-white/80")}
                      >
                        {resolucao === "voucher" ? "✓ " : ""}Gerar voucher
                        <span className="block text-[11px] font-semibold normal-case">Crédito p/ nova compra</span>
                      </button>
                    </div>
                    {resolucao === "estorno_financeiro" && (
                      <div className="grid grid-cols-3 gap-2">
                        {(["pix", "cartao", "dinheiro"] as const).map((f) => (
                          <button
                            key={f}
                            onClick={() => setEstornoForma(f)}
                            className={cn("rounded-lg border p-1.5 text-[11px] capitalize transition-all",
                              estornoForma === f ? "border-amber-400 bg-amber-500/15 text-pos-white" : "border-pos-white/10 bg-pos-white/5 text-pos-white/60")}
                          >
                            {f === "cartao" ? "Cartão" : f}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>



              {selected.tipo === "troca" && (
                <div className={cn("rounded-lg border-2 p-3 space-y-1",
                  selected.pedido_novo_id ? "border-sky-400 bg-sky-500/15" : "border-pos-white/10 bg-pos-white/5")}>
                  <p className="text-[13px] font-bold text-pos-white">Novo envio</p>
                  <p className="text-[11px] text-pos-white/70">
                    {selected.pedido_novo_id
                      ? "O produto da troca que está na Expedição (tag TROCA) será liberado para concluir o envio ao concluir aqui."
                      : "Sem produto de troca na Expedição. Adicione abaixo o produto que a cliente vai ficar para usar o novo envio."}
                  </p>
                  {!selected.pedido_novo_id && selected.pedido_original_id && (
                    <div className="rounded-md bg-background text-foreground p-1">
                      <ExchangeInProgressCard
                        saleId={selected.pedido_original_id}
                        onChanged={async () => {
                          const { data: refreshed } = await supabase
                            .from("trocas_devolucoes").select("*").eq("id", selected.id).maybeSingle();
                          if (refreshed) await selectEvent({ ...selected, ...(refreshed as any) } as EventRow);
                        }}
                      />
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between pt-2">
                <Button variant="ghost" className="text-pos-white/70" onClick={() => setPhase("list")}>Voltar</Button>
                <Button
                  className="bg-emerald-500 text-pos-black hover:bg-emerald-600 font-bold"
                  disabled={saving}
                  onClick={finalize}
                >
                  {saving ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <PackageCheck className="h-4 w-4 mr-1" />}
                  {selected.tipo === "troca" && selected.pedido_novo_id ? "Concluir e liberar novo envio" : "Concluir troca/devolução"}
                </Button>
              </div>
            </div>
          </ScrollArea>
        )}

        {phase === "nfe" && selected && (
          <ScrollArea className="max-h-[72vh] pr-2">
            <div className="space-y-3 pt-1">
              <div className="rounded-xl border border-emerald-400/20 bg-pos-white/5 p-3">
                <p className="text-sm font-bold text-pos-white flex items-center gap-2">
                  <FileText className="h-4 w-4 text-emerald-400" /> NF-e da Reposição
                </p>
                <p className="text-[11px] text-pos-white/40">
                  {selected.codigo_devolucao} · {selected.customer_name || "Cliente"} · {STORE_NAMES[selected.loja_origem_id || ""] || "—"}
                </p>
              </div>

              <div>
                <p className="text-xs font-semibold text-pos-white/70 mb-2">Itens que serão enviados</p>
                <div className="space-y-1">
                  {reposicoes.map((r) => (
                    <div key={r.id} className="rounded-lg border border-purple-400/20 bg-purple-500/5 p-2 flex items-center gap-2">
                      <Undo2 className="h-3.5 w-3.5 text-purple-400" />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-pos-white truncate">{r.produto_nome || r.sku}</p>
                        <p className="text-[10px] text-pos-white/40">
                          {r.sku && `SKU ${r.sku} · `}{r.tamanho && `Tam ${r.tamanho} · `}Qtd {r.quantidade} · R$ {Number(r.valor_unitario).toFixed(2)}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-xl border border-emerald-400/20 bg-pos-white/5 p-3 space-y-2">
                <p className="text-xs font-semibold text-pos-white/70">Destinatário</p>
                <div className="grid grid-cols-2 gap-2">
                  <Input placeholder="Nome" value={shipCustomer.name} onChange={(e) => setShipCustomer((s) => ({ ...s, name: e.target.value }))} className="h-8 text-xs bg-pos-white/5 border-emerald-400/30 text-pos-white" />
                  <Input placeholder="CPF" value={shipCustomer.cpf} onChange={(e) => setShipCustomer((s) => ({ ...s, cpf: e.target.value }))} className="h-8 text-xs bg-pos-white/5 border-emerald-400/30 text-pos-white" />
                  <Input placeholder="WhatsApp" value={shipCustomer.whatsapp} onChange={(e) => setShipCustomer((s) => ({ ...s, whatsapp: e.target.value }))} className="h-8 text-xs bg-pos-white/5 border-emerald-400/30 text-pos-white" />
                  <Input placeholder="CEP" value={shipCustomer.cep} onChange={(e) => setShipCustomer((s) => ({ ...s, cep: e.target.value }))} className="h-8 text-xs bg-pos-white/5 border-emerald-400/30 text-pos-white" />
                  <Input placeholder="Endereço" value={shipCustomer.address} onChange={(e) => setShipCustomer((s) => ({ ...s, address: e.target.value }))} className="h-8 text-xs bg-pos-white/5 border-emerald-400/30 text-pos-white col-span-2" />
                  <Input placeholder="Número" value={shipCustomer.number} onChange={(e) => setShipCustomer((s) => ({ ...s, number: e.target.value }))} className="h-8 text-xs bg-pos-white/5 border-emerald-400/30 text-pos-white" />
                  <Input placeholder="Complemento" value={shipCustomer.complement} onChange={(e) => setShipCustomer((s) => ({ ...s, complement: e.target.value }))} className="h-8 text-xs bg-pos-white/5 border-emerald-400/30 text-pos-white" />
                  <Input placeholder="Bairro" value={shipCustomer.neighborhood} onChange={(e) => setShipCustomer((s) => ({ ...s, neighborhood: e.target.value }))} className="h-8 text-xs bg-pos-white/5 border-emerald-400/30 text-pos-white" />
                  <Input placeholder="Cidade" value={shipCustomer.city} onChange={(e) => setShipCustomer((s) => ({ ...s, city: e.target.value }))} className="h-8 text-xs bg-pos-white/5 border-emerald-400/30 text-pos-white" />
                  <Input placeholder="UF" maxLength={2} value={shipCustomer.state} onChange={(e) => setShipCustomer((s) => ({ ...s, state: e.target.value.toUpperCase() }))} className="h-8 text-xs bg-pos-white/5 border-emerald-400/30 text-pos-white" />
                </div>
                <p className="text-[10px] text-pos-white/40">Edite se necessário — as alterações são salvas no cadastro do cliente antes da emissão.</p>
              </div>

              <div>
                <Label className="text-xs text-pos-white/70">Informações complementares (opcional)</Label>
                <Textarea value={nfeObs} onChange={(e) => setNfeObs(e.target.value)} placeholder="Ex.: NF-e referente à troca do pedido #123" className="mt-1 min-h-[60px] text-xs bg-pos-white/5 border-emerald-400/30 text-pos-white" />
              </div>

              {nfeDoc && (
                <div className={cn("rounded-lg border p-2.5 text-[12px]",
                  nfeDoc.status === "authorized" || nfeDoc.status === "autorizada"
                    ? "border-emerald-400/40 bg-emerald-500/5 text-emerald-200"
                    : nfeDoc.status === "rejected" || nfeDoc.status === "rejeitada"
                    ? "border-red-400/40 bg-red-500/5 text-red-200"
                    : "border-amber-400/40 bg-amber-500/5 text-amber-200")}>
                  <p className="font-semibold">NF-e status: {nfeDoc.status}</p>
                  {nfeDoc.chave && <p className="text-[11px] opacity-80">Chave: {nfeDoc.chave}</p>}
                  {nfeDoc.rejection_message && <p className="text-[11px] mt-1">{nfeDoc.rejection_message}</p>}
                  {nfeDoc.danfe_url && (
                    <a href={nfeDoc.danfe_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11px] underline mt-1">
                      <ExternalLink className="h-3 w-3" /> Abrir DANFE
                    </a>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between pt-2 gap-2">
                <Button variant="ghost" className="text-pos-white/70" onClick={() => setPhase("list")}>Fechar</Button>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    disabled={emittingNfe || !posSaleId}
                    onClick={async () => {
                      if (!posSaleId || !selected) return;
                      setEmittingNfe(true);
                      try {
                        // Persiste cadastro do cliente antes de emitir (endereço vivo é a fonte para a NF-e).
                        if (customerId) {
                          setSavingCustomer(true);
                          await supabase.from("pos_customers").update({
                            name: shipCustomer.name || null,
                            cpf: shipCustomer.cpf || null,
                            whatsapp: shipCustomer.whatsapp || null,
                            cep: shipCustomer.cep || null,
                            address: shipCustomer.address || null,
                            address_number: shipCustomer.number || null,
                            complement: shipCustomer.complement || null,
                            neighborhood: shipCustomer.neighborhood || null,
                            city: shipCustomer.city || null,
                            state: shipCustomer.state || null,
                          } as any).eq("id", customerId);
                          setSavingCustomer(false);
                        }
                        const { data, error } = await supabase.functions.invoke("nfe-emitir", {
                          body: { sale_id: posSaleId, informacoes_complementares: nfeObs || undefined },
                        });
                        if (error) throw new Error(error.message);
                        const docId = (data as any)?.document_id || (data as any)?.documentId;
                        if (docId) {
                          const { data: doc, error: docErr } = await supabase
                            .from("fiscal_documents")
                            .select("id, status, chave_acesso, danfe_url, xml_content, rejection_message")
                            .eq("id", docId).maybeSingle();
                          if (docErr) throw new Error(`NF-e emitida, mas falhou ao ler o documento: ${docErr.message}`);
                          if (doc) {
                            setNfeDoc({
                              id: (doc as any).id, status: (doc as any).status,
                              chave: (doc as any).chave_acesso, danfe_url: (doc as any).danfe_url,
                              xml_content: (doc as any).xml_content, rejection_message: (doc as any).rejection_message,
                            });
                            await supabase.from("trocas_devolucoes").update({ nfe_reposicao_id: docId } as any).eq("id", selected.id);
                            const ok = ((doc as any).status || "").toLowerCase().startsWith("autor");
                            if (ok) toast.success((data as any)?.reused ? "NF-e da reposição já estava autorizada." : "NF-e da reposição autorizada.");
                            else if ((doc as any).status === "pending_sefaz") toast.warning("SEFAZ indisponível — NF-e em fila de contingência.");
                            else toast.error(`NF-e ${(doc as any).status}: ${(doc as any).rejection_message || (data as any)?.error || ""}`, { duration: 12000 });
                          } else {
                            toast.warning("Emissão enviada, mas não foi possível localizar o documento.");
                          }
                        } else {
                          toast.error((data as any)?.error || (data as any)?.rejection_message || "Emissão enviada, mas não foi possível localizar o documento.", { duration: 12000 });
                        }
                      } catch (e: any) {
                        toast.error(e?.message || "Falha ao emitir NF-e");
                      } finally {
                        setEmittingNfe(false);
                      }
                    }}
                  >
                    {emittingNfe ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <FileText className="h-4 w-4 mr-1" />}
                    {nfeDoc ? "Reemitir NF-e" : "Emitir NF-e"}
                  </Button>
                  <Button
                    className="bg-emerald-500 text-pos-black hover:bg-emerald-600 font-bold"
                    disabled={!nfeDoc || !((nfeDoc.status || "").toLowerCase().startsWith("autor"))}
                    onClick={() => {
                      if (!waMessage && selected) {
                        setWaMessage(buildDefaultWaMessage(selected, trackingCode || "___", trackingCarrier || "Correios", shipCustomer.name));
                      }
                      setPhase("tracking");
                    }}
                  >
                    Avançar <ChevronRight className="h-4 w-4 ml-1" />
                  </Button>
                </div>
              </div>
            </div>
          </ScrollArea>
        )}

        {phase === "tracking" && selected && (
          <ScrollArea className="max-h-[72vh] pr-2">
            <div className="space-y-3 pt-1">
              <div className="rounded-xl border border-emerald-400/20 bg-pos-white/5 p-3">
                <p className="text-sm font-bold text-pos-white flex items-center gap-2">
                  <Truck className="h-4 w-4 text-emerald-400" /> Rastreio + WhatsApp
                </p>
                <p className="text-[11px] text-pos-white/40">
                  {selected.codigo_devolucao} · {shipCustomer.name || selected.customer_name || "Cliente"}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="text-xs text-pos-white/70">Código de rastreio</Label>
                  <Input value={trackingCode} onChange={(e) => {
                    const v = e.target.value.toUpperCase();
                    setTrackingCode(v);
                    if (selected) setWaMessage(buildDefaultWaMessage(selected, v, trackingCarrier || "Correios", shipCustomer.name));
                  }} placeholder="Ex.: BR123456789BR" className="mt-1 h-9 text-xs bg-pos-white/5 border-emerald-400/30 text-pos-white" />
                </div>
                <div>
                  <Label className="text-xs text-pos-white/70">Transportadora</Label>
                  <Input value={trackingCarrier} onChange={(e) => {
                    setTrackingCarrier(e.target.value);
                    if (selected) setWaMessage(buildDefaultWaMessage(selected, trackingCode || "___", e.target.value || "Correios", shipCustomer.name));
                  }} placeholder="Correios / Jadlog / Loggi..." className="mt-1 h-9 text-xs bg-pos-white/5 border-emerald-400/30 text-pos-white" />
                </div>
              </div>

              <div>
                <Label className="text-xs text-pos-white/70 flex items-center gap-1">
                  <MessageCircle className="h-3 w-3" /> Instância do WhatsApp
                </Label>
                <div className="mt-1">
                  <WhatsAppNumberSelector value={waNumberId} onValueChange={setWaNumberId} autoSelect />
                </div>
              </div>

              <div>
                <Label className="text-xs text-pos-white/70">Mensagem para o cliente</Label>
                <Textarea value={waMessage} onChange={(e) => setWaMessage(e.target.value)} className="mt-1 min-h-[120px] text-xs bg-pos-white/5 border-emerald-400/30 text-pos-white font-mono" />
                <p className="text-[10px] text-pos-white/40 mt-1">Enviada para: {shipCustomer.whatsapp || selected.customer_name || "—"}</p>
              </div>

              <div className="flex items-center justify-between pt-2">
                <Button variant="ghost" className="text-pos-white/70" onClick={() => setPhase("nfe")}>Voltar</Button>
                <Button
                  className="bg-emerald-500 text-pos-black hover:bg-emerald-600 font-bold"
                  disabled={sendingWa || !trackingCode.trim() || !waMessage.trim() || !posSaleId}
                  onClick={async () => {
                    if (!selected || !posSaleId) return;
                    setSendingWa(true);
                    try {
                      const phone = (shipCustomer.whatsapp || "").replace(/\D/g, "");
                      if (!phone) throw new Error("Cliente sem WhatsApp cadastrado");
                      const number = waNumbers.find((n) => n.id === waNumberId);
                      const provider = number?.provider || null;
                      // Grava antes de enviar: código já usado em outro envio é recusado e a cliente não recebe código errado.
                      const { error: trackingSaveError } = await supabase.from("pos_sales").update({
                        tracking_code: trackingCode.trim(),
                        tracking_carrier: trackingCarrier.trim() || null,
                      } as any).eq("id", posSaleId);
                      if (trackingSaveError) throw trackingSaveError;
                      const msgId = await posSendText({
                        provider, phone, message: waMessage, numberId: waNumberId,
                      });
                      if (!msgId) throw new Error("Falha ao enviar WhatsApp");

                      await recordOutgoingWhatsappMessage({ phone, message: waMessage, messageId: msgId, numberId: waNumberId });

                      await supabase.from("trocas_devolucoes").update({
                        tracking_code: trackingCode.trim(),
                        tracking_carrier: trackingCarrier.trim() || null,
                        whatsapp_notification_sent_at: new Date().toISOString(),
                        status: "concluida",
                      } as any).eq("id", selected.id);

                      toast.success(`${selected.codigo_devolucao} finalizada. Cliente notificado via WhatsApp.`);
                      onDone();
                    } catch (e: any) {
                      toast.error(e?.message || "Falha ao enviar/finalizar");
                    } finally {
                      setSendingWa(false);
                    }
                  }}
                >
                  {sendingWa ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <MessageCircle className="h-4 w-4 mr-1" />}
                  Enviar WhatsApp e concluir
                </Button>
              </div>
            </div>
          </ScrollArea>
        )}
      </DialogContent>
    </Dialog>
  );
}

