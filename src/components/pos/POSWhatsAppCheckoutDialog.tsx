import { SplitPaymentSetupButton } from "@/components/checkout/SplitPaymentSetupButton";
import { useState, useEffect, useRef } from "react";
import {
  Search, Plus, Minus, ShoppingCart, Loader2, Copy, Check,
  Link2, X, Send,
} from "lucide-react";
import { DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { supabase } from "@/integrations/supabase/client";
import { posSendText, type PosSendProvider } from "@/lib/pos/posWhatsappSend";
import { toast } from "sonner";
import { materializePosCustomer, loadKnownCustomerByPhone, mergeKnownCustomer } from "@/lib/posCustomerResolve";
import { EmbeddedDialog, EmbeddedDialogContent } from "@/components/chat/EmbeddedDialog";
import LinkInstallmentRuleFields from "@/components/pos/LinkInstallmentRuleFields";
import { buildLinkInstallmentRule } from "@/lib/installmentRules";
import type { SplitPartInput } from "@/lib/splitPayment";
import { listPhoneCashbacks, setSaleCashback, cashbackReachesMin, type PhoneCashback } from "@/lib/saleCashback";
import { listAvailableVouchers, setTargetVoucher, type AvailableVoucher } from "@/lib/vouchers";
import { usePurchaseBan } from '@/hooks/usePurchaseBan';
import { withEditablePrice } from "@/lib/pos/editablePrice";
import { itemPhotoKey } from "@/lib/pos/itemPhotoCache";
import { resolveCheckoutItemPhoto } from "@/lib/pos/checkoutItemPhoto";
import { ItemPhotoThumb } from "@/components/pos/ItemPhotoThumb";
import { useItemPhotos } from "@/hooks/useItemPhotos";
import { PurchaseBanBanner } from '@/components/chat/PurchaseBanControls';


interface CartItem {
  id: string;
  title: string;
  variantLabel: string;
  sku: string;
  price: number;
  /** Texto digitado no checkout; não altera o preço cadastrado do produto. */
  priceText?: string;
  quantity: number;
  imageUrl: string | null;
  stock?: number;
  size?: string;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storeId: string;
  phone: string;
  customerName?: string;
  /** Provider real da instância selecionada (meta | zapi | uazapi | wasender). */
  sendVia: PosSendProvider;
  selectedNumberId: string | null;
  embedded?: boolean;
}

export function POSWhatsAppCheckoutDialog({
  open, onOpenChange, storeId, phone, customerName, sendVia, selectedNumberId, embedded = false,
}: Props) {
  const purchaseBan = usePurchaseBan({ phone }, open);
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [products, setProducts] = useState<CartItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [generating, setGenerating] = useState(false);
  const [generatedLink, setGeneratedLink] = useState("");
  const [splitDesc, setSplitDesc] = useState("");
  const [splitParts, setSplitParts] = useState<SplitPartInput[]>([]);
  const [copied, setCopied] = useState(false);
  const [discountValue, setDiscountValue] = useState("");
  const [discountType, setDiscountType] = useState<"fixed" | "percent">("fixed");
  const [shippingValue, setShippingValue] = useState("");
  const [freeShipping, setFreeShipping] = useState(false);
  const [sending, setSending] = useState(false);
  const [couponCode, setCouponCode] = useState("");
  const [couponApplied, setCouponApplied] = useState<{ code: string; discount: number; label: string; type: string } | null>(null);
  const [validatingCoupon, setValidatingCoupon] = useState(false);
  const [noInterestInstallments, setNoInterestInstallments] = useState("");
  const [maxInstallments, setMaxInstallments] = useState("");
  const [interestRate, setInterestRate] = useState("");
  // Cashback da live e voucher de troca da cliente: uma consulta cada ao abrir.
  const [cashbacks, setCashbacks] = useState<PhoneCashback[]>([]);
  const [vouchers, setVouchers] = useState<AvailableVoucher[]>([]);
  const [selCashback, setSelCashback] = useState<PhoneCashback | null>(null);
  const [selVoucher, setSelVoucher] = useState<AvailableVoucher | null>(null);
  const photoKeys = open ? [...products, ...cart].map((item) => itemPhotoKey({ sku: item.sku })) : [];
  const photos = useItemPhotos(photoKeys);
  const photoFor = (item: CartItem) => resolveCheckoutItemPhoto(item, photos.enabled, photos.get);

  useEffect(() => {
    if (!open || phone.replace(/\D/g, "").length < 8) return;
    let alive = true;
    void listPhoneCashbacks(phone).then((r) => { if (alive) setCashbacks(r.filter((c) => !c.reserved_sale_id && !c.reserved_order_id)); }).catch(() => {});
    void listAvailableVouchers({ phone }).then((r) => { if (alive) setVouchers(r.filter((v) => v.is_available && !v.reserved_sale_id && !v.reserved_order_id)); }).catch(() => {});
    return () => { alive = false; };
  }, [open, phone]);


  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchQuery), 400);
    return () => clearTimeout(t);
  }, [searchQuery]);

  useEffect(() => {
    if (!open) return;
    loadProducts();
  }, [debouncedSearch, open]);

  // Catálogo interno (pos_products) é a fonte da verdade: mostra TODAS as
  // variações do catálogo, COM ou SEM estoque (venda sob encomenda).
  const loadProducts = async () => {
    setLoading(true);
    try {
      const term = debouncedSearch.trim();
      const pageSize = 1000;
      const rows: any[] = [];

      // O backend devolve no máximo 1.000 registros por chamada. Como cada
      // variação existe em várias lojas, uma busca ampla podia ser cortada no
      // meio de uma grade e esconder tamanhos. Pagina até trazer tudo.
      for (let from = 0; ; from += pageSize) {
        let q = supabase
          .from("pos_products")
          .select("name, variant, size, color, sku, barcode, price, stock, image_url, store_id")
          .order("name", { ascending: true })
          .order("barcode", { ascending: true })
          .order("store_id", { ascending: true })
          .range(from, from + pageSize - 1);

        if (term) {
          const isCode = /^\d{6,14}$/.test(term);
          if (isCode) {
            q = q.or(`barcode.eq.${term},sku.eq.${term}`);
          } else {
            for (const w of term.split(/\s+/).filter(Boolean).slice(0, 4)) {
              q = q.ilike("name", `%${w}%`);
            }
          }
        }

        const { data, error } = await q;
        if (error) throw error;
        const page = data || [];
        rows.push(...page);
        if (page.length < pageSize) break;
      }

      // Agrupa a mesma variação vendida em lojas diferentes (soma estoque)
      const map = new Map<string, CartItem & { stock: number }>();
      for (const r of rows) {
        const key = (r.barcode || r.sku || `${r.name}|${r.variant}`).toString();
        const variantLabel = [r.color, r.variant].filter(Boolean).filter((value, index, values) => values.indexOf(value) === index).join(" · ");
        const existing = map.get(key);
        if (existing) {
          existing.stock += Number(r.stock || 0);
          if (!existing.imageUrl && r.image_url) existing.imageUrl = r.image_url;
          continue;
        }
        map.set(key, {
          id: key,
          title: r.name || "Produto sem nome",
          variantLabel,
          sku: r.barcode || r.sku || "",
          price: parseFloat(r.price || "0"),
          quantity: 1,
          imageUrl: r.image_url || null,
          stock: Number(r.stock || 0),
          size: r.size || "",
          color: r.color || "",
        } as any);
      }

      // Ordem fixa: produto → cor → numeração crescente (34, 35, 36...).
      // Sem estoque continua disponível, na posição correta da grade.
      const sizeNum = (value: string) => {
        const match = String(value || "").match(/\d+/);
        return match ? parseInt(match[0], 10) : Number.MAX_SAFE_INTEGER;
      };
      setProducts(
        Array.from(map.values()).sort((a: any, b: any) => {
          const byTitle = a.title.localeCompare(b.title, "pt-BR");
          if (byTitle !== 0) return byTitle;
          const byColor = String(a.color || "").localeCompare(String(b.color || ""), "pt-BR");
          if (byColor !== 0) return byColor;
          const bySize = sizeNum(a.size) - sizeNum(b.size);
          if (bySize !== 0) return bySize;
          return String(a.size || "").localeCompare(String(b.size || ""), "pt-BR");
        })
      );
    } catch {
      setProducts([]);
    } finally {
      setLoading(false);
    }
  };

  const addToCart = (item: CartItem) => {
    setCart(prev => {
      const existing = prev.find(c => c.id === item.id);
      if (existing) return prev.map(c => c.id === item.id ? { ...c, quantity: c.quantity + 1 } : c);
      return [...prev, { ...item, quantity: 1 }];
    });
  };

  const updateQty = (id: string, delta: number) => {
    setCart(prev => prev.map(c => c.id !== id ? c : { ...c, quantity: Math.max(1, c.quantity + delta) }));
  };

  const removeFromCart = (id: string) => setCart(prev => prev.filter(c => c.id !== id));

  const cartSubtotal = cart.reduce((s, c) => s + c.price * c.quantity, 0);
  const parseNum = (v: string) => parseFloat((v || "").replace(",", ".")) || 0;
  const updatePrice = (id: string, value: string) => {
    setCart(prev => prev.map(c => c.id === id ? withEditablePrice(c, value) : c));
  };
  const manualDiscount = (() => {
    const val = parseNum(discountValue);
    if (!val || val <= 0) return 0;
    return discountType === "percent" ? Math.min(cartSubtotal, cartSubtotal * (val / 100)) : Math.min(cartSubtotal, val);
  })();
  const couponDiscount = couponApplied ? Math.min(cartSubtotal, couponApplied.discount) : 0;
  const baseDiscount = Math.min(cartSubtotal, manualDiscount + couponDiscount);
  const productsBase = Math.max(0, cartSubtotal - baseDiscount);
  // Prévia; o servidor recalcula ao gravar (mesma regra do modal).
  const cashbackOk = !!selCashback && cashbackReachesMin(productsBase, selCashback.min_purchase);
  const cashbackAmount = cashbackOk ? Math.round(Math.min(selCashback!.cashback_amount, productsBase) * 100) / 100 : 0;
  const voucherAmount = selVoucher ? Math.round(Math.min(selVoucher.saldo, Math.max(0, productsBase - cashbackAmount)) * 100) / 100 : 0;
  const discountAmount = Math.min(cartSubtotal, baseDiscount + cashbackAmount + voucherAmount);
  const shippingAmount = freeShipping ? 0 : parseNum(shippingValue);
  const [serverTotal, setServerTotal] = useState<number | null>(null);
  useEffect(() => { if (!generatedLink) setServerTotal(null); }, [generatedLink]);
  const orderTotal = serverTotal ?? (Math.max(0, cartSubtotal - discountAmount) + shippingAmount);

  const handleApplyCoupon = async () => {
    const code = couponCode.trim().toUpperCase();
    if (!code) return;
    // Código de cashback da live ou voucher de troca desta cliente: usa a reserva do servidor.
    const cb = cashbacks.find((c) => c.coupon_code.toUpperCase() === code);
    if (cb) { setSelCashback(cb); setCouponCode(""); toast.success("Cashback selecionado"); return; }
    const vc = vouchers.find((v) => v.codigo.toUpperCase() === code);
    if (vc) { setSelVoucher(vc); setCouponCode(""); toast.success("Voucher selecionado"); return; }
    setValidatingCoupon(true);
    try {
      const { data, error } = await supabase.functions.invoke("pos-validate-coupon", {
        body: { coupon_code: code, subtotal: cartSubtotal },
      });
      if (error) throw error;
      if (!data?.valid) { toast.error(data?.error || "Cupom inválido"); return; }
      setCouponApplied({ code: data.coupon_code, discount: data.discount, label: data.label, type: data.type });
      toast.success(`Cupom aplicado: -R$ ${Number(data.discount).toFixed(2)}`);
    } catch (e: any) {
      toast.error(e.message || "Erro ao validar cupom");
    } finally {
      setValidatingCoupon(false);
    }
  };

  // Trava síncrona + chave por tentativa: dois cliques (ou um reenvio) não criam duas vendas.
  const generateLock = useRef(false);
  const creationKey = useRef<string>(crypto.randomUUID());
  // Cada abertura é uma tentativa nova (o diálogo fica montado enquanto fechado).
  useEffect(() => { if (open) creationKey.current = crypto.randomUUID(); }, [open]);
  const handleGenerate = async () => {
    if (generateLock.current) return;
    generateLock.current = true;
    try { await runGenerate(); } finally { generateLock.current = false; }
  };
  const runGenerate = async () => {
    const fresh = await purchaseBan.refetch();
    if (fresh.error || fresh.data?.[0]?.ban) { toast.error(fresh.error ? 'Não consegui conferir o cliente. Link não gerado.' : `Cliente BANIDO de compras — motivo: ${fresh.data?.[0]?.ban?.reason}`); return; }
    if (cart.length === 0) { toast.error("Adicione produtos"); return; }
    if (selCashback && !cashbackOk) { toast.error(`Compra mínima de ${fmt(selCashback.min_purchase)} para este cashback`); return; }
    setGenerating(true);
    try {
      // Garante que a cliente exista em pos_customers assim que o link nasce,
      // para que expedição/NF-e consiga puxar CPF/e-mail/endereço mesmo antes
      // do pagamento ou quando o pagamento for confirmado por outro canal.
      const cleanPhone = phone.replace(/\D/g, "");
      const posCustomer = cleanPhone
        ? await materializePosCustomer({ name: customerName || "Cliente", whatsapp: cleanPhone })
        : null;
      // Dados já conhecidos da cliente: o link nasce preenchido.
      const known = cleanPhone ? await loadKnownCustomerByPhone(cleanPhone, posCustomer) : mergeKnownCustomer(null, null);
      const knownCpf = (known.cpf || "").replace(/\D/g, "");
      const knownCep = (known.cep || "").replace(/\D/g, "");
      const finalName = customerName || known.name || null;

      const salePayload = {
        store_id: storeId,
        subtotal: cartSubtotal,
        // Cashback/voucher entram depois, pelo servidor (reserva + recálculo).
        discount: baseDiscount > 0 ? baseDiscount : 0,
        total: Math.max(0, cartSubtotal - baseDiscount) + shippingAmount,
        status: "online_pending",
        sale_type: "online",
        payment_gateway: "store-checkout",
        customer_id: posCustomer?.id || null,
        customer_name: finalName,
        customer_phone: cleanPhone || null,
        customer_email: known.email || null,
        customer_cpf: knownCpf || null,
        customer_cep: knownCep || null,
        customer_city: known.city || null,
        customer_state: known.state || null,
        ...(knownCep ? { shipping_address: {
          cep: knownCep, street: known.address, number: known.address_number,
          complement: known.complement, neighborhood: known.neighborhood,
          city: known.city, state: known.state,
        } } : {}),
        payment_details: {
          link_origin: "whatsapp_chat",
          // Instância onde o link foi gerado: a confirmação de pagamento sai por ela.
          whatsapp_number_id: selectedNumberId || null,
          customer_name: finalName,
          customer_phone: phone,
          customer_email: known.email || null,
          customer_cpf: knownCpf || null,
          customer_cep: knownCep || null,
          customer_address: known.address || null,
          customer_address_number: known.address_number || null,
          customer_complement: known.complement || null,
          customer_neighborhood: known.neighborhood || null,
          customer_city: known.city || null,
          customer_state: known.state || null,
          discount_amount: baseDiscount,
          discount_type: discountType,
          discount_value: discountValue,
          shipping_amount: shippingAmount,
          free_shipping: freeShipping,
          coupon_code: couponApplied?.code || null,
          coupon_type: couponApplied?.type || null,
          coupon_discount: couponDiscount,
          items_detail: cart.map(c => ({
            title: c.title, variant: c.variantLabel, unit_price: c.price, quantity: c.quantity,
          })),
          ...(buildLinkInstallmentRule({
            maxInstallments, noInterestInstallments, interestRate, source: "pos_whatsapp_checkout",
          })),

        },
      };
      const { data: sale, error } = await supabase.from("pos_sales").insert({ ...salePayload, creation_key: creationKey.current } as any).select("id").single();
      if (error?.code === "23505" && /creation_key/.test(error.message || "")) throw new Error("Este link já foi gerado. Feche e abra de novo para criar outro.");
      if (error || !sale) throw new Error(error?.message || "Erro ao criar venda");
      creationKey.current = crypto.randomUUID();

      const saleItems = cart.map(c => ({
        sale_id: sale.id, sku: c.sku || null, product_name: c.title,
        variant_name: c.variantLabel || null, unit_price: c.price,
        quantity: c.quantity, total_price: c.price * c.quantity,
      }));
      await supabase.from("pos_sale_items").insert(saleItems as any);

      let finalTotal = Math.max(0, cartSubtotal - baseDiscount) + shippingAmount;
      if (selCashback || selVoucher) {
        try {
          if (selCashback) finalTotal = (await setSaleCashback(sale.id, selCashback.id)).total;
          if (selVoucher) finalTotal = (await setTargetVoucher({ saleId: sale.id }, selVoucher.id)).total;
        } catch (e: any) {
          await supabase.from("pos_sales").update({ status: "cancelled", cashback_id: null, cashback_amount: 0, voucher_id: null, voucher_amount: 0 } as any).eq("id", sale.id);
          throw new Error(`Não foi possível abater: ${e?.message || "erro"}. Nenhum link foi criado.`);
        }
      }
      setServerTotal(finalTotal);

      if (splitParts.length > 0) {
        const { data: splitData, error: splitError } = await supabase.functions.invoke("split-payment", {
          body: { action: "setup", saleId: sale.id, total: finalTotal, parts: splitParts },
        });
        if (splitError || splitData?.error) throw new Error(splitData?.error || splitError?.message || "Erro ao salvar divisão do pagamento");
      }


      const link = `https://checkout.bananacalcados.com.br/checkout-loja/${storeId}/${sale.id}`;
      setGeneratedLink(link);

      // Add to awaiting payment (scoped to store + instance for the tabs bar)
      await supabase.from("chat_awaiting_payment").upsert({
        phone,
        sale_id: sale.id,
        type: 'checkout',
        store_id: storeId,
        whatsapp_number_id: selectedNumberId,
      } as any, { onConflict: 'phone' });

      // Create follow-up timer (first reminder in 30 min)
      const nextReminder = new Date();
      nextReminder.setMinutes(nextReminder.getMinutes() + 30);
      await supabase.from("chat_payment_followups").insert({
        phone,
        sale_id: sale.id,
        type: 'checkout',
        next_reminder_at: nextReminder.toISOString(),
        whatsapp_number_id: sendVia === "meta" ? selectedNumberId : null,
      } as any);

      toast.success("Link gerado!");
    } catch (e: any) {
      toast.error(e.message || "Erro ao gerar link");
    } finally {
      setGenerating(false);
    }
  };


  const handleSendLink = async () => {
    if (!generatedLink) return;
    setSending(true);
    try {
      const message = `Olá${customerName ? ` ${customerName.split(' ')[0]}` : ''}! 🛍️\n\nSeu link de compra está pronto:\n${generatedLink}${splitDesc ? `\n\n${splitDesc}` : ""}\n\nÉ só clicar, conferir e finalizar! 😊`;
      const messageId = await posSendText({ provider: sendVia, phone, message, numberId: selectedNumberId });
      await supabase.from("whatsapp_messages").insert({
        phone, message, direction: "outgoing", status: "sent",
        message_id: messageId,
        whatsapp_number_id: selectedNumberId || null,
      });
      toast.success("Link enviado!");
      onOpenChange(false);
      setCart([]);
      setGeneratedLink("");
      setSplitDesc("");
      setSplitParts([]);
      setDiscountValue("");
      setCouponApplied(null);
      setCouponCode("");
      setSelCashback(null); setSelVoucher(null); setServerTotal(null);
      setCashbacks((l) => l.filter((c) => c.id !== selCashback?.id));
      setVouchers((l) => l.filter((v) => v.id !== selVoucher?.id));
      setShippingValue("");
      setNoInterestInstallments("");
    } catch {
      toast.error("Erro ao enviar");
    } finally {
      setSending(false);
    }
  };

  const fmt = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

  return (
    <EmbeddedDialog embedded={embedded} open={open} onOpenChange={onOpenChange}>
      <EmbeddedDialogContent embedded={embedded} className={embedded ? "h-full p-4" : "max-w-2xl max-h-[90vh] overflow-hidden flex flex-col"}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShoppingCart className="h-5 w-5 text-primary" />
            Gerar Link de Checkout
          </DialogTitle>
        </DialogHeader>

        <PurchaseBanBanner ban={purchaseBan.ban}/>
        {generatedLink ? (
          <div className="space-y-4 p-4">
            <div className="p-4 bg-emerald-50 dark:bg-emerald-950/30 rounded-lg border border-emerald-200 dark:border-emerald-800 text-center space-y-3">
              <Check className="h-10 w-10 text-emerald-500 mx-auto" />
              <p className="font-bold text-lg">Link Gerado!</p>
              <p className="text-sm font-bold">{fmt(orderTotal)}</p>
              <div className="bg-white dark:bg-background p-3 rounded text-xs font-mono break-all border">{generatedLink}</div>
              <SplitPaymentSetupButton saleId={generatedLink.split("/").pop()} total={orderTotal} onChange={setSplitDesc} />
              <div className="flex gap-2">
                <Button variant="outline" className="flex-1" onClick={async () => {
                  await navigator.clipboard.writeText(generatedLink);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }}>
                  {copied ? <Check className="h-4 w-4 mr-1" /> : <Copy className="h-4 w-4 mr-1" />}
                  {copied ? "Copiado!" : "Copiar"}
                </Button>
                <Button className="flex-1 bg-[#00a884] hover:bg-[#008c6f]" onClick={handleSendLink} disabled={sending}>
                  {sending ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Send className="h-4 w-4 mr-1" />}
                  Enviar via WhatsApp
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-col flex-1 overflow-hidden gap-3">
            {/* Search */}
            <div className="relative px-1">
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input placeholder="Buscar produto..." value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} className="pl-9 h-9" />
            </div>

            <div className={embedded ? "flex flex-1 flex-col overflow-y-auto gap-3 min-h-0" : "flex flex-1 overflow-hidden gap-3 min-h-0"}>
              {/* Product List */}
              <ScrollArea className={embedded ? "h-[260px] shrink-0 border rounded-lg" : "flex-1 border rounded-lg"}>
                <div className="p-2 space-y-1">
                  {loading ? (
                    <div className="text-center py-8"><Loader2 className="h-5 w-5 animate-spin mx-auto" /></div>
                  ) : products.length === 0 ? (
                    <p className="text-center text-sm text-muted-foreground py-4">Nenhum produto</p>
                  ) : products.map(item => {
                    const photo = photoFor(item);
                    return (
                    <div key={item.id} className="flex items-center gap-2 p-2 rounded hover:bg-muted/50 cursor-pointer" onClick={() => addToCart(item)}>
                      {photo && <ItemPhotoThumb photo={photo} size={40} alt={item.title} />}
                      <div className="flex-1 min-w-0">
                        <p className="break-words text-sm font-semibold leading-snug">{item.title}</p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {[item.variantLabel, item.size ? `Numeração ${item.size}` : "", typeof item.stock === "number" ? (item.stock > 0 ? `${item.stock} em estoque` : "sem estoque") : ""].filter(Boolean).join(" · ")}
                        </p>
                      </div>
                      <span className="text-xs font-bold text-primary shrink-0">{fmt(item.price)}</span>
                      <Plus className="h-4 w-4 text-muted-foreground shrink-0" />
                    </div>
                    );
                  })}
                </div>
              </ScrollArea>

              {/* Cart */}
              <div className={embedded ? "w-full border rounded-lg p-3 flex flex-col gap-2 shrink-0" : "w-[280px] border rounded-lg p-3 flex flex-col gap-2 shrink-0"}>
                <h4 className="text-xs font-bold uppercase text-muted-foreground flex items-center gap-1">
                  <ShoppingCart className="h-3 w-3" /> Carrinho ({cart.reduce((s, c) => s + c.quantity, 0)})
                </h4>
                <ScrollArea className={embedded ? "max-h-[220px]" : "flex-1 min-h-0"}>
                  <div className="space-y-2">
                    {cart.map(item => {
                      const photo = photoFor(item);
                      return (
                      <div key={item.id} className="p-2 bg-muted/30 rounded space-y-2">
                        <div className="flex items-start gap-2">
                          <div className="h-14 w-14 shrink-0 overflow-hidden rounded-md border bg-background flex items-center justify-center">
                            {photo ? (
                              <ItemPhotoThumb photo={photo} size={56} alt={item.title} />
                            ) : (
                              <ShoppingCart className="h-5 w-5 text-muted-foreground" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-start justify-between">
                              <p className="break-words pr-2 text-xs font-semibold leading-snug flex-1">{item.title}</p>
                              <button onClick={() => removeFromCart(item.id)} aria-label={`Remover ${item.title}`}><X className="h-3 w-3 text-destructive" /></button>
                            </div>
                            {(item.variantLabel || item.size) && <p className="mt-0.5 text-[10px] text-muted-foreground">{[item.variantLabel, item.size ? `Numeração ${item.size}` : ""].filter(Boolean).join(" · ")}</p>}
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <Label htmlFor={`checkout-price-${item.id}`} className="text-[10px] text-muted-foreground">Preço unitário</Label>
                          <div className="relative">
                            <span className="absolute left-2 top-1/2 -translate-y-1/2 text-[10px] text-muted-foreground">R$</span>
                            <Input
                              id={`checkout-price-${item.id}`}
                              value={item.priceText ?? item.price.toFixed(2).replace(".", ",")}
                              onChange={(e) => updatePrice(item.id, e.target.value)}
                              inputMode="decimal"
                              className="h-7 w-24 pl-7 pr-2 text-right text-xs font-bold"
                            />
                          </div>
                        </div>
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-1">
                            <button onClick={() => updateQty(item.id, -1)} className="h-5 w-5 rounded bg-muted flex items-center justify-center"><Minus className="h-3 w-3" /></button>
                            <span className="text-xs w-6 text-center">{item.quantity}</span>
                            <button onClick={() => updateQty(item.id, 1)} className="h-5 w-5 rounded bg-muted flex items-center justify-center"><Plus className="h-3 w-3" /></button>
                          </div>
                          <span className="text-xs font-bold">{fmt(item.price * item.quantity)}</span>
                        </div>
                      </div>
                      );
                    })}
                  </div>
                </ScrollArea>

                {/* Coupon */}
                <div className="border-t pt-2 space-y-1">
                  <Label className="text-[10px]">Cupom (INDICA / Cashback / Voucher de troca)</Label>
                  {couponApplied ? (
                    <div className="flex items-center justify-between gap-1 px-2 py-1 rounded bg-emerald-500/10 border border-emerald-500/30">
                      <div className="min-w-0">
                        <p className="text-[10px] font-bold text-emerald-600 truncate">{couponApplied.code}</p>
                        <p className="text-[9px] text-muted-foreground truncate">-{fmt(couponApplied.discount)} · {couponApplied.label}</p>
                      </div>
                      <button onClick={() => { setCouponApplied(null); setCouponCode(""); }} className="text-destructive shrink-0"><X className="h-3 w-3" /></button>
                    </div>
                  ) : (
                    <div className="flex gap-1">
                      <Input value={couponCode} onChange={(e) => setCouponCode(e.target.value.toUpperCase())} placeholder="INDICA-XXXX" className="h-7 text-xs uppercase" />
                      <Button size="sm" variant="secondary" className="h-7 px-2 text-[10px]" onClick={handleApplyCoupon} disabled={validatingCoupon || !couponCode.trim()}>
                        {validatingCoupon ? <Loader2 className="h-3 w-3 animate-spin" /> : "Aplicar"}
                      </Button>
                    </div>
                  )}
                </div>

                {(cashbacks.length > 0 || vouchers.length > 0) && (
                  <div className="space-y-2">
                    {cashbacks.map((cb) => {
                      const on = selCashback?.id === cb.id;
                      const reach = cashbackReachesMin(productsBase, cb.min_purchase);
                      return (
                        <div key={cb.id} className="rounded-lg border-2 border-cashback bg-cashback p-2.5 text-cashback-foreground">
                          <p className="text-xs font-extrabold">💰 Cashback da live</p>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xl font-black">{fmt(cb.cashback_amount)}</span>
                            <span className="rounded bg-background px-1.5 py-0.5 font-mono text-xs font-bold text-foreground">{cb.coupon_code}</span>
                          </div>
                          <p className="text-[11px] font-semibold">Mín. {fmt(cb.min_purchase)} · até {new Date(cb.expires_at).toLocaleDateString("pt-BR")} · fora de promoção</p>
                          {!reach && !on && <p className="text-[11px] font-bold">Carrinho abaixo do mínimo</p>}
                          {on && !cashbackOk && <p className="text-[11px] font-bold">Carrinho abaixo do mínimo — não será abatido</p>}
                          <Button size="sm" variant={on ? "outline" : "secondary"} className="mt-1 h-7 w-full text-xs font-bold text-foreground" disabled={!on && (!reach || (!!selCashback && !on))}
                            onClick={() => setSelCashback(on ? null : cb)}>{on ? `Abatendo ${fmt(cashbackAmount)} · remover` : "Abater neste carrinho"}</Button>
                        </div>
                      );
                    })}
                    {vouchers.map((v) => {
                      const on = selVoucher?.id === v.id;
                      return (
                        <div key={v.id} className="rounded-lg border-2 border-accent bg-accent p-2.5 text-accent-foreground">
                          <p className="text-xs font-extrabold">🎟️ Voucher de troca</p>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xl font-black">{fmt(v.saldo)}</span>
                            <span className="rounded bg-background px-1.5 py-0.5 font-mono text-xs font-bold text-foreground">{v.codigo}</span>
                          </div>
                          <p className="text-[11px] font-semibold">{v.validade ? `até ${new Date(`${v.validade}T12:00:00`).toLocaleDateString("pt-BR")}` : "sem validade"} · uso único</p>
                          <Button size="sm" variant={on ? "outline" : "secondary"} className="mt-1 h-7 w-full text-xs font-bold text-foreground" disabled={!!selVoucher && !on}
                            onClick={() => setSelVoucher(on ? null : v)}>{on ? `Abatendo ${fmt(voucherAmount)} · remover` : "Abater neste carrinho"}</Button>
                        </div>
                      );
                    })}
                    <p className="text-[10px] text-muted-foreground">Fica reservado ao gerar o link e só é usado quando a cliente paga.</p>
                  </div>
                )}

                {/* Discount & Shipping */}
                <div className="space-y-4 border-t pt-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="min-w-0">
                      <Label className="text-base font-bold">Desconto</Label>
                      <div className="flex gap-1 mt-1">
                        <Input
                          value={discountValue}
                          onChange={(e) => setDiscountValue(e.target.value.replace(/[^\d.,]/g, ""))}
                          placeholder="0"
                          className="h-12 text-lg font-bold flex-1 min-w-0"
                          inputMode="decimal"
                        />
                        <button onClick={() => setDiscountType(discountType === "fixed" ? "percent" : "fixed")} className="h-12 px-3 rounded bg-muted text-base font-bold shrink-0">
                          {discountType === "fixed" ? "R$" : "%"}
                        </button>
                      </div>
                    </div>
                    <div className="min-w-0">
                      <Label className="text-base font-bold">Frete</Label>
                      <div className="flex items-center gap-2 mt-1">
                        <Input
                          value={shippingValue}
                          onChange={(e) => setShippingValue(e.target.value.replace(/[^\d.,]/g, ""))}
                          placeholder="0"
                          className="h-12 text-lg font-bold flex-1 min-w-0"
                          inputMode="decimal"
                          disabled={freeShipping}
                        />
                        <div className="flex items-center gap-1.5 shrink-0">
                          <Checkbox checked={freeShipping} onCheckedChange={(v) => { setFreeShipping(!!v); if (v) setShippingValue(""); }} id="free-ship" />
                          <Label htmlFor="free-ship" className="text-xs font-bold cursor-pointer whitespace-nowrap">Frete Grátis</Label>
                        </div>
                      </div>
                    </div>
                  </div>



                  <LinkInstallmentRuleFields
                    maxInstallments={maxInstallments} setMaxInstallments={setMaxInstallments}
                    noInterestInstallments={noInterestInstallments} setNoInterestInstallments={setNoInterestInstallments}
                    interestRate={interestRate} setInterestRate={setInterestRate}
                  />

                  <SplitPaymentSetupButton
                    total={orderTotal}
                    maxInstallments={Math.min(Number(maxInstallments) || 6, 12)}
                    onPartsChange={setSplitParts}
                    onChange={setSplitDesc}
                  />



                {/* Totals */}
                <div className="border-t pt-2 space-y-1">
                  <div className="flex justify-between text-xs">
                    <span>Subtotal</span><span>{fmt(cartSubtotal)}</span>
                  </div>
                  {discountAmount > 0 && (
                    <div className="flex justify-between text-xs text-destructive">
                      <span>Desconto</span><span>-{fmt(discountAmount)}</span>
                    </div>
                  )}
                   {freeShipping ? (
                     <div className="flex justify-between text-xs">
                       <span>Frete</span><span className="text-green-600 font-medium">GRÁTIS ✅</span>
                     </div>
                   ) : shippingAmount > 0 ? (
                     <div className="flex justify-between text-xs">
                       <span>Frete</span><span>{fmt(shippingAmount)}</span>
                     </div>
                   ) : null}
                  <div className="flex justify-between text-sm font-bold">
                    <span>Total</span><span className="text-primary">{fmt(orderTotal)}</span>
                  </div>
                </div>
                </div>

                <Button onClick={handleGenerate} disabled={generating || cart.length === 0 || purchaseBan.isLoading || purchaseBan.isError || Boolean(purchaseBan.ban)} className="w-full h-9 text-sm bg-[#00a884] hover:bg-[#008c6f]">
                  {generating ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Link2 className="h-4 w-4 mr-1" />}
                  Gerar Link
                </Button>
              </div>
            </div>
          </div>
        )}
      </EmbeddedDialogContent>
    </EmbeddedDialog>
  );
}
