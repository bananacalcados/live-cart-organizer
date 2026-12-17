import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Copy, Eye, EyeOff, Loader2, Plus, RefreshCw } from "lucide-react";
import { toast } from "sonner";

const db = supabase as any;
const PEROLA = "1c08a9d8-fc12-4657-8ecf-d442f0c0e9f2";
const SIZES = ["33", "34", "35", "36", "37", "38", "39", "40", "41", "42", "43", "44"];
const brl = (n: number) => Number(n || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const money = (s: string) => Number(String(s).includes(",") ? String(s).replace(/\./g, "").replace(",", ".") : s);
const errText = (e: any) => String(e?.message || "Não foi possível salvar").replace(/^[A-Z_]+:\s*/, "");

interface Cfg { self_service_slug: string | null; size_offer_enabled: boolean; size_offer_buttons_enabled: boolean; size_offer_control_pct: number; size_offer_pix_rule_enabled: boolean; size_offer_cancel_pix_enabled: boolean; size_offer_charge_check_enabled: boolean }
interface Item { product_id: string; produto: string; cor: string | null; tamanho: string | null; preco_cheio: number; preco_oferta: number; preco_foto: number | null; desconto_pct: number; regra: string | null; pares_restantes: number; imagem: string | null; manual: boolean; hidden: boolean; posicao: number | null }

/** Ofertas por tamanho: chaves do evento, ajustes da equipe sobre a vitrine automática e teste individual. */
/** `simple`: só a lista de produtos por número (usada na tela Campanha por tamanho, que cuida das chaves sozinha). */
export function SizeOfferPanel({ eventId, simple = false }: { eventId: string; simple?: boolean }) {
  const [cfg, setCfg] = useState<Cfg | null>(null);
  const [size, setSize] = useState("36");
  const [items, setItems] = useState<Item[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [code, setCode] = useState("");
  const [addPrice, setAddPrice] = useState("");
  const [addPairs, setAddPairs] = useState("");
  const [testPhone, setTestPhone] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    db.from("events").select("self_service_slug, size_offer_enabled, size_offer_buttons_enabled, size_offer_control_pct, size_offer_pix_rule_enabled, size_offer_cancel_pix_enabled, size_offer_charge_check_enabled").eq("id", eventId).maybeSingle()
      .then(({ data }: any) => { if (data) setCfg(data); });
  }, [eventId]);

  const save = async (patch: Partial<Cfg>) => {
    setCfg((c) => (c ? { ...c, ...patch } : c));
    const { error } = await db.from("events").update(patch).eq("id", eventId);
    if (error) toast.error("Erro ao salvar: " + error.message); else toast.success("Salvo");
  };

  const enabled = !!cfg?.size_offer_enabled;
  const load = useCallback(async () => {
    setLoading(true);
    const { data, error } = await db.rpc("campanha_vitrine_itens", { p_event_id: eventId, p_size: size, p_limit: 200, p_offset: 0, p_ids: null, p_include_hidden: true });
    setLoading(false);
    if (error) { toast.error("Erro ao carregar as ofertas do número"); return; }
    setItems((data || []) as Item[]);
  }, [eventId, size]);
  useEffect(() => { if (enabled) void load(); }, [enabled, load]);

  const adjust = async (productId: string, patch: Record<string, unknown>) => {
    const { data: existing, error: readError } = await db.from("campanha_oferta_vitrine_ajustes").select("event_id,product_id").eq("event_id", eventId).eq("product_id", productId).maybeSingle();
    if (readError) { toast.error(errText(readError)); return false; }
    const { error } = existing
      ? await db.from("campanha_oferta_vitrine_ajustes").update(patch).eq("event_id", eventId).eq("product_id", productId)
      : await db.from("campanha_oferta_vitrine_ajustes").insert({ event_id: eventId, product_id: productId, ...patch });
    if (error) { toast.error(errText(error)); return false; }
    await load();
    return true;
  };

  const addItem = async () => {
    const c = code.trim().replace(/[^A-Za-z0-9._-]/g, "");
    const price = money(addPrice);
    if (!c || !(price > 0)) { toast.error("Informe o código do produto e o preço da oferta."); return; }
    setBusy(true);
    const { data, error } = await db.from("pos_products").select("id, name, size").eq("store_id", PEROLA).eq("is_active", true).or(`barcode.eq.${c},sku.eq.${c}`).limit(2);
    if (error || !data?.length) { setBusy(false); toast.error("Não achei esse código na Loja Pérola."); return; }
    if (data.length > 1) { setBusy(false); toast.error("Esse código aparece em mais de um item. Use o código de barras."); return; }
    const pairs = Number(addPairs);
    const ok = await adjust(data[0].id, { added: true, hidden: false, offer_price: price, pairs_limit: pairs >= 1 ? Math.floor(pairs) : null });
    setBusy(false);
    if (!ok) return;
    setCode(""); setAddPrice(""); setAddPairs("");
    if (data[0].size && data[0].size !== size && SIZES.includes(data[0].size)) setSize(data[0].size);
    toast.success(`Acrescentado: ${data[0].name}`);
  };

  const prepareTest = async () => {
    setBusy(true);
    const { data, error } = await db.rpc("campanha_oferta_publico_montar", {
      p_campanha: `teste-${eventId}-${new Date().toISOString().slice(0, 10)}`, p_event_id: eventId, p_size: size, p_test_phone: testPhone,
    });
    setBusy(false);
    if (error) { toast.error(error.message === "forbidden" ? "Só administrador prepara o teste." : errText(error)); return; }
    if (data?.teste) {
      toast.success(`Teste pronto para esse telefone no número ${size}.`);
      if (data.token && cfg?.self_service_slug) { const testUrl=`${window.location.origin}/pedido/${cfg.self_service_slug}/vitrine?n=${size}&t=${data.token}`; await navigator.clipboard.writeText(testUrl); toast.info("Link de teste copiado (fora da medição)."); }
    }
  };

  if (!cfg) return null;
  const base = window.location.origin.includes("localhost") || window.location.origin.includes("lovable") ? window.location.origin : "https://checkout.bananacalcados.com.br";
  const url = cfg.self_service_slug ? `${base}/pedido/${cfg.self_service_slug}/vitrine?n=${size}` : null;

  return (
    <div className="space-y-3 rounded-md border border-dashed p-3">
      {!simple && <div className="flex flex-wrap items-center gap-3">
        <Switch id="size-offer-on" disabled={!cfg.self_service_slug} checked={enabled} onCheckedChange={(v) => save({ size_offer_enabled: v })} />
        <Label htmlFor="size-offer-on">Ofertas por tamanho: vitrine automática pelo número da cliente</Label>
      </div>}
      {enabled && (
        <>
          {!simple && <><p className="text-xs text-muted-foreground">A vitrine mostra a oferta do dia da Loja Pérola (só item com foto). O link público acima também precisa estar ligado.</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1 text-xs">
              <p className="font-medium">Preço no carrinho</p>
              <p className="text-muted-foreground">Sempre acompanha a oferta do dia: se o lote acabar, volta ao preço normal; se baixar, vale o preço menor.</p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="size-offer-control" className="text-xs">Grupo que não recebe, para comparar (%)</Label>
              <Input id="size-offer-control" type="number" min={0} max={50} defaultValue={cfg.size_offer_control_pct}
                onBlur={(e) => { const n = Math.min(50, Math.max(0, Number(e.target.value) || 0)); if (n !== Number(cfg.size_offer_control_pct)) save({ size_offer_control_pct: n }); }} />
            </div>
            <div className="flex items-center gap-2 pt-5">
              <Switch id="size-offer-buttons" checked={!!cfg.size_offer_buttons_enabled} onCheckedChange={(v) => save({ size_offer_buttons_enabled: v })} />
              <Label htmlFor="size-offer-buttons" className="text-xs">Tratar botões “quero receber / não quero”</Label>
            </div>
          </div>

          <div className="space-y-2 rounded-md border p-3">
            <p className="text-xs font-semibold">Pagamento dos pedidos com oferta (cada chave nasce desligada)</p>
            <div className="flex items-center gap-2">
              <Switch id="size-offer-pix-rule" checked={!!cfg.size_offer_pix_rule_enabled} onCheckedChange={(v) => save({ size_offer_pix_rule_enabled: v })} />
              <Label htmlFor="size-offer-pix-rule" className="text-xs">Pix por item: oferta até 10% soma com o desconto do Pix; acima de 10% fica só a oferta</Label>
            </div>
            <div className="flex items-center gap-2">
              <Switch id="size-offer-charge-check" checked={!!cfg.size_offer_charge_check_enabled} onCheckedChange={(v) => save({ size_offer_charge_check_enabled: v })} />
              <Label htmlFor="size-offer-charge-check" className="text-xs">Conferir o lote na hora de gerar o Pix ou cobrar o cartão</Label>
            </div>
            <div className="flex items-center gap-2">
              <Switch id="size-offer-cancel-pix" checked={!!cfg.size_offer_cancel_pix_enabled} onCheckedChange={(v) => save({ size_offer_cancel_pix_enabled: v })} />
              <Label htmlFor="size-offer-cancel-pix" className="text-xs">Lote acabou: cancelar o Pix pendente dos outros carrinhos e segurar pagamento que chegar depois</Label>
            </div>
          </div></>}

          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <Label className="text-xs">Número</Label>
              <Select value={size} onValueChange={setSize}>
                <SelectTrigger className="w-24"><SelectValue /></SelectTrigger>
                <SelectContent>{SIZES.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <Button size="sm" variant="outline" onClick={() => void load()} disabled={loading}><RefreshCw className="mr-1 h-4 w-4" />Atualizar</Button>
            {url && <Button size="sm" variant="outline" onClick={() => navigator.clipboard.writeText(url).then(() => toast.success("Link copiado"))}><Copy className="mr-1 h-4 w-4" />Copiar link do número {size}</Button>}
          </div>

          {loading && !items ? <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /> : (
            <div className="space-y-2">
              <p className="text-xs font-semibold">{items?.length || 0} {items?.length === 1 ? "item" : "itens"} no número {size}</p>
              {(items || []).map((it) => (
                <div key={it.product_id} className={`flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm ${it.hidden ? "opacity-50" : ""}`}>
                  {it.imagem && <img src={it.imagem} alt="" loading="lazy" className="h-12 w-12 rounded object-cover" />}
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{it.produto}</p>
                    <p className="text-xs text-muted-foreground">
                      De {brl(it.preco_cheio)} por {brl(it.preco_oferta)} (-{Math.round(it.desconto_pct)}%) · restam {it.pares_restantes}
                      {it.manual ? " · acrescentado pela equipe" : it.preco_foto != null && Number(it.preco_foto) !== Number(it.preco_oferta) ? ` · oferta do dia: ${brl(it.preco_foto)}` : ""}
                    </p>
                  </div>
                  <Input aria-label="Preço da oferta" className="h-8 w-24" inputMode="decimal" defaultValue={String(it.preco_oferta).replace(".", ",")} key={`p-${it.product_id}-${it.preco_oferta}`}
                    onBlur={(e) => { const n = money(e.target.value); if (n > 0 && n !== Number(it.preco_oferta)) void adjust(it.product_id, { offer_price: n }); }} />
                  <Input aria-label="Ordem" className="h-8 w-16" type="number" placeholder="ordem" defaultValue={it.posicao ?? ""} key={`o-${it.product_id}-${it.posicao}`}
                    onBlur={(e) => { const n = e.target.value === "" ? null : Math.floor(Number(e.target.value)); if (n !== it.posicao) void adjust(it.product_id, { position: n }); }} />
                  <Button size="sm" variant="ghost" onClick={() => void adjust(it.product_id, { hidden: !it.hidden })}>
                    {it.hidden ? <><Eye className="mr-1 h-4 w-4" />Mostrar</> : <><EyeOff className="mr-1 h-4 w-4" />Esconder</>}
                  </Button>
                </div>
              ))}
            </div>
          )}

          <div className="space-y-1">
            <p className="text-xs font-semibold">Acrescentar item à mão (Loja Pérola)</p>
            <div className="flex flex-wrap items-center gap-2">
              <Input aria-label="Código de barras ou SKU" className="h-9 w-48" placeholder="Código de barras ou SKU" value={code} onChange={(e) => setCode(e.target.value)} />
              <Input aria-label="Preço da oferta do item" className="h-9 w-28" inputMode="decimal" placeholder="Preço oferta" value={addPrice} onChange={(e) => setAddPrice(e.target.value)} />
              <Input aria-label="Pares liberados" className="h-9 w-28" type="number" min={1} placeholder="Pares (opcional)" value={addPairs} onChange={(e) => setAddPairs(e.target.value)} />
              <Button size="sm" onClick={() => void addItem()} disabled={busy}><Plus className="mr-1 h-4 w-4" />Acrescentar</Button>
            </div>
            <p className="text-xs text-muted-foreground">O preço não pode ficar abaixo do custo nem acima do preço cheio. Item sem foto ou sem custo não entra.</p>
          </div>

          {!simple && <div className="space-y-1">
            <p className="text-xs font-semibold">Teste individual (só um telefone, não gasta cota de cliente)</p>
            <div className="flex flex-wrap items-center gap-2">
              <Input aria-label="Telefone do teste" className="h-9 w-48" inputMode="tel" placeholder="DDD + número" value={testPhone} onChange={(e) => setTestPhone(e.target.value)} />
              <Button size="sm" variant="outline" onClick={() => void prepareTest()} disabled={busy || testPhone.replace(/\D/g, "").length < 10}>Preparar teste no número {size}</Button>
            </div>
          </div>}
        </>
      )}
    </div>
  );
}
