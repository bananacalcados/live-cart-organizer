import { useState, useEffect, useMemo, useRef } from "react";
import { Search, Send, Loader2, Check, ShoppingBag, Image, Filter } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";

import { DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { fetchProducts, ShopifyProduct } from "@/lib/shopify";
import { useWhatsAppNumberStore } from "@/stores/whatsappNumberStore";
import { posSendMedia, posSendText, type PosSendProvider } from "@/lib/pos/posWhatsappSend";
import { getProductSource, searchErpCatalog } from "@/lib/liveProductSource";
import { cardStoreStock, erpCardCaption, erpColorCards, erpStoreStock, resolveSendableImage, type ErpColorCard } from "@/lib/whatsapp/erpProductPhotos";
import { toast } from "sonner";
import { EmbeddedDialog, EmbeddedDialogContent } from "@/components/chat/EmbeddedDialog";

interface Props {
  storeId: string;
  phone: string;
  /** Provider real da instância selecionada (meta | zapi | uazapi | wasender). */
  sendVia: PosSendProvider;
  selectedNumberId?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  embedded?: boolean;
}

interface ProductItem {
  id: string;
  productName: string;
  variantLabel: string;
  sku: string;
  price: number;
  compare_at_price: number | null;
  image_url: string | null;
  available: boolean;
  collections: string[];
  size: string | null;
  color: string | null;
  /** Só com product_source_whatsapp="erp": cartão por cor do ERP. */
  erp?: ErpColorCard;
  availableSizes?: string[];
  stockBySize?: Record<string, Array<{ store: string; stock: number }>>;
  storeStock?: Array<{ store: string; stock: number }>;
}

export function POSProductCatalogSender({ storeId, phone, sendVia, selectedNumberId, open, onOpenChange, embedded = false }: Props) {
  const [products, setProducts] = useState<ProductItem[]>([]);
  const loadVersion = useRef(0);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [collectionFilter, setCollectionFilter] = useState("all");
  const [sizeFilter, setSizeFilter] = useState("all");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [pricingRules, setPricingRules] = useState<{ pickup_discount_percent: number; delivery_fee: number; physical_store_markup_percent: number } | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(searchQuery), 400);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    if (!open) return;
    loadProducts();
    loadPricingRules();
  }, [open, debouncedSearch]);

  const loadProducts = async () => {
    const version = ++loadVersion.current;
    setLoading(true);
    if ((await getProductSource("product_source_whatsapp")) === "erp") {
      // ERP: busca no servidor (nome, código da live, etiqueta, código de barras, SKU), 30 por vez.
      try {
        const { items } = await searchErpCatalog({ term: debouncedSearch.trim() || null, limit: 30 });
        const cards = erpColorCards(items);
        const stock = await erpStoreStock(cards.flatMap((c) => c.variants.map((v) => v.sku))).catch(() => new Map());
        if (version !== loadVersion.current) return;
        const availableVariants = new Set(items.flatMap(it => it.variants.filter(v => Number(v.stock_perola) > 0).map(v => v.variant_id)));
        setProducts(cards.map((c) => ({
          id: c.id, productName: c.productName, variantLabel: [c.color, c.liveCode].filter(Boolean).join(" · "),
          sku: c.variants[0]?.sku || "", price: c.price, compare_at_price: null, image_url: c.image,
          available: true, collections: [], size: null, color: c.color, erp: c, storeStock: cardStoreStock(c, stock),
          availableSizes: [...new Set(c.variants.filter(v => availableVariants.has(v.variantId) && v.size).map(v => v.size!))],
          stockBySize: Object.fromEntries(c.sizes.map(size => [size, cardStoreStock({ ...c, variants: c.variants.filter(v => v.size === size) }, stock)])),
        })));
      } catch (e) {
        if (version !== loadVersion.current) return;
        console.error("erp whatsapp catalog", e);
        setProducts([]);
      }
      setLoading(false);
      return;
    }
    const query = debouncedSearch.trim() ? `title:*${debouncedSearch}*` : undefined;
    const shopifyProducts = await fetchProducts(250, query);
    if (version !== loadVersion.current) return;

    const items: ProductItem[] = [];
    for (const sp of shopifyProducts) {
      const node = sp.node;
      const fallbackImg = node.images.edges[0]?.node.url || null;
      const collections = node.collections?.edges?.map(e => e.node.title) || [];

      for (const ve of node.variants.edges) {
        const v = ve.node;
        const price = parseFloat(v.price.amount);
        const compareAt = v.compareAtPrice ? parseFloat(v.compareAtPrice.amount) : null;

        // Extract size and color from selectedOptions
        let size: string | null = null;
        let color: string | null = null;
        for (const opt of v.selectedOptions) {
          const nameLower = opt.name.toLowerCase();
          if (nameLower === "tamanho" || nameLower === "size") size = opt.value;
          else if (nameLower === "cor" || nameLower === "color" || nameLower === "colour") color = opt.value;
        }

        // Use variant-specific image if available, otherwise fallback
        const variantImg = v.image?.url || fallbackImg;

        // Build variant label from non-default options
        const variantParts = v.selectedOptions
          .filter(o => o.value !== "Default Title")
          .map(o => o.value);
        const variantLabel = variantParts.join(" / ");

        items.push({
          id: `${node.id}::${v.id}`,
          productName: node.title,
          variantLabel,
          sku: v.sku || "",
          price,
          compare_at_price: compareAt && compareAt > price ? compareAt : null,
          image_url: variantImg,
          available: v.availableForSale,
          collections,
          size,
          color,
        });
      }
    }
    setProducts(items);
    setLoading(false);
  };

  const loadPricingRules = async () => {
    if (!storeId) return;
    const { data } = await supabase
      .from("pos_product_pricing_rules" as any)
      .select("pickup_discount_percent, delivery_fee, physical_store_markup_percent")
      .eq("store_id", storeId)
      .eq("is_active", true)
      .maybeSingle();
    if (data) setPricingRules(data as any);
  };

  // Extract unique collections and sizes for filters
  const allCollections = useMemo(() => {
    const set = new Set<string>();
    products.forEach(p => p.collections.forEach(c => set.add(c)));
    return Array.from(set).sort();
  }, [products]);

  const allSizes = useMemo(() => {
    const set = new Set<string>();
    if (sizeFilter !== "all") set.add(sizeFilter);
    products.forEach(p => {
      for (const size of p.erp?.sizes ?? (p.size ? [p.size] : [])) set.add(size);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, "pt-BR", { numeric: true }));
  }, [products, sizeFilter]);

  const filtered = useMemo(() => {
    return products.filter(p => {
      if (!p.available) return false;
      if (collectionFilter !== "all" && !p.collections.includes(collectionFilter)) return false;
      if (sizeFilter !== "all" && !(p.erp ? p.availableSizes?.includes(sizeFilter) : p.size === sizeFilter)) return false;
      return true;
    }).map(p => p.erp && sizeFilter !== "all" ? {
      ...p,
      erp: { ...p.erp, sizes: [sizeFilter], variants: p.erp.variants.filter(v => v.size === sizeFilter) },
      storeStock: p.stockBySize?.[sizeFilter],
    } : p);
  }, [products, collectionFilter, sizeFilter]);

  // A seleção acompanha os filtros: nunca enviar um produto que ficou oculto.
  useEffect(() => {
    const visible = new Set(filtered.map(p => p.id));
    setSelectedIds(prev => {
      const next = new Set([...prev].filter(id => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [filtered]);

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const selectAll = () => {
    if (selectedIds.size === filtered.length) setSelectedIds(new Set());
    else setSelectedIds(new Set(filtered.map(p => p.id)));
  };


  const handleSend = async () => {
    if (selectedIds.size === 0) return;
    setSending(true);
    const selected = filtered.filter(p => selectedIds.has(p.id));
    let successCount = 0;

    // Resolve the actual number ID - fallback to store's selectedNumberId if prop is missing
    const { getDefaultNumber, selectedNumberId: storeNumberId } = useWhatsAppNumberStore.getState();
    const resolvedNumberId = selectedNumberId || storeNumberId || getDefaultNumber()?.id || null;

    if (sendVia === "meta" && !resolvedNumberId) {
      toast.error("Nenhum número Meta configurado para envio");
      setSending(false);
      return;
    }

    for (const product of selected) {
      if (product.erp) {
        try {
          const caption = erpCardCaption(product.erp);
          const img = await resolveSendableImage(product.image_url, sendVia);
          if (img) {
            const messageId = await posSendMedia({ provider: sendVia, phone, mediaUrl: img, mediaType: "image", caption, numberId: resolvedNumberId });
            await supabase.from("whatsapp_messages").insert({ phone, message: caption, direction: "outgoing", status: "sent", media_type: "image", media_url: img, message_id: messageId, whatsapp_number_id: resolvedNumberId || null });
          } else {
            // Sem foto (ou foto que não abre): manda só o texto, nunca imagem quebrada.
            const messageId = await posSendText({ provider: sendVia, phone, message: caption, numberId: resolvedNumberId });
            await supabase.from("whatsapp_messages").insert({ phone, message: caption, direction: "outgoing", status: "sent", message_id: messageId, whatsapp_number_id: resolvedNumberId || null });
          }
          successCount++;
          if (selected.indexOf(product) < selected.length - 1) await new Promise(r => setTimeout(r, 1500));
        } catch (error) {
          console.error(`Error sending product ${product.productName}:`, error);
        }
        continue;
      }
      try {
        const hasDiscount = product.compare_at_price && product.compare_at_price > product.price;
        // Nome do produto SEM tamanho/cor na legenda
        const displayName = product.productName;
        // Preço no formato brasileiro (vírgula decimal)
        const priceBR = (v: number) =>
          v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

        // Legenda formatada para WhatsApp (negrito *, tachado ~, itálico _)
        let caption: string;
        if (hasDiscount) {
          caption =
            `🛍 ${displayName}\n\n` +
            `De _~R$ ${priceBR(product.compare_at_price!)}~_\n\n` +
            `💸 Por *R$ ${priceBR(product.price)}* 🔥`;
        } else {
          caption = `🛍 ${displayName}\n\n💸 *R$ ${priceBR(product.price)}*`;
        }

        if (product.image_url) {
          const messageId = await posSendMedia({
            provider: sendVia,
            phone,
            mediaUrl: product.image_url,
            mediaType: "image",
            caption,
            numberId: resolvedNumberId,
          });
          await supabase.from("whatsapp_messages").insert({
            phone, message: caption, direction: "outgoing", status: "sent",
            media_type: "image", media_url: product.image_url,
            message_id: messageId,
            whatsapp_number_id: resolvedNumberId || null,
          });
        }



        successCount++;
        if (selected.indexOf(product) < selected.length - 1) {
          await new Promise(r => setTimeout(r, 1500));
        }
      } catch (error) {
        console.error(`Error sending product ${product.productName}:`, error);
      }
    }


    toast.success(`${successCount} produto(s) enviado(s)!`);
    setSending(false);
    setSelectedIds(new Set());
    onOpenChange(false);
  };

  const fmt = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

  return (
    <EmbeddedDialog embedded={embedded} open={open} onOpenChange={onOpenChange}>
      <EmbeddedDialogContent embedded={embedded} className={embedded ? "h-full p-0 gap-0" : "max-w-2xl max-h-[85vh] flex flex-col p-0 gap-0"}>
        <DialogHeader className="px-4 pt-4 pb-2">
          <DialogTitle className="flex items-center gap-2 text-base">
            <ShoppingBag className="h-5 w-5 text-[#00a884]" />
            Catálogo de Produtos
            {selectedIds.size > 0 && (
              <Badge className="bg-[#00a884] text-white border-0">{selectedIds.size} selecionado(s)</Badge>
            )}
          </DialogTitle>
        </DialogHeader>

        {/* Filters */}
        <div className="px-4 pb-2 space-y-2 border-b">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Buscar produto..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="pl-8 h-9 text-sm"
            />
          </div>
          <div className="flex gap-2 items-center flex-wrap">
            {allCollections.length > 0 && (
              <Select value={collectionFilter} onValueChange={setCollectionFilter}>
                <SelectTrigger className="h-8 text-xs w-auto min-w-[130px]">
                  <Filter className="h-3 w-3 mr-1" />
                  <SelectValue placeholder="Coleção" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todas Coleções</SelectItem>
                  {allCollections.map(c => (
                    <SelectItem key={c} value={c}>{c}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {allSizes.length > 0 && (
              <Select value={sizeFilter} onValueChange={setSizeFilter}>
                <SelectTrigger aria-label="Filtrar por tamanho" className="h-8 text-xs w-auto min-w-[130px]">
                  <SelectValue placeholder="Tamanho" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todos os tamanhos</SelectItem>
                  {allSizes.map(s => (
                    <SelectItem key={s} value={s}>Tamanho {s}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Button variant="outline" size="sm" className="h-8 text-xs ml-auto" disabled={loading || sending} onClick={selectAll}>
              {selectedIds.size === filtered.length && filtered.length > 0 ? "Desmarcar" : "Selecionar"} todos
            </Button>
          </div>
        </div>

        {/* Product Grid */}
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
          {loading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : filtered.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground text-sm">
              Nenhum produto encontrado
            </div>
          ) : (
            <div className="grid grid-cols-2 md:grid-cols-3 gap-2 p-4">
              {filtered.map(p => {
                const selected = selectedIds.has(p.id);
                const hasDiscount = p.compare_at_price && p.compare_at_price > p.price;
                return (
                  <button
                    key={p.id}
                    onClick={() => toggleSelect(p.id)}
                    className={`relative text-left rounded-xl border p-2 transition-all ${
                      selected
                        ? "border-[#00a884] bg-[#00a884]/5 ring-1 ring-[#00a884]"
                        : "border-border hover:border-[#00a884]/50"
                    }`}
                  >
                    {selected && (
                      <div className="absolute top-1.5 right-1.5 h-5 w-5 rounded-full bg-[#00a884] flex items-center justify-center z-10">
                        <Check className="h-3 w-3 text-white" />
                      </div>
                    )}
                    {p.image_url ? (
                      <img src={p.image_url} alt={p.productName} className="w-full aspect-square object-cover rounded-lg mb-1.5" />
                    ) : (
                      <div className="w-full aspect-square bg-muted rounded-lg mb-1.5 flex items-center justify-center">
                        <Image className="h-8 w-8 text-muted-foreground/30" />
                      </div>
                    )}
                    <p className="text-xs font-medium line-clamp-1 leading-tight">{p.productName}</p>
                    {p.variantLabel && (
                      <p className="text-[11px] font-semibold text-[#00a884] line-clamp-1">{p.variantLabel}</p>
                    )}
                    {p.sku && <p className="text-[10px] text-muted-foreground">SKU: {p.sku}</p>}
                    {p.erp && !p.image_url && <Badge variant="outline" className="mt-0.5 h-4 px-1 text-[9px] border-amber-400 text-amber-700">sem foto · vai só o texto</Badge>}
                    {p.erp && p.erp.sizes.length > 0 && <p className="text-[10px] text-muted-foreground line-clamp-1">Tam.: {p.erp.sizes.join(", ")}</p>}
                    {p.storeStock && p.storeStock.length > 0 && (
                      <p className="text-[10px] text-muted-foreground line-clamp-2">{p.storeStock.map((s) => `${s.store}: ${s.stock}`).join(" · ")}</p>
                    )}
                    <div className="mt-1">
                      {hasDiscount ? (
                        <>
                          <span className="text-[10px] line-through text-muted-foreground">{fmt(p.compare_at_price!)}</span>
                          <span className="text-xs font-bold text-[#00a884] ml-1">{fmt(p.price)}</span>
                        </>
                      ) : (
                        <span className="text-xs font-bold">{fmt(p.price)}</span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="border-t px-4 py-3 flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            {filtered.length} produto(s) • {selectedIds.size} selecionado(s)
          </p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>Cancelar</Button>
            <Button
              size="sm"
              className="bg-[#00a884] hover:bg-[#00a884]/90 text-white gap-1"
              disabled={selectedIds.size === 0 || sending || loading}
              onClick={handleSend}
            >
              {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              Enviar {selectedIds.size > 0 ? `(${selectedIds.size})` : ""}
            </Button>
          </div>
        </div>
      </EmbeddedDialogContent>
    </EmbeddedDialog>
  );
}
