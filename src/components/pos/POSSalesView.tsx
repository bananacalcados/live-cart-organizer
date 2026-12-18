import { resolvePosNewCode } from "@/lib/posStockCode";
import { usePurchaseBan } from '@/hooks/usePurchaseBan';
import { PurchaseBanBanner } from '@/components/chat/PurchaseBanControls';
import { useState, useEffect, useCallback, useRef } from "react";
import {
  ScanBarcode, Search, Plus, Minus, Trash2, User, CreditCard,
  Receipt, Printer, Camera, ShoppingCart, Package, Check,
  QrCode, Banknote, FileText, ChevronRight, Loader2, Users,
  Lock, MessageSquare, RotateCcw, Phone, Bell, Tag, Star, Gift, AlertTriangle, Truck
} from "lucide-react";
import { CancelFiscalDocDialog } from "@/components/fiscal/CancelFiscalDocDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { POSCustomerForm } from "./POSCustomerForm";
import { POSBarcodeScanner } from "./POSBarcodeScanner";
import { POSSellerGate } from "./POSSellerGate";
import { SellerTaskReminderPopup } from "./SellerTaskReminderPopup";
import { isVirtualSeller } from "@/lib/pos/virtualSellers";
import { SiteExchangePicker, SiteExchangeResult } from "./SiteExchangePicker";
import { NewExchangePicker } from "./NewExchangePicker";
import { PresentialExchangePicker } from "./PresentialExchangePicker";
import { FinalizeExchangePicker } from "./FinalizeExchangePicker";
import { ExchangeSearchList } from "./ExchangeSearchList";
import { ExchangeArrivedQueue } from "./ExchangeArrivedQueue";
import { loadArrivedCount } from "@/lib/pos/reverseArrival";
import { ConditionalFinalizePicker, ConditionalPickResult } from "./ConditionalFinalizePicker";
import { printConditionalReceipt } from "@/lib/pos/conditionalReceipt";

import { POSPrizeWheel } from "./POSPrizeWheel";
import { POSLoyaltyScreen } from "./POSLoyaltyScreen";
import { POSSlotMachine } from "./POSSlotMachine";
import { POSGiftBox } from "./POSGiftBox";
import { POSCrossSellSuggestions } from "./POSCrossSellSuggestions";
import { POSOrderVerification } from "./POSOrderVerification";
import { POSReceiptUpload } from "./POSReceiptUpload";
import { supabase } from "@/integrations/supabase/client";
import { useWaMessageBroadcast } from "@/hooks/useWaMessageBroadcast";
import { toast } from "sonner";
import { POSCrediarioSchedule, buildSchedule, type CrediarioInstallment } from "./POSCrediarioSchedule";
import { openFiscalDocument } from "@/lib/openFiscalDocument";
import { useItemPhotos } from "@/hooks/useItemPhotos";
import { itemPhotoKey } from "@/lib/pos/itemPhotoCache";
import { ItemPhotoThumb } from "@/components/pos/ItemPhotoThumb";
import { searchUnifiedCustomers, materializePosCustomer } from "@/lib/posCustomerResolve";
import { fetchProviders, createDeliveryCost, storeNameToSource, ServiceProvider, ProviderType } from "@/lib/deliveryProviders";

interface CartItem {
  id: string;
  tiny_id?: number;
  sku: string;
  name: string;
  variant: string;
  size?: string;
  category?: string;
  price: number;
  quantity: number;
  barcode: string;
  stock?: number;
  // Conferência inline (após bipar)
  feetChecked?: boolean;
  defectChecked?: boolean;
  defectNote?: string;
}

type SaleType = 'physical' | 'online' | 'conditional';
type ConditionalStage = 'new' | 'finalize';

interface PaymentMethod {
  id: string;
  name: string;
}

interface Seller {
  id: string;
  name: string;
  tiny_seller_id?: string;
}

type SaleStep = "scan" | "customer" | "verify" | "payment" | "invoice";

interface Props {
  storeId: string;
  sellerId?: string;
  preloadedSellers?: Seller[];
  sellersPreloaded?: boolean;
  onNavigateToWhatsApp?: (filter?: "unanswered" | "new") => void;
  onCloseSalesView?: () => void;
}

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;




export function POSSalesView({ storeId, sellerId, preloadedSellers, sellersPreloaded, onNavigateToWhatsApp, onCloseSalesView }: Props) {
  const [cart, setCart] = useState<CartItem[]>([]);
  // Tipo de venda (Presencial=NFC-e, Online=NF-e + Envios)
  const [saleType, setSaleType] = useState<SaleType | null>(null);
  const [showSaleTypeModal, setShowSaleTypeModal] = useState(false);
  // Troca do Site: pedido do site puxado para virar venda da vendedora
  const [showSiteExchange, setShowSiteExchange] = useState(false);
  const [siteExchange, setSiteExchange] = useState<SiteExchangeResult | null>(null);
  // Trocas/Devolução: submenu de entrada (Troca do Site pré-faturamento / Nova / Finalizar)
  const [showExchangeMenu, setShowExchangeMenu] = useState(false);
  const [showNewExchange, setShowNewExchange] = useState(false);
  const [showPresentialExchange, setShowPresentialExchange] = useState(false);
  const [showExchangeTypePicker, setShowExchangeTypePicker] = useState(false);
  const [showFinalizeExchange, setShowFinalizeExchange] = useState(false);
  const [showExchangeSearch, setShowExchangeSearch] = useState(false);
  // Fila "Chegaram e não foram finalizadas" (reversa entregue, troca/devolução aberta)
  const [showArrivedQueue, setShowArrivedQueue] = useState(false);
  const [finalizeArrivedSale, setFinalizeArrivedSale] = useState<string | null>(null);
  const [arrivedCount, setArrivedCount] = useState<number | null>(null);
  useEffect(() => {
    if (!showExchangeMenu) return;
    let alive = true;
    loadArrivedCount().then((n) => { if (alive) setArrivedCount((cur) => cur === n ? cur : n); }).catch(() => { if (alive) setArrivedCount(null); });
    return () => { alive = false; };
  }, [showExchangeMenu]);
  // Condicional: pedido enviado ao cliente para experimentar (2 etapas)
  const [conditionalStage, setConditionalStage] = useState<ConditionalStage | null>(null);
  const [showConditionalMenu, setShowConditionalMenu] = useState(false);
  const [showConditionalPicker, setShowConditionalPicker] = useState(false);
  const [conditionalSaleId, setConditionalSaleId] = useState<string | null>(null);
  const [conditionalOriginalItems, setConditionalOriginalItems] = useState<
    Array<{ sku: string; barcode: string; name: string; variant: string; quantity: number; unit_price: number }>
  >([]);
  // Lock pra evitar bip duplicado
  const lastScanRef = useRef<{ q: string; t: number }>({ q: "", t: 0 });
  const [barcodeInput, setBarcodeInput] = useState("");
  const [step, setStep] = useState<SaleStep>("scan");
  const [showCamera, setShowCamera] = useState(false);
  const [selectedPayment, setSelectedPayment] = useState("");
  const [multiPayments, setMultiPayments] = useState<{ method_id: string; method_name: string; amount: number }[]>([]);
  const [useMultiPayment, setUseMultiPayment] = useState(false);
  const [multiPaymentMethodId, setMultiPaymentMethodId] = useState("");
  const [multiPaymentAmount, setMultiPaymentAmount] = useState("");
  const [showCustomerForm, setShowCustomerForm] = useState(false);
  const [selectedCustomer, setSelectedCustomer] = useState<{ id: string; name: string; cpf?: string; email?: string; whatsapp?: string; address?: string; cep?: string; city?: string; state?: string; age_range?: string; preferred_style?: string; shoe_size?: string; gender?: string; neighborhood?: string; address_number?: string; complement?: string } | null>(null);
  const purchaseBan = usePurchaseBan({ pos_customer_id: selectedCustomer?.id, phone: selectedCustomer?.whatsapp, cpf: selectedCustomer?.cpf }, Boolean(selectedCustomer));
  const [customerCashback, setCustomerCashback] = useState<{ code: string; amount: number; type: string; min_purchase: number; expiry_date: string } | null>(null);
  const [customerPrizes, setCustomerPrizes] = useState<{ id: string; prize_label: string; coupon_code: string; prize_type: string; prize_value: number; expires_at: string }[]>([]);
  const [wheelSegments, setWheelSegments] = useState<any[]>([]);
  const [showWheel, setShowWheel] = useState(false);
  // Loyalty points
  const [loyaltyConfig, setLoyaltyConfig] = useState<{ is_enabled: boolean; points_per_real: number; points_expiry_days: number; wheel_enabled: boolean } | null>(null);
  const [loyaltyTiers, setLoyaltyTiers] = useState<any[]>([]);
  const [showLoyaltyScreen, setShowLoyaltyScreen] = useState(false);
  const [earnedPoints, setEarnedPoints] = useState(0);
  const [loyaltyTotalPoints, setLoyaltyTotalPoints] = useState(0);
  const [wonPrize, setWonPrize] = useState<any>(null);
  const [wonCouponCode, setWonCouponCode] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<CartItem[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);
  const [loadingPayments, setLoadingPayments] = useState(false);
  const [crediarioGateways, setCrediarioGateways] = useState<{ id: string; name: string }[]>([]);
  const [selectedCrediarioGateway, setSelectedCrediarioGateway] = useState<string>("");
  const [crediarioSchedule, setCrediarioSchedule] = useState<CrediarioInstallment[]>([]);
  const [multiCrediarioInstallments, setMultiCrediarioInstallments] = useState<number>(1);
  const [sellers, setSellers] = useState<Seller[]>([]);
  const [selectedSeller, setSelectedSeller] = useState<string>("");
  const [showTaskPopup, setShowTaskPopup] = useState(false);

  const [loadingSellers, setLoadingSellers] = useState(false);
  const [finalizingSale, setFinalizingSale] = useState(false);
  const [saleResult, setSaleResult] = useState<{ tiny_order_id?: string; tiny_order_number?: string; sale_id?: string } | null>(null);
  const [emittingNfce, setEmittingNfce] = useState(false);
  const [printingCarne, setPrintingCarne] = useState(false);
  const [nfceResult, setNfceResult] = useState<any>(null);
  const [fiscalDoc, setFiscalDoc] = useState<any>(null);
  const [cancelNfceOpen, setCancelNfceOpen] = useState(false);
  const [customerSearch, setCustomerSearch] = useState("");
  const [customerResults, setCustomerResults] = useState<any[]>([]);
  const [rfmMatches, setRfmMatches] = useState<any[]>([]);
  const [searchingCustomer, setSearchingCustomer] = useState(false);
  const [installments, setInstallments] = useState("1");
  const [multiInstallments, setMultiInstallments] = useState("1");
  const [cashReceived, setCashReceived] = useState("");
  const [discount, setDiscount] = useState("");
  const [discountType, setDiscountType] = useState<"value" | "percent">("value");
  const [couponCode, setCouponCode] = useState("");
  const [couponApplied, setCouponApplied] = useState<{ code: string; discount: number; label: string; type: string } | null>(null);
  const [validatingCoupon, setValidatingCoupon] = useState(false);
  const [receiptDone, setReceiptDone] = useState(false);
  const [currentRegisterId, setCurrentRegisterId] = useState<string | null>(null);

  // Vale-troca (voucher) redemption when payment method = Vale-troca
  const [voucherCodeInput, setVoucherCodeInput] = useState("");
  const [voucherLoading, setVoucherLoading] = useState(false);
  const [voucherApplied, setVoucherApplied] = useState<{ id: string; codigo: string; saldo: number } | null>(null);

  // Custo de entrega (mototaxista/transportadora) — fica "a pagar" e aparece no Caixa da Loja
  const [storeName, setStoreName] = useState<string>("");
  const [deliveryEnabled, setDeliveryEnabled] = useState(false);
  const [deliveryProviders, setDeliveryProviders] = useState<ServiceProvider[]>([]);
  const [deliveryType, setDeliveryType] = useState<ProviderType>("mototaxi");
  const [deliveryProviderId, setDeliveryProviderId] = useState("");
  const [deliveryAmount, setDeliveryAmount] = useState("");

  // Cash register gate
  const [hasOpenRegister, setHasOpenRegister] = useState<boolean | null>(null);
  const [checkingRegister, setCheckingRegister] = useState(true);

  // Notification counters
  const [unreadWhatsApp, setUnreadWhatsApp] = useState(0);
  const [newWhatsApp, setNewWhatsApp] = useState(0);
  const [unreadTeamChat, setUnreadTeamChat] = useState(0);
  const [pendingReturns, setPendingReturns] = useState(0);

  const subtotal = cart.reduce((s, item) => s + item.price * item.quantity, 0);
  const totalItems = cart.reduce((s, item) => s + item.quantity, 0);
  const cartPhotos = useItemPhotos(cart.map(itemPhotoKey));
  const parsedDiscount = parseFloat((discount || "0").replace(',', '.')) || 0;
  const discountValue = discountType === "percent"
    ? subtotal * (parsedDiscount / 100)
    : parsedDiscount;
  const couponDiscount = couponApplied ? Math.min(subtotal, couponApplied.discount) : 0;
  const totalDiscount = Math.min(subtotal, discountValue + couponDiscount);
  const totalWithDiscount = Math.max(0, subtotal - totalDiscount);

  const handleApplyCoupon = async () => {
    const code = couponCode.trim().toUpperCase();
    if (!code) return;
    setValidatingCoupon(true);
    try {
      const { data, error } = await supabase.functions.invoke("pos-validate-coupon", {
        body: { coupon_code: code, subtotal },
      });
      if (error) throw error;
      if (!data?.valid) { toast.error(data?.error || "Cupom inválido"); return; }
      setCouponApplied({ code: data.coupon_code, discount: data.discount, label: data.label, type: data.type });
      toast.success(`Cupom: -R$ ${Number(data.discount).toFixed(2)}`);
    } catch (e: any) {
      toast.error(e.message || "Erro ao validar cupom");
    } finally {
      setValidatingCoupon(false);
    }
  };

  // Load delivery providers + store name (for delivery cost source)
  useEffect(() => {
    fetchProviders(true).then(setDeliveryProviders).catch(() => {});
    supabase.from("pos_stores").select("name").eq("id", storeId).maybeSingle()
      .then(({ data }) => setStoreName((data as any)?.name || ""));
  }, [storeId]);

  // Check if cash register is open
  useEffect(() => {
    checkCashRegister();
  }, [storeId]);

  const checkCashRegister = async () => {
    setCheckingRegister(true);
    try {
      const { data, error } = await supabase
        .from('pos_cash_registers')
        .select('id')
        .eq('store_id', storeId)
        .eq('status', 'open')
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      setHasOpenRegister(!!data);
    } catch (e) {
      console.error(e);
      setHasOpenRegister(false);
    } finally {
      setCheckingRegister(false);
    }
  };

  // Debounce timer for Realtime notifications
  const notifDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load notification counts with Realtime + debounce
  useEffect(() => {
    if (!hasOpenRegister) return;
    loadNotifications();

    // Subscribe to whatsapp_messages changes with debounce to prevent query storms
    const debouncedLoad = () => {
      if (notifDebounceRef.current) clearTimeout(notifDebounceRef.current);
      notifDebounceRef.current = setTimeout(loadNotifications, 5000);
    };

    const channel = supabase
      .channel("pos-dashboard-realtime")
      .on("postgres_changes", { event: "*", schema: "public", table: "chat_finished_conversations" }, () => {
        debouncedLoad();
      })
      .subscribe();

    return () => {
      if (notifDebounceRef.current) clearTimeout(notifDebounceRef.current);
      supabase.removeChannel(channel);
    };
  }, [hasOpenRegister]);

  // WhatsApp messages broadcast (postgres_changes removed for CPU).
  useWaMessageBroadcast(() => {
    if (!hasOpenRegister) return;
    if (notifDebounceRef.current) clearTimeout(notifDebounceRef.current);
    notifDebounceRef.current = setTimeout(loadNotifications, 5000);
  });


  const loadNotifications = async () => {
    try {
      // Use RPC to calculate counts directly in the database (instead of fetching 72k+ rows)
      const { data, error } = await supabase.rpc('get_conversation_counts');

      if (error) {
        console.error('RPC get_conversation_counts error:', error);
        return;
      }

      if (data && data.length > 0) {
        setUnreadWhatsApp(Number(data[0].awaiting_count) || 0);
        setNewWhatsApp(Number(data[0].new_count) || 0);
      }

      // Team chat unread count from localStorage
      const storedUnread = parseInt(localStorage.getItem('team_chat_unread') || '0', 10);
      setUnreadTeamChat(storedUnread);
    } catch (e) {
      console.error('Notification load error:', e);
    }
  };

  // Use preloaded sellers if available, otherwise load from edge function
  useEffect(() => {
    // Remove vendedores virtuais (Live Shopping / Loja) — são canais de
    // atribuição, não pessoas reais que atendem no PDV.
    const onlyReal = (list: Seller[]) => list.filter((s) => !isVirtualSeller(s.name));
    if (preloadedSellers && preloadedSellers.length > 0) {
      setSellers(onlyReal(preloadedSellers));
      setLoadingSellers(false);
      return;
    }
    if (sellersPreloaded && preloadedSellers?.length === 0) {
      setSellers([]);
      setLoadingSellers(false);
      return;
    }
    if (!hasOpenRegister) return;
    // Fallback: load sellers ourselves if not preloaded
    const loadSellers = async () => {
      setLoadingSellers(true);
      try {
        const { data } = await supabase
          .from('pos_sellers')
          .select('id, name, tiny_seller_id')
          .eq('store_id', storeId)
          .eq('is_active', true)
          .order('name');
        setSellers(onlyReal((data as Seller[]) || []));
      } catch (e) {
        console.error('Error loading sellers:', e);
      } finally {
        setLoadingSellers(false);
      }
    };
    loadSellers();
  }, [storeId, hasOpenRegister, preloadedSellers, sellersPreloaded]);

  // Lembra a vendedora SEMPRE que ela ficar ativa (selecionar-se no gate ou no
  // seletor). O popup só aparece de fato se houver tarefas pendentes; quando tudo
  // estiver concluído ele fecha sozinho. Sem limite diário — lembrete constante.
  useEffect(() => {
    if (!selectedSeller) return;
    setShowTaskPopup(true);
  }, [selectedSeller]);


  const loadPaymentMethods = useCallback(async () => {
    if (paymentMethods.length > 0) return;
    setLoadingPayments(true);
    try {
      const resp = await fetch(`${SUPABASE_URL}/functions/v1/pos-tiny-payment-methods`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${SUPABASE_KEY}` },
        body: JSON.stringify({ store_id: storeId }),
      });
      const data = await resp.json();
      if (data.success && data.methods?.length > 0) {
        setPaymentMethods(data.methods);
      } else {
        // Fallback: load directly from DB cache
        const { data: cached } = await supabase
          .from('pos_payment_methods')
          .select('id, name')
          .eq('store_id', storeId)
          .eq('is_active', true)
          .order('sort_order');
        if (cached && cached.length > 0) {
          setPaymentMethods(cached);
        }
      }
    } catch (e) {
      console.error('Error loading payment methods:', e);
      // Fallback on network error too
      try {
        const { data: cached } = await supabase
          .from('pos_payment_methods')
          .select('id, name')
          .eq('store_id', storeId)
          .eq('is_active', true)
          .order('sort_order');
        if (cached && cached.length > 0) {
          setPaymentMethods(cached);
        }
      } catch {}
    } finally {
      setLoadingPayments(false);
    }
  }, [storeId, paymentMethods.length]);

  useEffect(() => {
    if (step === "payment") loadPaymentMethods();
  }, [step, loadPaymentMethods]);

  // Load crediário gateways once when entering payment step
  useEffect(() => {
    if (step !== "payment" || crediarioGateways.length > 0) return;
    supabase.from("pos_crediario_gateways")
      .select("id, name")
      .eq("is_active", true)
      .order("sort_order")
      .order("name")
      .then(({ data }) => setCrediarioGateways((data || []) as any));
  }, [step, crediarioGateways.length]);



  const updateQuantity = (id: string, delta: number) => {
    setCart(prev => prev.map(item => {
      if (item.id !== id) return item;
      const newQty = Math.max(1, item.quantity + delta);
      return { ...item, quantity: newQty };
    }));
  };

  const updatePrice = (id: string, newPrice: number) => {
    setCart(prev => prev.map(item => item.id === id ? { ...item, price: Math.max(0, newPrice) } : item));
  };

  const setItemConference = (id: string, patch: Partial<Pick<CartItem, 'feetChecked' | 'defectChecked' | 'defectNote'>>) => {
    setCart(prev => prev.map(item => item.id === id ? { ...item, ...patch } : item));
  };

  const removeItem = (id: string) => setCart(prev => prev.filter(item => item.id !== id));

  // Debounce timer ref
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Auto-search with debounce when typing
  useEffect(() => {
    if (!barcodeInput.trim() || barcodeInput.trim().length < 3) {
      setSearchResults([]);
      return;
    }
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      handleBarcodeScan(barcodeInput.trim(), true);
    }, 600);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [barcodeInput, storeId]);

  // Busca exata por EAN/SKU no estoque local (mesmo caminho do EAN bipado)
  const lookupExactCode = async (query: string, showOnly = false): Promise<boolean> => {
    const { data } = await supabase
      .from('pos_products')
      .select('*')
      .eq('store_id', storeId)
      .or(`barcode.eq.${query},sku.eq.${query}`)
      .eq('is_active', true)
      .limit(10);
    if (!data || data.length === 0) return false;
    const products = data.map(mapDbProduct);
    if (products.length === 1 && !showOnly) {
      addToCart(products[0]);
      setBarcodeInput("");
    } else {
      setSearchResults(products);
    }
    return true;
  };

  const handleBarcodeScan = async (term?: string, fromTyping = false) => {
    const query = term || barcodeInput.trim();
    if (!query) return;
    // Lock anti-duplicidade: bloqueia mesma query em < 1.2s (bip duplo do leitor)
    const now = Date.now();
    if (lastScanRef.current.q === query && now - lastScanRef.current.t < 1200) {
      return;
    }
    lastScanRef.current = { q: query, t: now };
    setSearching(true);
    setSearchResults([]);
    try {
      const isBarcode = /^\d{8,14}$/.test(query);

      if (isBarcode) {
        // Barcode: first try local DB by exact barcode OR sku
        const { data } = await supabase
          .from('pos_products')
          .select('*')
          .eq('store_id', storeId)
          .or(`barcode.eq.${query},sku.eq.${query}`)
          .eq('is_active', true)
          .limit(10);

        if (data && data.length > 0) {
          // Fonte da verdade = pos_products (cache local). NÃO consultamos mais o Tiny
          // na venda: isso evitava recriar produtos-fantasma/duplicados a cada bipada.
          const products = data.map(mapDbProduct);
          if (products.length === 1) {
            addToCart(products[0]);
            setBarcodeInput("");
          } else {
            setSearchResults(products);
          }
        } else {
          // Não está no cache local. Estoque é independente do Tiny — não buscamos lá.
          toast.error("Produto não encontrado no estoque local");
        }

      } else {
        // Text search: use unaccent RPC for accent-insensitive search
        const { data } = await supabase
          .rpc('search_products_unaccent', { search_term: query, p_store_id: storeId }) as any;

        if (data && data.length > 0) {
          setSearchResults(data.map(mapDbProduct));
        } else {
          setSearchResults([]);
          // Código novo da etiqueta (ex.: T101-37): só quando a busca atual não achou
          const r = await resolvePosNewCode(query, storeId);
          if (r.kind === 'found') {
            const ok = await lookupExactCode(r.lookup, fromTyping);
            if (!ok && !fromTyping) toast.error("Produto não encontrado no estoque local");
          } else if (r.kind === 'no_store_product' && !fromTyping) {
            toast.error(`${r.code} existe, mas não tem cadastro de estoque nesta loja`);
          }
        }
      }
    } catch (e) {
      console.error('Search error:', e);
    } finally {
      setSearching(false);
    }
  };

  const mapDbProduct = (row: any): CartItem => ({
    id: `${row.tiny_id}-${row.sku}-${row.variant}`,
    tiny_id: row.tiny_id,
    sku: row.sku || '',
    name: row.name,
    variant: row.variant || '',
    size: row.size,
    category: row.category,
    price: parseFloat(row.price || '0'),
    quantity: 1,
    barcode: row.barcode || '',
    stock: parseFloat(row.stock || '0'),
  });

  const addToCart = (product: any) => {
    const cartId = `${product.tiny_id}-${product.sku}-${product.variant}`;
    setCart(prev => {
      const existing = prev.find(item => item.id === cartId);
      if (existing) {
        return prev.map(item =>
          item.id === cartId ? { ...item, quantity: item.quantity + 1 } : item
        );
      }
      return [...prev, {
        id: cartId,
        tiny_id: product.tiny_id,
        sku: product.sku,
        name: product.name,
        variant: product.variant || '',
        size: product.size,
        category: product.category,
        price: product.price,
        quantity: 1,
        barcode: product.barcode || '',
        stock: product.stock,
        feetChecked: false,
        defectChecked: false,
      }];
    });
    setSearchResults([]);
    setBarcodeInput("");
  };

  // Aplica cashback/prêmio do cliente como cupom
  const applyCustomerBenefit = (kind: 'cashback' | 'prize', code?: string, value?: number, label?: string) => {
    if (kind === 'cashback' && customerCashback) {
      const min = customerCashback.min_purchase || 0;
      if (subtotal < min) {
        toast.error(`Compra mínima R$ ${min.toFixed(2)} para usar este cashback`);
        return;
      }
      const discountAmt = customerCashback.type === 'percent'
        ? subtotal * (customerCashback.amount / 100)
        : customerCashback.amount;
      setCouponApplied({ code: customerCashback.code, discount: Math.min(subtotal, discountAmt), label: 'Cashback', type: 'cashback' });
      toast.success(`Cashback aplicado: -R$ ${Math.min(subtotal, discountAmt).toFixed(2)}`);
    } else if (kind === 'prize' && code && value !== undefined) {
      const discountAmt = label?.includes('%') ? subtotal * (value / 100) : value;
      setCouponApplied({ code, discount: Math.min(subtotal, discountAmt), label: label || 'Prêmio', type: 'prize' });
      toast.success(`Prêmio aplicado: -R$ ${Math.min(subtotal, discountAmt).toFixed(2)}`);
    }
  };

  // Select a customer result. If it came from customer_registrations (checkout)
  // or from the unified base, materialize it into pos_customers first so it gets
  // a real id usable in the sale (dedup por CPF/telefone, sem duplicar).
  const selectCustomerResult = async (c: any) => {
    if (!c?._fromRegistration && !c?._fromUnified) {
      setSelectedCustomer(c);
      lookupCashback(c);
      return;
    }
    try {
      const materialized = await materializePosCustomer({
        name: c.name,
        cpf: c.cpf,
        email: c.email,
        whatsapp: c.whatsapp,
        cep: c.cep,
        address: c.address,
        address_number: c.address_number,
        complement: c.complement,
        neighborhood: c.neighborhood,
        city: c.city,
        state: c.state,
      });
      if (!materialized) throw new Error('Falha ao materializar cliente');
      setSelectedCustomer(materialized);
      lookupCashback(materialized);
      setCustomerResults([]);
    } catch (e) {
      console.error('selectCustomerResult error:', e);
      toast.error('Erro ao importar cliente');
    }
  };


  const searchCustomerByTerm = async () => {
    if (!customerSearch.trim()) return;
    setSearchingCustomer(true);
    setRfmMatches([]);
    try {
      const term = customerSearch.trim();
      const digits = term.replace(/\D/g, '');
      // Search POS customers
      const { data: posData } = await supabase
        .from('pos_customers')
        .select('*')
        .or(`cpf.ilike.%${term}%,name.ilike.%${term}%,whatsapp.ilike.%${term}%`)
        .limit(10);
      let results: any[] = posData || [];

      // Fallback: customers who registered via checkout live only in customer_registrations.
      // Search there (by CPF/name/whatsapp) and surface them so PDV can find them by CPF.
      if (results.length === 0) {
        const regOr: string[] = [];
        if (digits.length === 11) regOr.push(`cpf.eq.${digits}`);
        if (digits.length >= 4) regOr.push(`whatsapp.ilike.%${digits}%`);
        regOr.push(`full_name.ilike.%${term}%`);
        const { data: regData } = await supabase
          .from('customer_registrations')
          .select('full_name,cpf,email,whatsapp,cep,address,address_number,complement,neighborhood,city,state,created_at')
          .or(regOr.join(','))
          .order('created_at', { ascending: false })
          .limit(20);

        // Dedupe by CPF (keep most recent registration per CPF)
        const seen = new Set<string>();
        const mapped = (regData || [])
          .filter((r: any) => {
            const key = (r.cpf || '').replace(/\D/g, '') || (r.whatsapp || '');
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          })
          .map((r: any) => ({
            id: `reg:${(r.cpf || '').replace(/\D/g, '')}:${r.whatsapp || ''}`,
            _fromRegistration: true,
            name: r.full_name,
            cpf: (r.cpf || '').replace(/\D/g, ''),
            email: r.email,
            whatsapp: r.whatsapp,
            cep: r.cep,
            address: r.address,
            address_number: r.address_number,
            complement: r.complement,
            neighborhood: r.neighborhood,
            city: r.city,
            state: r.state,
          }));
        results = mapped;
      }

      // Complemento: base unificada (customers_unified) — garante achar QUALQUER
      // cliente independente da loja/origem. Mescla sem duplicar por CPF/telefone.
      const unified = await searchUnifiedCustomers(term, 25);
      if (unified.length > 0) {
        const keyOf = (r: any) =>
          (r.cpf || '').replace(/\D/g, '') ||
          (r.whatsapp || '').replace(/\D/g, '').slice(-8) ||
          r.id;
        const seenKeys = new Set(results.map(keyOf));
        for (const u of unified) {
          const k = keyOf(u);
          if (seenKeys.has(k)) continue;
          seenKeys.add(k);
          results.push({ ...u });
        }
      }
      setCustomerResults(results);

      // Also search zoppy_customers (RFM) by phone, cpf, name or email
      const phoneTerm = term.replace(/\D/g, '');
      const isCpf = phoneTerm.length === 11;
      const orParts: string[] = [];
      if (phoneTerm.length >= 4) orParts.push(`phone.ilike.%${phoneTerm}%`);
      if (isCpf) orParts.push(`cpf.eq.${phoneTerm}`);
      orParts.push(`first_name.ilike.%${term}%`);
      orParts.push(`last_name.ilike.%${term}%`);
      orParts.push(`email.ilike.%${term}%`);
      const { data: rfmData } = await supabase
        .from('crm_customers_v')
        .select('id, first_name, last_name, phone, cpf, email, city, state')
        .or(orParts.join(','))
        .limit(10);
      setRfmMatches(rfmData || []);
    } catch (e) {
      console.error(e);
    } finally {
      setSearchingCustomer(false);
    }
  };

  const importRfmCustomer = async (rfm: any) => {
    const name = `${rfm.first_name || ''} ${rfm.last_name || ''}`.trim();
    const phone = rfm.phone?.replace(/\D/g, '') || '';
    try {
      // Check if customer already exists by EXACT phone or CPF match (not substring)
      let existing: any = null;
      if (rfm.cpf) {
        const cpfDigits = rfm.cpf.replace(/\D/g, '');
        if (cpfDigits.length >= 11) {
          const { data } = await supabase
            .from('pos_customers')
            .select('*')
            .eq('cpf', cpfDigits)
            .maybeSingle();
          existing = data;
        }
      }
      if (!existing && phone.length >= 10) {
        // Match by full phone (last 10+ digits) to avoid false positives
        const { data } = await supabase
          .from('pos_customers')
          .select('*')
          .or(`whatsapp.eq.${phone},whatsapp.eq.55${phone},whatsapp.ilike.%${phone.slice(-10)}%`)
          .limit(5);
        // If multiple results, try to find exact name match to avoid wrong customer
        if (data && data.length === 1) {
          existing = data[0];
        } else if (data && data.length > 1) {
          // Pick the one whose name matches the RFM name best
          const rfmNameLower = name.toLowerCase();
          existing = data.find(d => d.name?.toLowerCase() === rfmNameLower) || null;
          // If no name match, don't auto-select — let user decide
        }
      }
      if (!existing && rfm.email) {
        const { data } = await supabase
          .from('pos_customers')
          .select('*')
          .ilike('email', rfm.email)
          .maybeSingle();
        existing = data;
      }

      if (existing) {
        // Update existing customer name if it's different and RFM has a better name
        if (name && existing.name !== name) {
          await supabase.from('pos_customers').update({ name } as any).eq('id', existing.id);
          existing = { ...existing, name };
        }
        toast.success("Cliente já cadastrado — selecionado automaticamente!");
        setSelectedCustomer(existing);
        lookupCashback(existing);
      } else {
        const { data, error } = await supabase
          .from('pos_customers')
          .insert({
            name: name || 'Cliente RFM',
            whatsapp: rfm.phone || null,
            email: rfm.email || null,
            city: rfm.city || null,
            state: rfm.state || null,
          } as any)
          .select()
          .single();
        if (error) throw error;
        toast.success("Cliente importado da Matriz RFM!");
        setSelectedCustomer(data);
        lookupCashback(data);
      }
      setRfmMatches([]);
      setCustomerResults([]);
    } catch (e) {
      console.error(e);
      toast.error("Erro ao importar cliente");
    }
  };

  // Lookup cashback from Zoppy AND internal cashback system + customer prizes
  const lookupCashback = async (customer: { whatsapp?: string; cpf?: string; name?: string; email?: string }) => {
    setCustomerCashback(null);
    setCustomerPrizes([]);
    const phone = customer.whatsapp?.replace(/\D/g, '');
    if (!phone) return;
    try {
      // Check all sources in parallel
      const [zoppyRes, internalRes, prizesRes] = await Promise.all([
        supabase
          .from('zoppy_customers')
          .select('coupon_code, coupon_amount, coupon_type, coupon_used, coupon_min_purchase, coupon_expiry_date')
          .ilike('phone', `%${phone.slice(-8)}%`)
          .eq('coupon_used', false)
          .not('coupon_code', 'is', null)
          .limit(1)
          .maybeSingle(),
        supabase
          .from('internal_cashback')
          .select('coupon_code, cashback_amount, min_purchase, expires_at')
          .ilike('customer_phone', `%${phone.slice(-8)}%`)
          .eq('is_used', false)
          .gte('expires_at', new Date().toISOString())
          .order('cashback_amount', { ascending: false })
          .limit(1)
          .maybeSingle(),
        supabase
          .from('customer_prizes')
          .select('id, prize_label, coupon_code, prize_type, prize_value, expires_at')
          .ilike('customer_phone', `%${phone.slice(-8)}%`)
          .eq('is_redeemed', false)
          .gte('expires_at', new Date().toISOString())
          .order('created_at', { ascending: false }) as any,
      ]);

      // Set customer prizes
      if (prizesRes.data && prizesRes.data.length > 0) {
        setCustomerPrizes(prizesRes.data);
      }

      // Prefer internal cashback (higher priority), fallback to Zoppy
      if (internalRes.data) {
        setCustomerCashback({
          code: internalRes.data.coupon_code,
          amount: internalRes.data.cashback_amount,
          type: 'fixed_cart',
          min_purchase: internalRes.data.min_purchase,
          expiry_date: internalRes.data.expires_at,
        });
      } else if (zoppyRes.data && zoppyRes.data.coupon_code) {
        const isExpired = zoppyRes.data.coupon_expiry_date && new Date(zoppyRes.data.coupon_expiry_date) < new Date();
        if (!isExpired) {
          setCustomerCashback({
            code: zoppyRes.data.coupon_code,
            amount: zoppyRes.data.coupon_amount || 0,
            type: zoppyRes.data.coupon_type || 'fixed_cart',
            min_purchase: zoppyRes.data.coupon_min_purchase || 0,
            expiry_date: zoppyRes.data.coupon_expiry_date || '',
          });
        }
      }
    } catch (e) {
      console.error('Cashback lookup error:', e);
    }
  };

  // Load wheel segments and loyalty config - GLOBAL (store_id IS NULL)
  const loadWheelSegments = async () => {
    const { data } = await supabase
      .from('prize_wheel_segments')
      .select('*')
      .eq('store_id', storeId)
      .eq('is_active', true)
      .order('sort_order') as any;
    setWheelSegments(data || []);
  };

  const loadLoyaltyConfig = async () => {
    // Try global config first (store_id IS NULL), fallback to store-specific
    let { data } = await supabase.from('loyalty_config').select('*').is('store_id', null).maybeSingle() as any;
    if (!data) {
      const res = await supabase.from('loyalty_config').select('*').eq('store_id', storeId).maybeSingle() as any;
      data = res.data;
    }
    if (data) setLoyaltyConfig(data);
    // Global tiers first, fallback to store-specific
    let { data: tiers } = await supabase.from('loyalty_prize_tiers').select('*').is('store_id', null).eq('is_active', true).order('min_points') as any;
    if (!tiers || tiers.length === 0) {
      const res = await supabase.from('loyalty_prize_tiers').select('*').eq('store_id', storeId).eq('is_active', true).order('min_points') as any;
      tiers = res.data;
    }
    setLoyaltyTiers(tiers || []);
  };

  useEffect(() => {
    if (hasOpenRegister) {
      loadWheelSegments();
      loadLoyaltyConfig();
    }
  }, [storeId, hasOpenRegister]);


  // ── CONDICIONAL ────────────────────────────────────────────────────────────
  // Valida dados obrigatórios do cliente para condicional (todos obrigatórios).
  const validateConditionalCustomer = (): string | null => {
    const c: any = selectedCustomer;
    if (!c) return "Selecione ou cadastre o cliente (dados obrigatórios no condicional).";
    const miss: string[] = [];
    if (!c.name?.trim()) miss.push("Nome");
    if (!c.cpf?.trim()) miss.push("CPF");
    if (!c.whatsapp?.trim()) miss.push("Telefone");
    if (!c.email?.trim()) miss.push("Email");
    if (!c.cep?.trim()) miss.push("CEP");
    if (!c.address?.trim()) miss.push("Endereço");
    if (!c.address_number?.trim()) miss.push("Número");
    if (!c.city?.trim()) miss.push("Cidade");
    if (!c.state?.trim()) miss.push("Estado");
    return miss.length ? `Condicional exige dados completos do cliente. Faltam: ${miss.join(", ")}` : null;
  };

  // Etapa 1: cria o condicional (baixa estoque, NÃO fatura) + imprime comprovante.
  const createConditional = async () => {
    if (cart.length === 0) { toast.error("Adicione produtos ao condicional."); return; }
    const err = validateConditionalCustomer();
    if (err) { toast.error(err); setStep("customer"); return; }
    setFinalizingSale(true);
    try {
      const { data, error } = await supabase.functions.invoke("pos-conditional-create", {
        body: {
          store_id: storeId,
          seller_id: selectedSeller || undefined,
          customer: selectedCustomer,
          items: cart.map((item) => ({
            tiny_id: item.tiny_id, sku: item.sku, name: item.name, variant: item.variant,
            size: item.size, category: item.category, price: item.price, quantity: item.quantity,
            barcode: item.barcode,
          })),
        },
      });
      if (error) throw new Error(error.message);
      if ((data as any)?.error) throw new Error((data as any).error);
      const saleId = (data as any)?.sale_id;
      setConditionalSaleId(saleId || null);
      setSaleResult({ sale_id: saleId });
      // Comprovante com assinaturas
      try {
        printConditionalReceipt({
          storeName,
          sellerName: sellers.find((s) => s.id === selectedSeller)?.name || "",
          saleId,
          items: cart.map((i) => ({ name: i.name, variant: i.variant, size: i.size, sku: i.sku, quantity: i.quantity, price: i.price })),
          customer: selectedCustomer as any,
        });
      } catch (_) { /* impressão é best-effort */ }
      setStep("invoice");
      toast.success("Condicional gerado! Estoque reservado (não entra no faturamento).");
    } catch (e: any) {
      console.error("[createConditional]", e);
      toast.error("Erro ao gerar condicional: " + (e?.message || "desconhecido"));
    } finally {
      setFinalizingSale(false);
    }
  };

  // Etapa 2: finaliza o condicional — devolve itens removidos, cobra os mantidos, fatura.
  const finalizeConditional = async () => {
    if (!conditionalSaleId) { toast.error("Condicional inválido."); return; }
    if (cart.length === 0) { toast.error("Nenhum item mantido no condicional."); return; }
    const hasMulti = useMultiPayment && multiPayments.length > 0;
    const hasSingle = !useMultiPayment && !!selectedPayment;
    if (!hasMulti && !hasSingle) {
      toast.error("Selecione uma forma de pagamento antes de finalizar o condicional.");
      setStep("payment");
      return;
    }
    if (useMultiPayment) {
      const sumMulti = multiPayments.reduce((s, p) => s + Number(p.amount || 0), 0);
      if (Math.abs(sumMulti - totalWithDiscount) > 0.01) {
        toast.error(`Soma das formas de pagamento (R$ ${sumMulti.toFixed(2)}) não bate com o total (R$ ${totalWithDiscount.toFixed(2)}).`);
        return;
      }
    }
    setFinalizingSale(true);
    try {
      let paymentMethodName = "";
      if (useMultiPayment && multiPayments.length > 0) {
        paymentMethodName = multiPayments.map((p) => `${p.method_name} (R$${p.amount.toFixed(2)})`).join(" + ");
      } else {
        paymentMethodName = paymentMethods.find((m) => m.id === selectedPayment)?.name || "";
      }

      // Itens DEVOLVIDOS = originais que NÃO ficaram no carrinho final
      const finalKeys = new Set(cart.flatMap((c) => [(c.barcode || "").trim(), (c.sku || "").trim()].filter(Boolean)));
      const returnedItems = conditionalOriginalItems
        .filter((oi) => {
          const bc = (oi.barcode || "").trim();
          const sk = (oi.sku || "").trim();
          const kept = (bc && finalKeys.has(bc)) || (sk && finalKeys.has(sk));
          return !kept;
        })
        .map((oi) => ({ sku: oi.sku || "", barcode: oi.barcode || "" }));

      const { data, error } = await supabase.functions.invoke("pos-conditional-finalize", {
        body: {
          sale_id: conditionalSaleId,
          returned_items: returnedItems,
          payment_method: paymentMethodName,
          payment_details: { link_origin: "pdv_venda", conditional: true },
          discount: totalDiscount > 0 ? totalDiscount : 0,
          cash_register_id: currentRegisterId || undefined,
          seller_id: selectedSeller || undefined,
        },
      });
      if (error) throw new Error(error.message);
      if ((data as any)?.error) throw new Error((data as any).error);
      setSaleResult({ sale_id: conditionalSaleId });
      setStep("invoice");
      toast.success("Condicional finalizado! Venda registrada no faturamento da loja e da vendedora.");
    } catch (e: any) {
      console.error("[finalizeConditional]", e);
      toast.error("Erro ao finalizar condicional: " + (e?.message || "desconhecido"));
    } finally {
      setFinalizingSale(false);
    }
  };

  // Trava síncrona: a conferência do cliente roda antes do "finalizando", e dois cliques criavam duas vendas.
  const finalizeLock = useRef(false);
  const finalizeSale = async () => {
    if (finalizeLock.current) return;
    finalizeLock.current = true;
    try { await runFinalizeSale(); } finally { finalizeLock.current = false; }
  };
  const runFinalizeSale = async () => {
    if (cart.length === 0) return;
    if (selectedCustomer) {
      const fresh = await purchaseBan.refetch();
      if (fresh.error || fresh.data?.[0]?.ban) {
        toast.error(fresh.error ? 'Não consegui conferir o cliente. A venda não foi concluída.' : `Cliente BANIDO de compras — motivo: ${fresh.data?.[0]?.ban?.reason}`);
        setStep('customer'); return;
      }
    }

    // 🚫 BLOQUEIO: não permite finalizar sem forma de pagamento
    const hasMulti = useMultiPayment && multiPayments.length > 0;
    const hasSingle = !useMultiPayment && !!selectedPayment;
    if (!hasMulti && !hasSingle) {
      toast.error("Selecione uma forma de pagamento antes de finalizar a venda.");
      setStep("payment");
      return;
    }
    if (useMultiPayment) {
      const sumMulti = multiPayments.reduce((s, p) => s + Number(p.amount || 0), 0);
      if (Math.abs(sumMulti - totalWithDiscount) > 0.01) {
        toast.error(`Soma das formas de pagamento (R$ ${sumMulti.toFixed(2)}) não bate com o total (R$ ${totalWithDiscount.toFixed(2)}).`);
        return;
      }
    }

    // 💳 Crediário: cliente vinculado + gateway obrigatório + parcelas precisam somar exatamente o valor do crediário
    if (showCrediarioPanel) {
      if (!selectedCustomer?.id) {
        toast.error("Crediário exige cliente cadastrado e vinculado ao pedido. Selecione o cliente na etapa de identificação.");
        setStep("customer");
        return;
      }
      if (!selectedCrediarioGateway) {
        toast.error("Selecione o gateway do crediário antes de finalizar.");
        setStep("payment");
        return;
      }

      if (crediarioSchedule.length > 0) {
        const sumInst = crediarioSchedule.reduce((s, r) => s + Number(r.amount || 0), 0);
        if (Math.abs(sumInst - crediarioAmount) > 0.01) {
          toast.error(`Soma das parcelas do crediário (R$ ${sumInst.toFixed(2)}) não bate com R$ ${crediarioAmount.toFixed(2)}.`);
          setStep("payment");
          return;
        }
        if (crediarioSchedule.some(r => !r.due_date)) {
          toast.error("Informe a data de vencimento de todas as parcelas do crediário.");
          setStep("payment");
          return;
        }
      }
    }

    // 🎟️ Vale-troca: exige voucher aplicado e saldo suficiente
    if (valeTrocaAmountRequired > 0) {
      if (!voucherApplied) {
        toast.error("Informe e aplique o código do Vale-troca antes de finalizar.");
        return;
      }
      if (valeTrocaAmountRequired > voucherApplied.saldo + 0.01) {
        toast.error(`Voucher ${voucherApplied.codigo} tem saldo R$ ${voucherApplied.saldo.toFixed(2)}, insuficiente para R$ ${valeTrocaAmountRequired.toFixed(2)}.`);
        return;
      }
    }

    // 👤 CLIENTE: resolve o cliente que será gravado na venda.
    // Caso o vendedor tenha digitado um nome/CPF/telefone na busca mas NÃO tenha
    // clicado no cartão do cliente (ou tenha clicado em "Trocar" e esquecido de
    // reselecionar), aproveitamos o texto digitado como fallback para nunca
    // perder a identificação do cliente. Só então, se ainda não houver cliente
    // algum, confirmamos a venda sem identificação.
    let effectiveCustomer: any = selectedCustomer || undefined;
    if (!effectiveCustomer) {
      const term = (customerSearch || '').trim();
      if (term) {
        const digits = term.replace(/\D/g, '');
        const compact = term.replace(/\s/g, '');
        const looksNumeric = digits.length >= 8 && compact.length > 0 && digits.length / compact.length > 0.6;
        if (looksNumeric) {
          effectiveCustomer = {
            name: 'Cliente',
            whatsapp: digits.length === 10 || digits.length === 11 ? term : undefined,
            cpf: digits.length === 11 ? digits : undefined,
          };
        } else {
          effectiveCustomer = { name: term };
        }
      }
    }
    if (!effectiveCustomer) {
      const proceedNoCustomer = window.confirm(
        "Esta venda será finalizada SEM cliente identificado (não aparecerá nome do cliente em Pedidos).\n\nDeseja continuar mesmo assim?\n\nClique em Cancelar para voltar e selecionar o cliente.",
      );
      if (!proceedNoCustomer) {
        setStep("customer");
        return;
      }
    }

    setFinalizingSale(true);
    try {
      let paymentMethodName = '';
      if (useMultiPayment && multiPayments.length > 0) {
        paymentMethodName = multiPayments.map(p => `${p.method_name} (R$${p.amount.toFixed(2)})`).join(' + ');
      } else {
        const selectedPaymentMethod = paymentMethods.find(m => m.id === selectedPayment);
        paymentMethodName = selectedPaymentMethod?.name || '';
      }
      const resp = await fetch(`${SUPABASE_URL}/functions/v1/pos-tiny-create-sale`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_KEY, 'Authorization': `Bearer ${SUPABASE_KEY}` },
        body: JSON.stringify({
          store_id: storeId,
          seller_id: selectedSeller || undefined,
          tiny_seller_id: sellers.find(s => s.id === selectedSeller)?.tiny_seller_id || undefined,
          customer: effectiveCustomer || undefined,
          items: cart.map(item => ({
            tiny_id: item.tiny_id,
            sku: item.sku,
            name: item.name,
            variant: item.variant,
            size: item.size,
            category: item.category,
            price: item.price,
            quantity: item.quantity,
            barcode: item.barcode,
          })),
          payment_method_id: useMultiPayment ? 'multi' : selectedPayment,
          payment_method_name: paymentMethodName,
          discount: totalDiscount > 0 ? totalDiscount : undefined,
          coupon_code: couponApplied?.code || undefined,
          coupon_type: couponApplied?.type || undefined,
        }),
      });
      const data = await resp.json();
      if (data.success) {
        // Tiny push is MANUAL ONLY now — the sale is saved locally; use the
        // "Enviar/Reenviar ao Tiny" button later if you want to push it.
        toast.success("Venda finalizada!");
        setSaleResult(data);
        setStep("invoice");

        const saleId = data?.sale_id;

        // Crediário: gateway + parcelas com datas de vencimento
        if (saleId && showCrediarioPanel) {
          try {
            const rows = crediarioSchedule.length
              ? crediarioSchedule
              : buildSchedule(crediarioAmount, crediarioCount, new Date(Date.now() + 30 * 86400000));
            const firstDue = rows.slice().sort((a, b) => a.due_date.localeCompare(b.due_date))[0]?.due_date || null;
            await supabase.from('pos_sales').update({
              crediario_gateway: selectedCrediarioGateway || null,
              crediario_due_date: firstDue,
            } as any).eq('id', saleId);

            const { error: instErr } = await supabase.rpc('generate_crediario_installments' as any, {
              p_sale_id: saleId,
              p_installments: rows,
              p_gateway: selectedCrediarioGateway || null,
            } as any);
            if (instErr) throw instErr;
          } catch (e: any) {
            console.error('[crediario installments]', e);
            toast.error('Venda salva, mas as parcelas do crediário não foram geradas: ' + (e?.message || 'erro desconhecido'));
          }
        }


        // Custo de entrega → fica "a pagar" ao entregador e aparece no Caixa da Loja
        if (saleId && deliveryEnabled && deliveryProviderId && parseFloat(deliveryAmount) > 0) {
          try {
            await createDeliveryCost({
              provider_id: deliveryProviderId,
              provider_type: deliveryType,
              amount: parseFloat(deliveryAmount),
              source: storeNameToSource(storeName),
              store_id: storeId,
              pos_sale_id: saleId,
              customer_name: selectedCustomer?.name ?? null,
            });
          } catch (e) { console.error('[delivery_cost create]', e); }
        }





        // Se for venda ONLINE: marca pos_sales pra aparecer na aba Envios
        if (saleId && saleType === 'online') {
          try {
            // Snapshot do endereço a partir do cadastro VIVO (pos_customers) — evita
            // gravar dados parciais que estavam no estado local na hora da venda.
            let custFull: any = selectedCustomer;
            if (selectedCustomer?.id) {
              const { data: live } = await supabase
                .from('pos_customers')
                .select('name, cpf, whatsapp, cep, address, address_number, complement, neighborhood, city, state')
                .eq('id', selectedCustomer.id)
                .maybeSingle();
              if (live) custFull = { ...selectedCustomer, ...live };
            }
            const shippingAddr = custFull ? {
              name: custFull.name,
              cpf: custFull.cpf,
              phone: custFull.whatsapp,
              cep: custFull.cep,
              address: custFull.address,
              number: custFull.address_number,
              complement: custFull.complement,
              neighborhood: custFull.neighborhood,
              city: custFull.city,
              state: custFull.state,
            } : null;
            await supabase.from('pos_sales').update({
              sale_type: 'online',
              expedition_status: 'pending',
              shipping_address: shippingAddr as any,
            } as any).eq('id', saleId);
          } catch (e) { console.error('[online sale_type update]', e); }
        }

        // 🔁 TROCA DO SITE: marca a venda como troca e cancela o pedido original
        if (saleId && siteExchange) {
          try {
            // Tag visível na venda + vínculo com o pedido do site
            await supabase.from('pos_sales').update({
              notes: `🔁 Troca Site ${siteExchange.shopifyOrderName || ''} · Motivo: ${siteExchange.reason}`.trim(),
              payment_details: {
                link_origin: 'pdv_venda',
                site_exchange: true,
                exchange_reason: siteExchange.reason,
                original_shopify_order_id: siteExchange.shopifyOrderId,
                original_shopify_order_name: siteExchange.shopifyOrderName,
              } as any,
            } as any).eq('id', saleId);

            // Itens que faltaram = itens originais que NÃO ficaram no carrinho final
            const finalKeys = new Set(cart.flatMap((c) => [
              (c.barcode || '').trim(), (c.sku || '').trim(),
            ].filter(Boolean)));
            const missingItems = siteExchange.originalItems
              .filter((oi) => {
                const bc = (oi.barcode || '').trim();
                const sk = (oi.sku || '').trim();
                const kept = (bc && finalKeys.has(bc)) || (sk && finalKeys.has(sk));
                return !kept;
              })
              .map((oi) => ({ sku: oi.sku || '', barcode: oi.barcode || '' }));

            const { data: exRes, error: exErr } = await supabase.functions.invoke('pos-site-exchange-finalize', {
              body: {
                new_pos_sale_id: saleId,
                original_pos_sale_id: siteExchange.originalSaleId,
                shopify_order_id: siteExchange.shopifyOrderId,
                shopify_order_name: siteExchange.shopifyOrderName,
                seller_id: selectedSeller || null,
                seller_name: sellers.find((s) => s.id === selectedSeller)?.name || null,
                store_id: storeId,
                exchange_reason: siteExchange.reason,
                original_items: siteExchange.originalItems,
                missing_items: missingItems,
              },
            });
            if (exErr) {
              toast.error('Venda salva, mas houve falha ao cancelar o pedido do site. Verifique em Trocas.');
              console.error('[site-exchange-finalize]', exErr);
            } else if (exRes?.status === 'completed_with_warnings') {
              toast.warning('Troca concluída com avisos: alguma etapa (cancelamento/estoque) precisa de conferência.');
            } else {
              toast.success('Troca do Site concluída: pedido cancelado e estoque ajustado.');
            }
          } catch (e) {
            console.error('[site-exchange]', e);
            toast.error('Venda salva, mas a troca do site não finalizou. Verifique manualmente.');
          }
        }


        // 🔥 Auto-emissão NFC-e (apenas vendas presenciais)
        try {
          if (saleId && (saleType as string) !== 'online' && (saleType as string) !== 'live') {
            const { data: cfg } = await supabase
              .from('pos_invoice_config')
              .select('auto_emit_on_sale, auto_emit_min_value, auto_emit_payment_methods')
              .eq('store_id', storeId)
              .maybeSingle();
            const minOk = !cfg?.auto_emit_min_value || totalWithDiscount >= Number(cfg.auto_emit_min_value);
            const methods = (cfg as any)?.auto_emit_payment_methods || [];
            const stripAccents = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
            const pmName = stripAccents(paymentMethodName || '');
            const methodOk = methods.length === 0 || methods.some((m: string) => pmName.includes(stripAccents(String(m))));
            if (cfg?.auto_emit_on_sale && minOk && methodOk) {
              setEmittingNfce(true);
              supabase.functions.invoke('nfce-emitir', { body: { sale_id: saleId } })
                .catch((e) => console.error('[auto nfce-emitir]', e))
                .finally(() => setEmittingNfce(false));
            }
          }
        } catch (e) { console.error('[auto-emit cfg]', e); }

        // Redeem coupon (referral or internal cashback) on successful sale
        if (couponApplied) {
          try {
            const saleId = data?.sale_id || data?.id || null;
            if (couponApplied.type === 'referral') {
              await supabase.functions.invoke('referral-validate-coupon', {
                body: { coupon_code: couponApplied.code, redeem: true, sale_id: saleId, friend_phone: selectedCustomer?.whatsapp || null },
              });
            } else if (couponApplied.type === 'cashback') {
              await supabase.from('internal_cashback')
                .update({ is_used: true, used_at: new Date().toISOString(), used_sale_id: saleId, used_channel: 'physical' } as any)
                .eq('coupon_code', couponApplied.code);
            }
          } catch (e) { console.error('coupon redeem error', e); }
        }

        // 🎟️ Vale-troca: baixa atômica e definitiva; o mesmo voucher nunca pode ser usado duas vezes.
        if (voucherApplied && valeTrocaAmountRequired > 0) {
          try {
            const { error } = await supabase.rpc('redeem_voucher_once' as any, {
              p_voucher_id: voucherApplied.id,
              p_sale_id: saleId,
            });
            if (error) throw error;
            toast.success(`Voucher ${voucherApplied.codigo} utilizado e baixado.`);
          } catch (e) {
            console.error('[vale-troca redeem]', e);
            toast.warning('Venda concluída, mas a baixa do voucher precisa ser conferida antes de qualquer novo uso.');
          }
        }


        // Update cash register with sale amounts
        try {
          const { data: openRegister } = await supabase
            .from('pos_cash_registers')
            .select('id, cash_sales, card_sales, pix_sales, other_sales')
            .eq('store_id', storeId)
            .eq('status', 'open')
            .limit(1)
            .maybeSingle();

          if (openRegister) {
            setCurrentRegisterId(openRegister.id);
            const updateFields: Record<string, number> = {};
            const classifyPayment = (name: string): string => {
              const lower = name.toLowerCase();
              if (lower.includes('dinheiro')) return 'cash_sales';
              if (lower.includes('pix')) return 'pix_sales';
              if (lower.includes('cartão') || lower.includes('cartao') || lower.includes('crédito') || lower.includes('credito') || lower.includes('débito') || lower.includes('debito')) return 'card_sales';
              return 'other_sales';
            };

            if (useMultiPayment && multiPayments.length > 0) {
              for (const p of multiPayments) {
                const field = classifyPayment(p.method_name);
                updateFields[field] = (updateFields[field] || 0) + p.amount;
              }
            } else {
              const field = classifyPayment(paymentMethodName);
              updateFields[field] = totalWithDiscount;
            }

            // Add to existing values
            const patch: Record<string, number> = {};
            for (const [field, amount] of Object.entries(updateFields)) {
              patch[field] = ((openRegister as any)[field] || 0) + amount;
            }

            await supabase
              .from('pos_cash_registers')
              .update(patch)
              .eq('id', openRegister.id);
          }
        } catch (e) {
          console.error('Cash register update error:', e);
        }

        // Award loyalty points if enabled and customer identified
        if (loyaltyConfig?.is_enabled && selectedCustomer?.whatsapp) {
          const phone = selectedCustomer.whatsapp.replace(/\D/g, '');
          const rate = Number(loyaltyConfig?.points_per_real) || 0.1;
          console.log('[Loyalty] points_per_real from config:', loyaltyConfig?.points_per_real, '→ rate:', rate, '→ total:', totalWithDiscount);
          const points = Math.floor(totalWithDiscount * rate);
          if (points > 0) {
            setEarnedPoints(points);
            setShowLoyaltyScreen(true);

            // Upsert customer points
            const { data: existing } = await supabase
              .from('customer_loyalty_points')
              .select('*')
              .eq('customer_phone', phone)
              .eq('store_id', storeId)
              .maybeSingle() as any;

            const expiresAt = new Date();
            expiresAt.setDate(expiresAt.getDate() + (loyaltyConfig.points_expiry_days || 365));

            let newTotal = points;
            if (existing) {
              newTotal = existing.total_points + points;
              setLoyaltyTotalPoints(newTotal);
              await supabase.from('customer_loyalty_points').update({
                total_points: newTotal,
                lifetime_points: existing.lifetime_points + points,
                last_earn_at: new Date().toISOString(),
                expires_at: expiresAt.toISOString(),
              } as any).eq('id', existing.id);
            } else {
              newTotal = points;
              setLoyaltyTotalPoints(newTotal);
              await supabase.from('customer_loyalty_points').insert({
                customer_phone: phone,
                customer_name: selectedCustomer.name || null,
                store_id: storeId,
                total_points: points,
                lifetime_points: points,
                expires_at: expiresAt.toISOString(),
              } as any);
            }

            // Log the transaction
            await supabase.from('loyalty_points_log').insert({
              customer_phone: phone,
              store_id: storeId,
              points,
              type: 'earn',
              sale_id: data.sale_id || null,
              description: `Venda R$ ${totalWithDiscount.toFixed(2)}`,
            } as any);

            // Check if customer earned a prize tier (but DON'T redeem automatically)
            const eligibleTier = loyaltyTiers
              .filter(t => t.is_active && newTotal >= t.min_points)
              .sort((a: any, b: any) => b.min_points - a.min_points)[0];

            if (eligibleTier) {
              setWonPrize(eligibleTier);
              // Don't auto-redeem - let the customer choose
            }
          }
        }

        // Track category/brand goal progress
        try {
          const { data: activeGoals } = await supabase
            .from('pos_goals')
            .select('*')
            .eq('store_id', storeId)
            .eq('is_active', true)
            .in('goal_type', ['category_units', 'brand_units']);

          if (activeGoals && activeGoals.length > 0) {
            for (const goal of activeGoals) {
              let matchingQty = 0;
              for (const item of cart) {
                if (goal.goal_type === 'category_units' && item.category && item.category.toLowerCase() === (goal.goal_category || '').toLowerCase()) {
                  matchingQty += item.quantity;
                } else if (goal.goal_type === 'brand_units' && (item as any).brand && (item as any).brand.toLowerCase() === (goal.goal_brand || '').toLowerCase()) {
                  matchingQty += item.quantity;
                }
              }
              if (matchingQty > 0) {
                const sellerId = selectedSeller || null;
                const { data: existing } = await supabase
                  .from('pos_goal_progress' as any)
                  .select('*')
                  .eq('goal_id', goal.id)
                  .eq('seller_id', sellerId || '00000000-0000-0000-0000-000000000000')
                  .maybeSingle();

                if (existing) {
                  await supabase.from('pos_goal_progress' as any).update({
                    current_value: (existing as any).current_value + matchingQty,
                    last_sale_id: data.sale_id || null,
                    updated_at: new Date().toISOString(),
                  }).eq('id', (existing as any).id);
                } else {
                  await supabase.from('pos_goal_progress' as any).insert({
                    goal_id: goal.id,
                    seller_id: sellerId,
                    current_value: matchingQty,
                    last_sale_id: data.sale_id || null,
                  });
                }
              }
            }
          }
        } catch (e) {
          console.error('Goal tracking error:', e);
        }
      } else {
        toast.error(data.error || "Erro ao criar venda");
      }
    } catch (e) {
      toast.error("Erro ao finalizar venda");
    } finally {
      setFinalizingSale(false);
    }
  };

  const emitNfce = async () => {
    if (!saleResult?.sale_id) return;
    setEmittingNfce(true);
    try {
      // Vendas online → emissão NF-e ocorre na aba Envios (junto do despacho)
      if ((saleType as string) === 'online' || (saleType as string) === 'live') {
        toast.info("Esta venda online será faturada com NF-e na aba Envios.");
        setEmittingNfce(false);
        return;
      }
      const { data, error } = await supabase.functions.invoke('nfce-emitir', {
        body: { sale_id: saleResult.sale_id },
      });
      if (error) {
        const { extractEdgeError } = await import('@/lib/edgeFunctionError');
        toast.error(await extractEdgeError(error, 'Erro ao emitir NFC-e'), { duration: 12000 });
        return;
      }
      if (data?.ok) {
        toast.success("NFC-e autorizada!");
      } else if (data?.contingencia) {
        toast.info("SEFAZ indisponível — NFC-e em contingência. Será reemitida automaticamente.");
      } else {
        toast.error(data?.error || data?.rejection_message || "Erro ao emitir NFC-e", { duration: 12000 });
      }
    } catch (e: any) {
      const { extractEdgeError } = await import('@/lib/edgeFunctionError');
      toast.error(await extractEdgeError(e, 'Erro ao emitir NFC-e'), { duration: 12000 });
    } finally {
      setEmittingNfce(false);
    }
  };

  // Política de trocas (CDC) — incluída em todos os cupons
  const exchangePolicyHtml = `
    <div class="policy">
      <p style="font-weight:bold; margin-bottom:4px;">POLÍTICA DE TROCAS</p>
      <p>• Produtos sem promoção: até <strong>30 dias</strong> para troca</p>
      <p>• Produtos em promoção: até <strong>7 dias</strong> para troca</p>
      <p>• Defeitos de fabricação: até <strong>90 dias</strong></p>
      <p style="margin-top:6px; font-size:10px;">Conforme o Código de Defesa do Consumidor (CDC), em compras presenciais não há direito de devolução do valor pago — apenas troca por outro produto, dentro do prazo. O direito de arrependimento (art. 49, CDC) aplica-se apenas a compras realizadas fora do estabelecimento (online/telefone).</p>
      <p style="margin-top:4px; font-size:10px;">Apresente este cupom no momento da troca.</p>
    </div>
  `;

  const printNonFiscalReceipt = () => {
    const payName = useMultiPayment
      ? multiPayments.map(p => `${p.method_name}: R$ ${p.amount.toFixed(2)}`).join('<br/>')
      : (selectedPaymentName || 'Não informado');
    const itemsHtml = cart.map(item => `
      <tr>
        <td style="padding:4px 0; vertical-align:top;">${item.quantity}x</td>
        <td style="padding:4px 8px; vertical-align:top;">${item.name}${item.variant ? ` - ${item.variant}` : ''}</td>
        <td style="padding:4px 0; text-align:right; vertical-align:top;">R$ ${(item.price * item.quantity).toFixed(2)}</td>
      </tr>
    `).join('');

    const saleTypeLabel = saleType === 'online' ? 'Online' : 'Presencial';
    const customerLabel = selectedCustomer?.name || 'Consumidor Final';
    const orderLabel = saleResult?.tiny_order_number ? `Pedido #${saleResult.tiny_order_number}` : 'Venda PDV';
    const discountLine = totalDiscount > 0
      ? `<div style="display:flex;justify-content:space-between;"><span>Desconto</span><strong>-R$ ${totalDiscount.toFixed(2)}</strong></div>`
      : '';

    const printWindow = window.open('', '_blank', 'width=420,height=760');
    if (!printWindow) {
      toast.error('Não foi possível abrir a impressão do cupom.');
      return;
    }

    printWindow.document.write(`
      <html>
        <head>
          <title>Cupom Não Fiscal</title>
          <style>
            body { font-family: Arial, sans-serif; color: #111; padding: 16px; }
            h1, h2, p { margin: 0; }
            .muted { color: #555; }
            .sep { border-top: 1px dashed #999; margin: 12px 0; }
            table { width: 100%; border-collapse: collapse; font-size: 12px; }
            .totals { font-size: 14px; }
            .policy { font-size: 11px; color: #333; margin-top: 8px; line-height: 1.4; }
            .policy p { margin: 2px 0; }
            @media print { body { padding: 0; } button { display:none; } }
          </style>
        </head>
        <body>
          <h2>Banana Calçados</h2>
          <p class="muted">Cupom Não Fiscal (Nota Simples)</p>
          <div class="sep"></div>
          <p><strong>${orderLabel}</strong></p>
          <p>Tipo: ${saleTypeLabel}</p>
          <p>Cliente: ${customerLabel}</p>
          <p>Vendedor(a): ${sellers.find(s => s.id === selectedSeller)?.name || '-'}</p>
          <p>Data: ${new Date().toLocaleString('pt-BR')}</p>
          <div class="sep"></div>
          <table>
            <tbody>${itemsHtml}</tbody>
          </table>
          <div class="sep"></div>
          <div class="totals">
            <div style="display:flex;justify-content:space-between;"><span>Subtotal</span><strong>R$ ${subtotal.toFixed(2)}</strong></div>
            ${discountLine}
            <div style="display:flex;justify-content:space-between;"><span>Total</span><strong>R$ ${totalWithDiscount.toFixed(2)}</strong></div>
          </div>
          <div class="sep"></div>
          <p><strong>Pagamento</strong></p>
          <p>${payName}</p>
          <div class="sep"></div>
          ${exchangePolicyHtml}
          <script>
            window.onload = () => { window.print(); };
          </script>
        </body>
      </html>
    `);
    printWindow.document.close();
  };

  // Cupom de Troca (gift receipt) — sem valores e sem CPF
  const printGiftReceipt = () => {
    const itemsHtml = cart.map(item => `
      <tr>
        <td style="padding:4px 0; vertical-align:top;">${item.quantity}x</td>
        <td style="padding:4px 8px; vertical-align:top;">${item.name}${item.variant ? ` - ${item.variant}` : ''}</td>
      </tr>
    `).join('');

    const customerLabel = selectedCustomer?.name || 'Consumidor Final';
    const phone = selectedCustomer?.whatsapp ? selectedCustomer.whatsapp.replace(/(\d{2})(\d{5})(\d{4})/, '($1) $2-$3') : '-';
    const orderLabel = saleResult?.tiny_order_number ? `Pedido #${saleResult.tiny_order_number}` : 'Venda PDV';
    const storeName = 'Banana Calçados';

    const printWindow = window.open('', '_blank', 'width=420,height=760');
    if (!printWindow) {
      toast.error('Não foi possível abrir a impressão do cupom.');
      return;
    }

    printWindow.document.write(`
      <html>
        <head>
          <title>Cupom de Troca</title>
          <style>
            body { font-family: Arial, sans-serif; color: #111; padding: 16px; }
            h1, h2, p { margin: 0; }
            .muted { color: #555; }
            .sep { border-top: 1px dashed #999; margin: 12px 0; }
            table { width: 100%; border-collapse: collapse; font-size: 12px; }
            .gift { text-align:center; padding: 8px; border:2px dashed #d97706; border-radius:8px; margin-bottom:12px; }
            .gift h1 { font-size: 18px; color: #d97706; }
            .policy { font-size: 11px; color: #333; margin-top: 8px; line-height: 1.4; }
            .policy p { margin: 2px 0; }
            @media print { body { padding: 0; } button { display:none; } }
          </style>
        </head>
        <body>
          <div class="gift">
            <h1>🎁 CUPOM DE TROCA</h1>
            <p class="muted" style="font-size:11px;">Apresente este cupom para trocar o produto</p>
          </div>
          <h2>${storeName}</h2>
          <div class="sep"></div>
          <p><strong>${orderLabel}</strong></p>
          <p>Loja: ${storeName}</p>
          <p>Vendedor(a): ${sellers.find(s => s.id === selectedSeller)?.name || '-'}</p>
          <p>Data: ${new Date().toLocaleDateString('pt-BR')}</p>
          <div class="sep"></div>
          <p><strong>Comprador</strong></p>
          <p>Nome: ${customerLabel}</p>
          <p>Telefone: ${phone}</p>
          <div class="sep"></div>
          <p><strong>Produto(s)</strong></p>
          <table><tbody>${itemsHtml}</tbody></table>
          <div class="sep"></div>
          ${exchangePolicyHtml}
          <p style="text-align:center; margin-top:10px; font-size:10px; color:#666;">Este cupom não exibe valores pois trata-se de presente.</p>
          <script>
            window.onload = () => { window.print(); };
          </script>
        </body>
      </html>
    `);
    printWindow.document.close();
  };


  const printFiscalReceipt = async () => {
    if (saleType === 'online') {
      toast.info('Venda online será faturada com NF-e na aba Envios.');
      return;
    }

    if (fiscalDoc?.danfe_url) {
      await openFiscalDocument(fiscalDoc.danfe_url, { autoPrint: true }).catch((e) => {
        toast.error(e?.message || 'Erro ao abrir DANFE');
      });
      return;
    }

    if (!emittingNfce) {
      await emitNfce();
      toast.info('Emissão iniciada. Assim que a NFC-e autorizar, o botão abrirá a impressão fiscal.');
    }
  };

  // Realtime: acompanha fiscal_documents da venda atual
  useEffect(() => {
    const sid = saleResult?.sale_id;
    if (!sid) { setFiscalDoc(null); return; }
    let cancelled = false;
    (async () => {
      const { data } = await supabase
        .from('fiscal_documents')
        .select('id, status, danfe_url, xml_url, qrcode_url, numero, chave_acesso, rejection_message, contingencia_motivo')
        .eq('pos_sale_id', sid)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (!cancelled && data) setFiscalDoc(data);
    })();
    const ch = supabase
      .channel(`fdoc-${sid}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'fiscal_documents', filter: `pos_sale_id=eq.${sid}` },
        (payload) => { if (!cancelled) setFiscalDoc(payload.new as any); })
      .subscribe();
    return () => { cancelled = true; supabase.removeChannel(ch); };
  }, [saleResult?.sale_id]);

  const resetSale = () => {
    setCart([]);
    setSelectedCustomer(null);
    setCustomerCashback(null);
    setCustomerPrizes([]);
    setSelectedPayment("");
    setSelectedSeller("");
    setSaleType(null);
    setShowSaleTypeModal(false);
    setSiteExchange(null);
    setShowSiteExchange(false);
    setConditionalStage(null);
    setShowConditionalMenu(false);
    setShowConditionalPicker(false);
    setConditionalSaleId(null);
    setConditionalOriginalItems([]);
    setStep("scan");
    setSaleResult(null);
    setNfceResult(null);
    setFiscalDoc(null);
    setSearchResults([]);
    setCashReceived("");
    setInstallments("1");
    setMultiPayments([]);
    setVoucherApplied(null);
    setVoucherCodeInput("");
    setUseMultiPayment(false);
    setMultiPaymentMethodId("");
    setMultiPaymentAmount("");
    setMultiInstallments("1");
    setDiscount("");
    setDiscountType("value");
    setDeliveryEnabled(false);
    setDeliveryProviderId("");
    setDeliveryAmount("");
    setDeliveryType("mototaxi");
    setShowWheel(false);
    setShowLoyaltyScreen(false);
    setReceiptDone(false);
    setCurrentRegisterId(null);
    setWonPrize(null);
    setWonCouponCode("");
    setEarnedPoints(0);
    setCouponApplied(null);
    setCouponCode("");
  };

  const isNewConditional = saleType === 'conditional' && conditionalStage === 'new';
  const isFinalizeConditional = saleType === 'conditional' && conditionalStage === 'finalize';

  const steps: { id: SaleStep; label: string; icon: typeof ScanBarcode }[] = isNewConditional
    ? [
        { id: "scan", label: "Produtos", icon: ScanBarcode },
        { id: "customer", label: "Cliente", icon: User },
        { id: "invoice", label: "Condicional", icon: Receipt },
      ]
    : [
        { id: "scan", label: "Produtos", icon: ScanBarcode },
        { id: "customer", label: "Cliente", icon: User },
        { id: "payment", label: "Pagamento", icon: CreditCard },
        { id: "invoice", label: isFinalizeConditional ? "Concluído" : "Nota Fiscal", icon: Receipt },
      ];

  const stepIndex = steps.findIndex(s => s.id === step);
  const selectedPaymentName = paymentMethods.find(m => m.id === selectedPayment)?.name || '';
  const cashChange = cashReceived ? Math.max(0, parseFloat(cashReceived) - totalWithDiscount) : 0;
  const multiPaymentsTotal = multiPayments.reduce((s, p) => s + p.amount, 0);

  // ── Vale-troca (voucher) helpers ────────────────────────────────────────────
  const isValeTrocaName = (n?: string | null) =>
    (n || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z]/g, "").includes("valetroca");
  const multiPickingValeTroca = useMultiPayment && isValeTrocaName(paymentMethods.find(m => m.id === multiPaymentMethodId)?.name);
  const multiHasValeTroca = useMultiPayment && multiPayments.some(p => isValeTrocaName(p.method_name));
  const singleIsValeTroca = !useMultiPayment && isValeTrocaName(selectedPaymentName);
  const showVoucherPanel = singleIsValeTroca || multiPickingValeTroca || multiHasValeTroca;
  const valeTrocaAmountRequired = useMultiPayment
    ? multiPayments.filter(p => isValeTrocaName(p.method_name)).reduce((s, p) => s + Number(p.amount || 0), 0)
    : (singleIsValeTroca ? totalWithDiscount : 0);

  // ── Crediário: valor e quantidade de parcelas ───────────────────────────────
  const isCrediarioName = (n?: string | null) =>
    (n || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").includes("crediario");
  const singleIsCrediario = !useMultiPayment && isCrediarioName(selectedPaymentName);
  const multiCrediarioAmount = useMultiPayment
    ? multiPayments.filter(p => isCrediarioName(p.method_name)).reduce((s, p) => s + Number(p.amount || 0), 0)
    : 0;
  const showCrediarioPanel = singleIsCrediario || multiCrediarioAmount > 0;
  const crediarioAmount = singleIsCrediario ? totalWithDiscount : multiCrediarioAmount;
  const crediarioCount = singleIsCrediario ? Number(installments || 1) : multiCrediarioInstallments;

  const applyVoucherForSale = async () => {
    const codigo = voucherCodeInput.trim();
    if (!codigo) return;
    setVoucherLoading(true);
    try {
      const { data, error } = await supabase
        .from("vouchers")
        .select("id, codigo, saldo, status, validade")
        .eq("codigo", codigo)
        .maybeSingle();
      if (error) throw error;
      if (!data) { toast.error("Voucher não encontrado"); return; }
      if ((data as any).status !== "ativo") { toast.error("Voucher não está ativo"); return; }
      const saldo = Number((data as any).saldo || 0);
      if (saldo <= 0) { toast.error("Voucher sem saldo"); return; }
      const validade = (data as any).validade ? new Date((data as any).validade) : null;
      if (validade && validade.getTime() < Date.now()) { toast.error("Voucher expirado"); return; }
      setVoucherApplied({ id: (data as any).id, codigo: (data as any).codigo, saldo });
      toast.success(`Voucher ${(data as any).codigo}: R$ ${saldo.toFixed(2)} disponível`);
    } catch (e: any) {
      console.error("[POSSalesView] applyVoucherForSale", e);
      toast.error(e?.message || "Erro ao validar voucher");
    } finally {
      setVoucherLoading(false);
    }
  };

  // Ação do botão principal (rodapé) — roteia por tipo de venda/etapa.
  const scanConferenceOk = step === "scan" ? cart.length > 0 && cart.every(i => i.feetChecked && i.defectChecked) : true;
  const primaryActionLabel = finalizingSale
    ? (isNewConditional ? "Gerando..." : "Finalizando...")
    : step === "invoice"
      ? "Nova Venda"
      : isNewConditional
        ? (step === "customer" ? "Gerar Condicional" : "Avançar")
        : isFinalizeConditional && step === "payment"
          ? "Finalizar Condicional"
          : step === "payment"
            ? "Finalizar Venda"
            : step === "scan" && !scanConferenceOk
              ? "Confira os itens para avançar"
              : "Avançar";

  const handlePrimaryAction = () => {
    if (step === "invoice") { resetSale(); return; }
    if (isNewConditional) {
      if (step === "customer") { createConditional(); return; }
      if (stepIndex < steps.length - 1) setStep(steps[stepIndex + 1].id);
      return;
    }
    if (step === "payment") {
      if (isFinalizeConditional) finalizeConditional();
      else finalizeSale();
      return;
    }
    if (step === "customer" && isFinalizeConditional) {
      // sem validação extra: cliente já veio do condicional
    }
    // Gate: conferência obrigatória (Par completo + Sem defeito) antes de sair da etapa de Produtos
    if (step === "scan" && cart.length > 0) {
      const notConferidos = cart.filter(i => !i.feetChecked || !i.defectChecked);
      if (notConferidos.length > 0) {
        toast.error(`Confirme "Par completo" e "Sem defeito" em todos os itens (${notConferidos.length} pendente${notConferidos.length > 1 ? 's' : ''}) antes de avançar.`);
        return;
      }
    }
    if (stepIndex < steps.length - 1) setStep(steps[stepIndex + 1].id);
  };



  // --- GATE: Cash register must be open ---
  if (checkingRegister) {
    return (
      <div className="flex-1 flex items-center justify-center text-pos-white/50">
        <Loader2 className="h-6 w-6 animate-spin mr-2" /> Verificando caixa...
      </div>
    );
  }

  if (!hasOpenRegister) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-center space-y-4 max-w-sm">
          <div className="h-20 w-20 mx-auto rounded-full bg-red-500/10 flex items-center justify-center">
            <Lock className="h-10 w-10 text-red-400" />
          </div>
          <h3 className="text-xl font-bold text-pos-white">Caixa Fechado</h3>
          <p className="text-pos-white/50">
            É necessário abrir o caixa antes de iniciar as vendas. Vá até a seção <strong className="text-pos-orange">Caixa</strong> para fazer a abertura.
          </p>
          <div className="flex items-center justify-center gap-2 text-xs text-pos-white/30">
            <Lock className="h-3 w-3" />
            Vendas bloqueadas até a abertura do caixa
          </div>
        </div>
      </div>
    );
  }

  // Seller gate: must select seller before proceeding
  if (!selectedSeller && sellers.length > 0 && !loadingSellers) {
    return (
      <POSSellerGate
        storeId={storeId}
        sellers={sellers}
        onSellerSelected={(id) => {
          setSelectedSeller(id);
          setShowSaleTypeModal(true);
          setShowTaskPopup(true);
        }}
        onClose={onCloseSalesView}
      />
    );
  }


  // Sale-type gate: depois de escolher vendedor, escolher Presencial / Online / Trocas Site
  if (selectedSeller && !saleType) {
    return (
      <>
        <SiteExchangePicker
          open={showSiteExchange}
          onCancel={() => setShowSiteExchange(false)}
          onConfirm={(result) => {
            // Puxa o pedido do site como venda ONLINE da vendedora
            setSiteExchange(result);
            setSaleType('online');
            setShowSiteExchange(false);
            setShowSaleTypeModal(false);
            // Prefill cliente
            setSelectedCustomer(result.customer?.name || result.customer?.id ? {
              id: result.customer.id || '',
              name: result.customer.name || '',
              cpf: result.customer.cpf,
              email: result.customer.email,
              whatsapp: result.customer.whatsapp,
              address: result.customer.address,
              address_number: result.customer.address_number,
              complement: result.customer.complement,
              neighborhood: result.customer.neighborhood,
              cep: result.customer.cep,
              city: result.customer.city,
              state: result.customer.state,
            } : null);
            // Prefill carrinho com os itens do pedido do site
            setCart(result.items.map((i) => ({
              id: i.id,
              tiny_id: i.tiny_id,
              sku: i.sku,
              name: i.name,
              variant: i.variant,
              size: i.size,
              category: i.category,
              price: i.price,
              quantity: i.quantity,
              barcode: i.barcode,
              stock: i.stock,
            })));
            setStep('scan');
            toast.success(`Pedido ${result.shopifyOrderName || ''} puxado. Troque o produto que faltou e finalize.`);
          }}
        />
        <ConditionalFinalizePicker
          open={showConditionalPicker}
          storeId={storeId}
          onCancel={() => setShowConditionalPicker(false)}
          onConfirm={(result: ConditionalPickResult) => {
            setSaleType('conditional');
            setConditionalStage('finalize');
            setConditionalSaleId(result.saleId);
            setConditionalOriginalItems(result.originalItems);
            setShowConditionalPicker(false);
            setShowConditionalMenu(false);
            setShowSaleTypeModal(false);
            setSelectedCustomer(result.customer?.name || result.customer?.id ? {
              id: result.customer.id || '',
              name: result.customer.name || '',
              cpf: result.customer.cpf,
              email: result.customer.email,
              whatsapp: result.customer.whatsapp,
              address: result.customer.address,
              address_number: result.customer.address_number,
              complement: result.customer.complement,
              neighborhood: result.customer.neighborhood,
              cep: result.customer.cep,
              city: result.customer.city,
              state: result.customer.state,
            } : null);
            setCart(result.items.map((i) => ({
              id: i.id, tiny_id: i.tiny_id, sku: i.sku, name: i.name, variant: i.variant,
              size: i.size, category: i.category, price: i.price, quantity: i.quantity,
              barcode: i.barcode, stock: i.stock,
            })));
            setStep('scan');
            toast.success('Condicional puxado. Remova os produtos DEVOLVIDOS e cobre os que ficaram.');
          }}
        />

        {/* Submenu do Condicional: Novo x Finalizar */}
        <Dialog open={showConditionalMenu} onOpenChange={(o) => { if (!o) setShowConditionalMenu(false); }}>
          <DialogContent className="bg-pos-black border-emerald-500/40 max-w-lg">
            <DialogHeader>
              <DialogTitle className="text-pos-white text-xl">📦 Condicional</DialogTitle>
            </DialogHeader>
            <div className="grid grid-cols-2 gap-3 pt-2">
              <button
                onClick={() => {
                  setSaleType('conditional');
                  setConditionalStage('new');
                  setConditionalSaleId(null);
                  setConditionalOriginalItems([]);
                  setShowConditionalMenu(false);
                  setShowSaleTypeModal(false);
                  setStep('scan');
                }}
                className="rounded-2xl border-2 border-emerald-400/40 bg-emerald-500/5 hover:bg-emerald-500/15 hover:border-emerald-400 p-5 flex flex-col items-center gap-3 transition-all"
              >
                <div className="h-14 w-14 rounded-full bg-emerald-500/20 flex items-center justify-center text-2xl">🆕</div>
                <p className="font-bold text-pos-white">Novo condicional</p>
                <p className="text-xs text-pos-white/60 text-center">Enviar produtos para o cliente experimentar</p>
              </button>
              <button
                onClick={() => { setShowConditionalMenu(false); setShowConditionalPicker(true); }}
                className="rounded-2xl border-2 border-emerald-400/40 bg-emerald-500/5 hover:bg-emerald-500/15 hover:border-emerald-400 p-5 flex flex-col items-center gap-3 transition-all"
              >
                <div className="h-14 w-14 rounded-full bg-emerald-500/20 flex items-center justify-center text-2xl">✅</div>
                <p className="font-bold text-pos-white">Finalizar condicional</p>
                <p className="text-xs text-pos-white/60 text-center">Cobrar o que ficou e devolver o resto</p>
              </button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Submenu Trocas/Devolução: Troca do Site (pré-faturamento) / Nova / Finalizar */}
        <Dialog open={showExchangeMenu} onOpenChange={(o) => { if (!o) setShowExchangeMenu(false); }}>
          <DialogContent className="bg-pos-black border-purple-500/40 max-w-2xl">
            <DialogHeader>
              <DialogTitle className="text-pos-white text-xl">🔁 Trocas / Devolução</DialogTitle>
            </DialogHeader>
            {/* Reversas que já chegaram na loja e seguem abertas: contador lido ao abrir o menu. */}
            <button
              onClick={() => { setShowExchangeMenu(false); setShowArrivedQueue(true); }}
              className={cn("w-full rounded-2xl border-2 p-4 flex items-center gap-3 text-left transition-all", (arrivedCount ?? 0) > 0 ? "border-emerald-400 bg-emerald-400/15 hover:bg-emerald-400/25" : "border-pos-white/15 bg-pos-white/5 hover:border-emerald-400/60")}
            >
              <div className="h-12 w-12 shrink-0 rounded-full bg-emerald-500/20 flex items-center justify-center text-2xl">📦</div>
              <div className="min-w-0 flex-1">
                <p className="font-bold text-pos-white">Chegaram e não foram finalizadas</p>
                <p className="text-[11px] text-pos-white/60">O par devolvido já foi entregue na loja e a troca/devolução continua aberta</p>
              </div>
              {arrivedCount != null && <span className={cn("shrink-0 rounded-full px-3 py-1 text-lg font-black", arrivedCount > 0 ? "bg-emerald-400 text-black" : "bg-pos-white/10 text-pos-white/60")}>{arrivedCount}</span>}
            </button>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-2">
              <button
                onClick={() => { setShowExchangeMenu(false); setShowSiteExchange(true); }}
                className="rounded-2xl border-2 border-purple-400/40 bg-purple-500/5 hover:bg-purple-500/15 hover:border-purple-400 p-5 flex flex-col items-center gap-3 transition-all"
              >
                <div className="h-14 w-14 rounded-full bg-purple-500/20 flex items-center justify-center text-2xl">🌐</div>
                <p className="font-bold text-pos-white text-center">Troca do Site</p>
                <p className="text-[11px] text-pos-white/60 text-center">Pré-faturamento · pedido do site sem nota</p>
              </button>
              <button
                onClick={() => { setShowExchangeMenu(false); setShowExchangeTypePicker(true); }}
                className="rounded-2xl border-2 border-purple-400/40 bg-purple-500/5 hover:bg-purple-500/15 hover:border-purple-400 p-5 flex flex-col items-center gap-3 transition-all"
              >
                <div className="h-14 w-14 rounded-full bg-purple-500/20 flex items-center justify-center text-2xl">🆕</div>
                <p className="font-bold text-pos-white text-center">Nova Troca/Devolução</p>
                <p className="text-[11px] text-pos-white/60 text-center">Troca/devolução de venda faturada</p>
              </button>
              <button
                onClick={() => { setShowExchangeMenu(false); setShowFinalizeExchange(true); }}
                className="rounded-2xl border-2 border-purple-400/40 bg-purple-500/5 hover:bg-purple-500/15 hover:border-purple-400 p-5 flex flex-col items-center gap-3 transition-all"
              >
                <div className="h-14 w-14 rounded-full bg-purple-500/20 flex items-center justify-center text-2xl">✅</div>
                <p className="font-bold text-pos-white text-center">Finalizar Troca/Devolução</p>
                <p className="text-[11px] text-pos-white/60 text-center">Concluir a troca/devolução iniciada</p>
              </button>
              <button
                onClick={() => { setShowExchangeMenu(false); setShowExchangeSearch(true); }}
                className="rounded-2xl border-2 border-purple-400/40 bg-purple-500/5 hover:bg-purple-500/15 hover:border-purple-400 p-5 flex flex-col items-center gap-3 transition-all"
              >
                <div className="h-14 w-14 rounded-full bg-purple-500/20 flex items-center justify-center text-2xl">🔎</div>
                <p className="font-bold text-pos-white text-center">Consultar</p>
                <p className="text-[11px] text-pos-white/60 text-center">Buscar/acompanhar trocas e devoluções</p>
              </button>
            </div>
          </DialogContent>
        </Dialog>

        {/* Sub-seletor: Presencial vs Com Envio */}
        <Dialog open={showExchangeTypePicker} onOpenChange={(o) => { if (!o) setShowExchangeTypePicker(false); }}>
          <DialogContent className="bg-pos-black border-purple-500/40 max-w-lg">
            <DialogHeader>
              <DialogTitle className="text-pos-white text-xl">Como será essa troca?</DialogTitle>
            </DialogHeader>
            <div className="grid grid-cols-2 gap-3 pt-2">
              <button
                onClick={() => { setShowExchangeTypePicker(false); setShowPresentialExchange(true); }}
                className="rounded-2xl border-2 border-emerald-400/40 bg-emerald-500/5 hover:bg-emerald-500/15 hover:border-emerald-400 p-5 flex flex-col items-center gap-3 transition-all"
              >
                <div className="h-14 w-14 rounded-full bg-emerald-500/20 flex items-center justify-center text-2xl">🏬</div>
                <p className="font-bold text-pos-white text-center">Troca Presencial</p>
                <p className="text-[11px] text-pos-white/60 text-center">Cliente na loja · finaliza tudo agora</p>
              </button>
              <button
                onClick={() => { setShowExchangeTypePicker(false); setShowNewExchange(true); }}
                className="rounded-2xl border-2 border-purple-400/40 bg-purple-500/5 hover:bg-purple-500/15 hover:border-purple-400 p-5 flex flex-col items-center gap-3 transition-all"
              >
                <div className="h-14 w-14 rounded-full bg-purple-500/20 flex items-center justify-center text-2xl">📦</div>
                <p className="font-bold text-pos-white text-center">Troca com Envio</p>
                <p className="text-[11px] text-pos-white/60 text-center">Enviar reposição para o cliente</p>
              </button>
            </div>
          </DialogContent>
        </Dialog>


        <NewExchangePicker
          open={showNewExchange}
          sellerId={selectedSeller || undefined}
          onCancel={() => setShowNewExchange(false)}
          onDone={() => { setShowNewExchange(false); onCloseSalesView?.(); }}
        />

        <PresentialExchangePicker
          open={showPresentialExchange}
          sellerId={selectedSeller || undefined}
          sellerName={sellers.find((s) => s.id === selectedSeller)?.name || undefined}
          onCancel={() => setShowPresentialExchange(false)}
          onDone={() => { setShowPresentialExchange(false); onCloseSalesView?.(); }}
        />

        <FinalizeExchangePicker
          open={showFinalizeExchange}
          sellerId={selectedSeller || undefined}
          sellerName={sellers.find((s) => s.id === selectedSeller)?.name || undefined}
          onCancel={() => setShowFinalizeExchange(false)}
          onDone={() => { setShowFinalizeExchange(false); onCloseSalesView?.(); }}
        />

        <ExchangeSearchList
          open={showExchangeSearch}
          onClose={() => setShowExchangeSearch(false)}
        />

        {showArrivedQueue && (
          <ExchangeArrivedQueue
            open
            onClose={() => setShowArrivedQueue(false)}
            onFinalize={(row) => { if (row.sale_id) { setFinalizeArrivedSale(row.sale_id); setShowArrivedQueue(false); } }}
          />
        )}
        {finalizeArrivedSale && (
          <FinalizeExchangePicker
            open
            initialSaleId={finalizeArrivedSale}
            sellerId={selectedSeller || undefined}
            sellerName={sellers.find((s) => s.id === selectedSeller)?.name || undefined}
            onCancel={() => { setFinalizeArrivedSale(null); setShowArrivedQueue(true); }}
            onDone={() => { setFinalizeArrivedSale(null); onCloseSalesView?.(); }}
          />
        )}

        <Dialog open={!showSiteExchange && !showConditionalPicker && !showConditionalMenu && !showExchangeMenu && !showNewExchange && !showPresentialExchange && !showExchangeTypePicker && !showFinalizeExchange && !showExchangeSearch && !showArrivedQueue && !finalizeArrivedSale} onOpenChange={() => {}}>
          <DialogContent className="bg-pos-black border-pos-orange/40 max-w-2xl">
            <DialogHeader>
              <DialogTitle className="text-pos-white text-xl">Tipo de venda</DialogTitle>
            </DialogHeader>
            <div className="grid grid-cols-2 gap-3 pt-2">
              <button
                onClick={() => { setSaleType('physical'); setShowSaleTypeModal(false); }}
                className="rounded-2xl border-2 border-orange-400/40 bg-orange-500/5 hover:bg-orange-500/15 hover:border-orange-400 p-5 flex flex-col items-center gap-3 transition-all"
              >
                <div className="h-14 w-14 rounded-full bg-orange-500/20 flex items-center justify-center text-2xl">🏬</div>
                <p className="font-bold text-pos-white">Presencial</p>
                <p className="text-xs text-pos-white/60 text-center">Cliente leva agora · NFC-e</p>
              </button>
              <button
                onClick={() => { setSaleType('online'); setShowSaleTypeModal(false); }}
                className="rounded-2xl border-2 border-blue-400/40 bg-blue-500/5 hover:bg-blue-500/15 hover:border-blue-400 p-5 flex flex-col items-center gap-3 transition-all"
              >
                <div className="h-14 w-14 rounded-full bg-blue-500/20 flex items-center justify-center text-2xl">🚚</div>
                <p className="font-bold text-pos-white">Online</p>
                <p className="text-xs text-pos-white/60 text-center">Entrega/Envio · NF-e + Aba Envios</p>
              </button>
              <button
                onClick={() => setShowExchangeMenu(true)}
                className="rounded-2xl border-2 border-purple-400/40 bg-purple-500/5 hover:bg-purple-500/15 hover:border-purple-400 p-5 flex flex-col items-center gap-3 transition-all"
              >
                <div className="h-14 w-14 rounded-full bg-purple-500/20 flex items-center justify-center text-2xl">🔁</div>
                <p className="font-bold text-pos-white">Trocas/Devolução</p>
                <p className="text-xs text-pos-white/60 text-center">Troca do site, troca e devolução</p>
              </button>
              <button
                onClick={() => setShowConditionalMenu(true)}
                className="rounded-2xl border-2 border-emerald-400/40 bg-emerald-500/5 hover:bg-emerald-500/15 hover:border-emerald-400 p-5 flex flex-col items-center gap-3 transition-all"
              >
                <div className="h-14 w-14 rounded-full bg-emerald-500/20 flex items-center justify-center text-2xl">📦</div>
                <p className="font-bold text-pos-white">Condicional</p>
                <p className="text-xs text-pos-white/60 text-center">Enviar p/ experimentar · cobra depois</p>
              </button>
            </div>
          </DialogContent>
        </Dialog>
      </>
    );
  }


  const totalNotifications = unreadWhatsApp + newWhatsApp + unreadTeamChat + pendingReturns;

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden">
      {selectedSeller && (
        <SellerTaskReminderPopup
          open={showTaskPopup}
          onClose={() => {
            setShowTaskPopup(false);
          }}
          storeId={storeId}
          sellerId={selectedSeller}
          sellerName={sellers.find(s => s.id === selectedSeller)?.name || ""}
          isManager={(sellers.find(s => s.id === selectedSeller) as any)?.is_manager}
          onOpenWhatsApp={(phone) => onNavigateToWhatsApp?.()}
        />
      )}

      {/* Notification Dashboard */}
      {step === "scan" && (
        <div className="flex items-stretch gap-2 md:gap-3 px-3 md:px-4 pt-2 md:pt-3 pb-1 overflow-x-auto scrollbar-hide">
          {/* Aguardando resposta */}
          <button
            onClick={() => onNavigateToWhatsApp?.("unanswered")}
            className={cn(
            "flex-shrink-0 md:flex-shrink md:flex-1 flex items-center gap-2 md:gap-3 rounded-xl p-2 md:p-3 border transition-all min-w-[110px] text-left",
            unreadWhatsApp > 0
              ? "bg-green-500/10 border-green-500/30 cursor-pointer hover:bg-green-500/20"
              : "bg-gray-100 border-gray-200 cursor-pointer hover:bg-gray-200"
          )}>
            <div className={cn("p-1.5 md:p-2 rounded-lg", unreadWhatsApp > 0 ? "bg-green-500/20" : "bg-gray-200")}>
              <Phone className={cn("h-4 w-4 md:h-5 md:w-5", unreadWhatsApp > 0 ? "text-green-600" : "text-gray-400")} />
            </div>
            <div className="min-w-0">
              <p className="text-[10px] uppercase tracking-wider text-gray-500 font-medium">Aguardando</p>
              <p className={cn("text-base md:text-lg font-bold leading-tight", unreadWhatsApp > 0 ? "text-green-600" : "text-gray-400")}>
                {unreadWhatsApp}
              </p>
              <p className="text-[10px] text-gray-400 hidden sm:block">sem resposta</p>
            </div>
          </button>

          {/* Novas conversas */}
          <button
            onClick={() => onNavigateToWhatsApp?.("new")}
            className={cn(
            "flex-shrink-0 md:flex-shrink md:flex-1 flex items-center gap-2 md:gap-3 rounded-xl p-2 md:p-3 border transition-all min-w-[110px] text-left",
            newWhatsApp > 0
              ? "bg-blue-500/10 border-blue-500/30 cursor-pointer hover:bg-blue-500/20"
              : "bg-gray-100 border-gray-200 cursor-pointer hover:bg-gray-200"
          )}>
            <div className={cn("p-1.5 md:p-2 rounded-lg", newWhatsApp > 0 ? "bg-blue-500/20" : "bg-gray-200")}>
              <Bell className={cn("h-4 w-4 md:h-5 md:w-5", newWhatsApp > 0 ? "text-blue-600" : "text-gray-400")} />
            </div>
            <div className="min-w-0">
              <p className="text-[10px] uppercase tracking-wider text-gray-500 font-medium">Novas</p>
              <p className={cn("text-base md:text-lg font-bold leading-tight", newWhatsApp > 0 ? "text-blue-600" : "text-gray-400")}>
                {newWhatsApp}
              </p>
              <p className="text-[10px] text-gray-400 hidden sm:block">mensagens</p>
            </div>
          </button>

          <div className={cn(
            "flex-shrink-0 md:flex-shrink md:flex-1 flex items-center gap-2 md:gap-3 rounded-xl p-2 md:p-3 border transition-all min-w-[110px]",
            pendingReturns > 0
              ? "bg-orange-50 border-orange-300"
              : "bg-gray-100 border-gray-200"
          )}>
            <div className={cn("p-1.5 md:p-2 rounded-lg", pendingReturns > 0 ? "bg-orange-100" : "bg-gray-200")}>
              <RotateCcw className={cn("h-4 w-4 md:h-5 md:w-5", pendingReturns > 0 ? "text-orange-600" : "text-gray-400")} />
            </div>
            <div className="min-w-0">
              <p className="text-[10px] uppercase tracking-wider text-gray-500 font-medium">Trocas</p>
              <p className={cn("text-base md:text-lg font-bold leading-tight", pendingReturns > 0 ? "text-orange-600" : "text-gray-400")}>
                {pendingReturns}
              </p>
              <p className="text-[10px] text-gray-400 hidden sm:block">solicitações</p>
            </div>
          </div>

          <div className={cn(
            "flex-shrink-0 md:flex-shrink md:flex-1 flex items-center gap-2 md:gap-3 rounded-xl p-2 md:p-3 border transition-all min-w-[110px]",
            unreadTeamChat > 0
              ? "bg-yellow-50 border-yellow-400"
              : "bg-gray-100 border-gray-200"
          )}>
            <div className={cn("p-1.5 md:p-2 rounded-lg", unreadTeamChat > 0 ? "bg-yellow-100" : "bg-gray-200")}>
              <MessageSquare className={cn("h-4 w-4 md:h-5 md:w-5", unreadTeamChat > 0 ? "text-yellow-600" : "text-gray-400")} />
            </div>
            <div className="min-w-0">
              <p className="text-[10px] uppercase tracking-wider text-gray-500 font-medium">Chat</p>
              <p className={cn("text-base md:text-lg font-bold leading-tight", unreadTeamChat > 0 ? "text-yellow-600" : "text-gray-400")}>
                {unreadTeamChat}
              </p>
              <p className="text-[10px] text-gray-400 hidden sm:block">não lidas</p>
            </div>
          </div>
        </div>
      )}

      {/* Seller Welcome Banner */}
      {step === "scan" && selectedSeller && (
        <div className="px-4 pt-1 pb-1">
          <div className="flex items-center gap-3 rounded-xl bg-pos-orange/10 border border-pos-orange/30 px-4 py-2">
            <div className="h-8 w-8 rounded-full bg-pos-orange/20 flex items-center justify-center text-pos-orange font-bold text-sm">
              {sellers.find(s => s.id === selectedSeller)?.name?.charAt(0) || '?'}
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-pos-white">
                Olá, <span className="text-pos-orange font-bold">{sellers.find(s => s.id === selectedSeller)?.name}</span>! Boas vendas! 🔥
                {saleType && saleType !== 'conditional' && (
                  <Badge className={cn("ml-2 text-[10px]", saleType === 'online' ? "bg-blue-500/20 text-blue-300 border-blue-500/40" : "bg-orange-500/20 text-orange-300 border-orange-500/40")}>
                    {saleType === 'online' ? '🚚 Online (NF-e)' : '🏬 Presencial (NFC-e)'}
                  </Badge>
                )}
                {saleType === 'conditional' && (
                  <Badge className="ml-2 text-[10px] bg-emerald-500/20 text-emerald-300 border-emerald-500/40">
                    📦 Condicional {isNewConditional ? '(novo)' : 'p/ finalizar'}
                  </Badge>
                )}
                {siteExchange && (
                  <Badge className="ml-2 text-[10px] bg-purple-500/20 text-purple-300 border-purple-500/40">
                    🔁 Troca Site {siteExchange.shopifyOrderName || ''}
                  </Badge>
                )}
              </p>
            </div>
            <div className="flex items-center gap-1.5 text-pos-orange">
              <Star className="h-3.5 w-3.5" />
              <span className="text-xs font-bold">Ranking</span>
            </div>
          </div>
        </div>
      )}

      {/* Seller selector + Step Navigation */}
      <div className="flex items-center gap-1 p-2 md:p-3 border-b border-gray-200 bg-white overflow-x-auto scrollbar-hide">
        {/* Seller */}
        <div className="mr-2 md:mr-3 flex-shrink-0">
          <Select value={selectedSeller} onValueChange={setSelectedSeller}>
            <SelectTrigger className="h-8 w-28 md:w-36 bg-gray-50 border-gray-300 text-gray-800 text-xs">
              <Users className="h-3 w-3 mr-1 text-orange-500" />
              <SelectValue placeholder="Vendedora" />
            </SelectTrigger>
            <SelectContent>
              {sellers.map(s => (
                <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {steps.map((s, i) => {
          const Icon = s.icon;
          const isActive = step === s.id;
          const isDone = i < stepIndex;
          return (
            <button
              key={s.id}
              onClick={() => setStep(s.id)}
              className={cn(
                "flex items-center gap-1 md:gap-1.5 px-2 md:px-3 py-1.5 rounded-lg text-xs font-medium transition-all flex-shrink-0",
                isActive && "bg-pos-orange text-black shadow-md shadow-pos-orange/30",
                isDone && "bg-orange-100 text-orange-600",
                !isActive && !isDone && "text-gray-500 hover:bg-gray-100"
              )}
            >
              {isDone ? <Check className="h-3.5 w-3.5" /> : <Icon className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">{s.label}</span>
            </button>
          );
        })}
      </div>

      <div className="flex-1 flex overflow-hidden relative">
        {/* Left: Step Content */}
        <div className="flex-1 flex flex-col overflow-hidden">
          {step === "scan" && (
            <>
              <div className="p-2 md:p-4 border-b border-pos-orange/10 bg-pos-black">
                <div className="flex gap-1.5 md:gap-2">
                  <div className="relative flex-1">
                    <ScanBarcode className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-pos-orange" />
                    <Input
                      placeholder="Código, SKU ou nome..."
                      value={barcodeInput}
                      onChange={(e) => setBarcodeInput(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && handleBarcodeScan()}
                      className="pl-10 text-sm md:text-lg h-10 md:h-12 bg-pos-white/5 border-pos-orange/30 text-pos-white placeholder:text-pos-white/30 focus:border-pos-orange focus:ring-pos-orange/30"
                      autoFocus
                    />
                  </div>
                  <Button variant="outline" size="icon" className="h-10 w-10 md:h-12 md:w-12 border-pos-orange/30 text-pos-orange hover:bg-pos-orange/10" onClick={() => setShowCamera(true)}>
                    <Camera className="h-5 w-5" />
                  </Button>
                  <Button className="h-10 md:h-12 px-3 md:px-6 bg-pos-orange text-pos-black hover:bg-pos-orange-muted font-bold" onClick={() => handleBarcodeScan()} disabled={searching}>
                    {searching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                  </Button>
                </div>
              </div>

              {/* Search Results */}
              {searchResults.length > 0 && (
                <div className="p-4 border-b border-pos-orange/10 bg-pos-orange/5 max-h-[300px] overflow-y-auto">
                  <p className="text-xs text-pos-orange mb-2 font-medium">Resultados da busca — clique para adicionar:</p>
                  <div className="space-y-1.5">
                    {searchResults.map((product, i) => (
                      <div key={i} className="flex items-center gap-3 p-2 rounded-lg border border-pos-orange/20 bg-pos-black cursor-pointer hover:border-pos-orange transition-all" onClick={() => addToCart(product)}>
                        <Package className="h-4 w-4 text-pos-orange flex-shrink-0" />
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-medium text-pos-white truncate">{product.name}</p>
                          <div className="flex gap-2 text-[10px]">
                            <span className="text-pos-orange">{product.sku}</span>
                            {product.variant && <span className="text-pos-white/50">{product.variant}</span>}
                            {product.stock !== undefined && <span className="text-pos-white/40">Est: {product.stock}</span>}
                          </div>
                        </div>
                        <span className="font-bold text-sm text-pos-orange">R$ {product.price.toFixed(2)}</span>
                        <Plus className="h-4 w-4 text-pos-orange" />
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <ScrollArea className="flex-1">
                <div className="p-4 space-y-2">
                  {cart.length === 0 ? (
                    <div className="text-center py-20 text-pos-white/40">
                      <ScanBarcode className="h-16 w-16 mx-auto mb-4 opacity-30" />
                      <p className="text-lg font-medium">Nenhum produto adicionado</p>
                      <p className="text-sm mt-1">Bipe um código de barras, SKU ou busque pelo nome</p>
                    </div>
                  ) : cart.map(item => {
                    const conferenceOk = item.feetChecked && item.defectChecked;
                    return (
                    <div key={item.id} className={cn(
                      "rounded-xl border p-3 transition-all space-y-2",
                      conferenceOk
                        ? "border-emerald-500/40 bg-emerald-500/5"
                        : "border-amber-500/40 bg-amber-500/5"
                    )}>
                      <div className="flex items-start gap-3">
                        {cartPhotos.enabled ? (
                          <ItemPhotoThumb photo={cartPhotos.get(itemPhotoKey(item))} size={48} alt={item.name} />
                        ) : (
                        <div className="flex h-12 w-12 items-center justify-center rounded-lg bg-pos-orange/10 flex-shrink-0">
                          <Package className="h-5 w-5 text-pos-orange" />
                        </div>
                        )}
                        <div className="flex-1 min-w-0">
                          <p className="font-bold text-base text-pos-white whitespace-normal break-words leading-tight">{item.name}</p>
                          <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                            <Badge className="text-[11px] bg-pos-orange/20 text-pos-orange border-pos-orange/30">{item.sku}</Badge>
                            {item.variant && <span className="text-xs text-pos-white/70 font-medium">{item.variant}</span>}
                            {item.size && <span className="text-xs text-pos-white/60 font-medium">Tam: {item.size}</span>}
                          </div>
                        </div>
                        <div className="flex items-center gap-1">
                          <Button variant="outline" size="icon" className="h-7 w-7 border-pos-white/20 text-pos-white hover:bg-pos-white/10" onClick={() => updateQuantity(item.id, -1)}>
                            <Minus className="h-3 w-3" />
                          </Button>
                          <span className="w-6 text-center font-bold text-sm text-pos-orange">{item.quantity}</span>
                          <Button variant="outline" size="icon" className="h-7 w-7 border-pos-white/20 text-pos-white hover:bg-pos-white/10" onClick={() => updateQuantity(item.id, 1)}>
                            <Plus className="h-3 w-3" />
                          </Button>
                        </div>
                        <div className="text-right min-w-[80px]">
                          <p className="font-bold text-sm text-pos-white">R$ {(item.price * item.quantity).toFixed(2)}</p>
                          {item.quantity > 1 && <p className="text-[10px] text-pos-white/40">{item.quantity}x R$ {item.price.toFixed(2)}</p>}
                        </div>
                        <Button variant="ghost" size="icon" className="h-7 w-7 text-red-400 hover:text-red-300 hover:bg-red-500/10" onClick={() => removeItem(item.id)}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                      {/* Conferência inline (pés + defeito) — OBRIGATÓRIO antes de avançar */}
                      <div className="flex flex-wrap items-center gap-3 pl-[60px] pt-1">
                        <button
                          onClick={() => setItemConference(item.id, { feetChecked: !item.feetChecked })}
                          className={cn(
                            "text-sm font-bold rounded-xl px-5 py-3 border-2 transition-all flex items-center gap-2 min-h-[48px]",
                            item.feetChecked
                              ? "bg-emerald-500/25 border-emerald-500 text-pos-white shadow-lg shadow-emerald-500/10"
                              : "bg-amber-500/10 border-amber-500/70 text-pos-white hover:border-amber-400 hover:bg-amber-500/20"
                          )}
                        >
                          {item.feetChecked ? <Check className="h-5 w-5" /> : <span className="text-amber-600 text-lg leading-none">!</span>}
                          Par completo (2 pés)
                        </button>
                        <button
                          onClick={() => setItemConference(item.id, { defectChecked: !item.defectChecked, defectNote: item.defectChecked ? '' : item.defectNote })}
                          className={cn(
                            "text-sm font-bold rounded-xl px-5 py-3 border-2 transition-all flex items-center gap-2 min-h-[48px]",
                            item.defectChecked
                              ? "bg-emerald-500/25 border-emerald-500 text-pos-white shadow-lg shadow-emerald-500/10"
                              : "bg-amber-500/10 border-amber-500/70 text-pos-white hover:border-amber-400 hover:bg-amber-500/20"
                          )}
                        >
                          {item.defectChecked ? <Check className="h-5 w-5" /> : <span className="text-amber-600 text-lg leading-none">!</span>}
                          Sem defeito
                        </button>
                        {item.defectChecked === false && item.feetChecked && (
                          <Input
                            value={item.defectNote || ''}
                            onChange={(e) => setItemConference(item.id, { defectNote: e.target.value })}
                            placeholder="Observação do defeito (opcional)"
                            className="h-12 text-sm flex-1 min-w-[160px] bg-pos-white/5 border-pos-white/15 text-pos-white"
                          />
                        )}
                      </div>
                      {!conferenceOk && (
                        <p className="pl-[60px] text-xs font-semibold text-pos-white flex items-center gap-1">
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-600" /> Confirme "Par completo" e "Sem defeito" para avançar
                        </p>
                      )}
                    </div>
                    );
                  })}

                  {/* Cross-sell suggestions */}
                  {cart.length > 0 && (
                    <POSCrossSellSuggestions storeId={storeId} cart={cart} onAddToCart={addToCart} />
                  )}
                </div>
              </ScrollArea>
            </>
          )}

          {step === "customer" && (
            <div className="p-6 space-y-6 overflow-auto">
              <div>
                <h2 className="text-lg font-bold mb-1 text-pos-white">Identificação do Cliente</h2>
                <p className="text-sm text-pos-white/50">Busque pelo CPF ou cadastre um novo cliente</p>
              </div>
              <div className="flex gap-2">
                <Input
                  placeholder="Buscar por CPF, nome ou telefone..."
                  value={customerSearch}
                  onChange={e => setCustomerSearch(e.target.value)}
                  onKeyDown={e => e.key === "Enter" && searchCustomerByTerm()}
                  className="h-12 bg-pos-white/5 border-pos-orange/30 text-pos-white placeholder:text-pos-white/30 focus:border-pos-orange"
                />
                <Button className="h-12 gap-2 bg-pos-orange text-pos-black hover:bg-pos-orange-muted font-bold" onClick={searchCustomerByTerm} disabled={searchingCustomer}>
                  {searchingCustomer ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                </Button>
                <Button className="h-12 gap-2 bg-pos-orange text-pos-black hover:bg-pos-orange-muted font-bold" onClick={() => setShowCustomerForm(true)}>
                  <Plus className="h-4 w-4" /> Novo
                </Button>
              </div>
              {customerResults.length > 0 && !selectedCustomer && (
                <div className="space-y-2">
                  <p className="text-xs text-pos-orange font-medium">Clientes cadastrados:</p>
                  {customerResults.map(c => (
                    <div key={c.id} className="cursor-pointer rounded-lg border border-pos-orange/20 bg-pos-white/5 p-3 hover:border-pos-orange transition-all" onClick={() => selectCustomerResult(c)}>
                      <p className="font-medium text-pos-white">{c.name || 'Sem nome'}</p>
                      <div className="flex gap-3 text-xs text-pos-white/50 mt-1">
                        {c.cpf && <span>CPF: {c.cpf}</span>}
                        {c.whatsapp && <span>WhatsApp: {c.whatsapp}</span>}
                        {c.email && <span>{c.email}</span>}
                      </div>
                      {c._fromRegistration && <span className="text-[10px] text-pos-orange/70">cadastro do checkout</span>}
                    </div>
                  ))}
                </div>
              )}

              {/* RFM Matches */}
              {rfmMatches.length > 0 && !selectedCustomer && (
                <div className="space-y-2">
                  <p className="text-xs text-cyan-400 font-medium flex items-center gap-1"><Star className="h-3 w-3" /> Encontrado na Matriz RFM:</p>
                  {rfmMatches.map(rfm => (
                    <div key={rfm.id} className="rounded-lg border border-cyan-500/30 bg-cyan-500/5 p-3">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="font-medium text-pos-white">{rfm.first_name} {rfm.last_name}</p>
                          <div className="flex gap-3 text-xs text-pos-white/50 mt-1">
                            {rfm.phone && <span>Tel: {rfm.phone}</span>}
                            {rfm.email && <span>{rfm.email}</span>}
                            {rfm.rfm_segment && <Badge className="text-[10px] bg-cyan-500/20 text-cyan-300 border-cyan-500/30">{rfm.rfm_segment}</Badge>}
                          </div>
                          <div className="flex gap-3 text-xs text-pos-white/40 mt-1">
                            <span>{rfm.total_orders || 0} pedidos</span>
                            <span>Total: R$ {(rfm.total_spent || 0).toFixed(2)}</span>
                          </div>
                        </div>
                        <Button size="sm" className="bg-cyan-600 hover:bg-cyan-700 text-white text-xs gap-1" onClick={() => importRfmCustomer(rfm)}>
                          <Check className="h-3 w-3" /> Usar este
                        </Button>
                      </div>
                    </div>
                  ))}
                  <p className="text-[10px] text-pos-white/30">Ou cadastre um novo cliente clicando em "Novo"</p>
                </div>
              )}

              {selectedCustomer ? (
                <>
                  <PurchaseBanBanner ban={purchaseBan.ban}/>
                  <div className="rounded-xl border-2 border-pos-orange/50 bg-pos-orange/10 p-4 flex items-center gap-4">
                    <div className="h-12 w-12 rounded-full bg-pos-orange/20 flex items-center justify-center">
                      <Check className="h-5 w-5 text-pos-orange" />
                    </div>
                    <div className="flex-1">
                      <p className="font-semibold text-pos-white">{selectedCustomer.name}</p>
                      {selectedCustomer.cpf && <p className="text-sm text-pos-white/50">CPF: {selectedCustomer.cpf}</p>}
                    </div>
                    <Button variant="ghost" size="sm" className="text-pos-white/70 hover:text-pos-orange hover:bg-pos-orange/10" onClick={() => { setSelectedCustomer(null); setCustomerResults([]); setRfmMatches([]); setCustomerCashback(null); }}>Trocar</Button>
                  </div>

                  {/* Incomplete data incentive */}
                  {(() => {
                    const missing: string[] = [];
                    if (!selectedCustomer.email) missing.push('E-mail');
                    if (!selectedCustomer.whatsapp) missing.push('WhatsApp');
                    if (!selectedCustomer.cpf) missing.push('CPF');
                    if (!selectedCustomer.cep) missing.push('CEP');
                    if (!selectedCustomer.address) missing.push('Endereço');
                    if (!selectedCustomer.city) missing.push('Cidade');
                    if (!selectedCustomer.gender) missing.push('Gênero');
                    if (!selectedCustomer.shoe_size) missing.push('Calçado');
                    if (!selectedCustomer.age_range) missing.push('Faixa etária');
                    if (!selectedCustomer.preferred_style) missing.push('Estilo');
                    if (missing.length === 0) return null;
                    const points = missing.length * 2;
                    return (
                      <div className="rounded-xl border-2 border-pos-orange bg-pos-orange/20 p-3 space-y-2">
                        <div className="flex items-center gap-2">
                          <Star className="h-4 w-4 text-pos-orange" />
                          <p className="text-sm font-bold text-pos-orange">+{points} pts disponíveis!</p>
                        </div>
                        <p className="text-xs text-pos-black font-medium">
                          Complete o cadastro deste cliente para ganhar pontos extras! Faltam: <span className="font-bold text-pos-black">{missing.join(', ')}</span>
                        </p>
                        <Button size="sm" className="bg-pos-orange text-pos-black hover:bg-pos-orange-muted font-bold text-xs gap-1" onClick={() => setShowCustomerForm(true)}>
                          <Plus className="h-3 w-3" /> Completar cadastro
                        </Button>
                      </div>
                    );
                  })()}
                </>
              ) : (
                <p className="text-xs text-pos-white/40">* Pule esta etapa para NFC-e sem identificação.</p>
              )}

              {/* Discrete Benefits Bar */}
              {selectedCustomer && (customerCashback || customerPrizes.length > 0) && (
                <div className="space-y-2">
                  {/* Cashback - discrete suggestion */}
                  {customerCashback && (
                    <div className="rounded-xl border-2 border-emerald-400 bg-gradient-to-br from-emerald-500/20 to-green-600/15 p-4 shadow-lg shadow-emerald-500/20">
                      <div className="flex items-start gap-3 mb-3">
                        <div className="h-12 w-12 rounded-full bg-emerald-500 flex items-center justify-center flex-shrink-0 shadow-md">
                          <Tag className="h-6 w-6 text-white" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-base font-extrabold text-emerald-300 uppercase tracking-wide">💰 Cashback Disponível</span>
                            <span className="font-mono text-xs font-bold text-white bg-emerald-600 px-2 py-0.5 rounded">
                              {customerCashback.code}
                            </span>
                          </div>
                          <p className="text-2xl font-black text-white mt-1">
                            {customerCashback.type === 'percent'
                              ? `${customerCashback.amount}% OFF`
                              : `R$ ${customerCashback.amount.toFixed(2)} OFF`}
                          </p>
                          <p className="text-xs text-emerald-200/90 mt-0.5">
                            {customerCashback.min_purchase > 0 && `Compra mín. R$ ${customerCashback.min_purchase.toFixed(2)} · `}
                            {customerCashback.expiry_date && `Válido até ${new Date(customerCashback.expiry_date).toLocaleDateString('pt-BR')}`}
                          </p>
                        </div>
                      </div>
                      <Button
                        size="lg"
                        className="w-full h-12 text-base font-extrabold bg-emerald-500 hover:bg-emerald-600 text-white shadow-md uppercase tracking-wide"
                        onClick={() => applyCustomerBenefit('cashback')}
                        disabled={couponApplied?.code === customerCashback.code}
                      >
                        {couponApplied?.code === customerCashback.code ? '✓ Cashback Aplicado' : '🎁 Utilizar Cashback Agora'}
                      </Button>
                    </div>
                  )}

                  {/* Prizes - discrete list */}
                  {customerPrizes.map(p => (
                    <div key={p.id} className="flex items-center gap-3 rounded-lg border border-purple-500/30 bg-purple-500/5 px-3 py-2.5">
                      <div className="h-8 w-8 rounded-full bg-purple-500/15 flex items-center justify-center flex-shrink-0">
                        <Gift className="h-4 w-4 text-purple-400" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-purple-400">{p.prize_label}</span>
                          <span className="font-mono text-xs font-bold text-purple-300 bg-purple-500/10 px-1.5 py-0.5 rounded">
                            {p.coupon_code}
                          </span>
                        </div>
                        <p className="text-[11px] text-pos-white/60 truncate">
                          {p.prize_type === 'discount_percent' ? `${p.prize_value}% off` : 
                           p.prize_type === 'free_shipping' ? 'Frete grátis' :
                           `R$ ${p.prize_value.toFixed(2)} off`}
                          {` · até ${new Date(p.expires_at).toLocaleDateString('pt-BR')}`}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        className="h-8 text-[11px] px-3 bg-purple-500 hover:bg-purple-600 text-white font-bold flex-shrink-0"
                        onClick={() => {
                          const label = p.prize_type === 'discount_percent' ? `${p.prize_value}% off` : `R$ ${p.prize_value.toFixed(2)} off`;
                          applyCustomerBenefit('prize', p.coupon_code, p.prize_value, label);
                        }}
                        disabled={couponApplied?.code === p.coupon_code}
                      >
                        {couponApplied?.code === p.coupon_code ? '✓ Aplicado' : 'Resgatar'}
                      </Button>
                    </div>
                  ))}
                </div>
              )}

              {/* Coupon input (referral INDICA-* or cashback CASH-*) */}
              <div className="rounded-lg border border-pos-white/10 bg-pos-white/5 px-3 py-2.5 space-y-2">
                <p className="text-xs font-semibold text-pos-white/80">Aplicar Cupom</p>
                {couponApplied ? (
                  <div className="flex items-center justify-between gap-2 rounded bg-emerald-500/10 border border-emerald-500/30 px-2 py-1.5">
                    <div className="min-w-0">
                      <p className="text-xs font-bold text-emerald-300 truncate">{couponApplied.code}</p>
                      <p className="text-[10px] text-pos-white/60 truncate">-R$ {couponApplied.discount.toFixed(2)} · {couponApplied.label}</p>
                    </div>
                    <button onClick={() => { setCouponApplied(null); setCouponCode(""); }} className="text-red-400 text-xs px-2">Remover</button>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <Input
                      value={couponCode}
                      onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
                      placeholder="INDICA-XXXX ou cashback"
                      className="h-8 text-xs uppercase bg-pos-white/5 border-pos-white/10 text-pos-white"
                    />
                    <Button size="sm" className="h-8 px-3 text-xs" onClick={handleApplyCoupon} disabled={validatingCoupon || !couponCode.trim()}>
                      {validatingCoupon ? "..." : "Aplicar"}
                    </Button>
                  </div>
                )}
              </div>
            </div>
          )}

          {step === "verify" && (
            <div className="p-6 space-y-4 overflow-auto">
              <div>
                <h2 className="text-lg font-bold mb-1 text-pos-white">Conferência de itens</h2>
                <p className="text-sm text-pos-white/50">Revise abaixo. Itens em verde já foram conferidos na etapa de produtos.</p>
              </div>
              {(() => {
                const pending = cart.filter(i => !i.feetChecked || !i.defectChecked);
                const allOk = pending.length === 0 && cart.length > 0;
                return (
                  <>
                    <div className="space-y-2">
                      {cart.map(item => {
                        const ok = item.feetChecked && item.defectChecked;
                        return (
                          <div key={item.id} className={cn(
                            "rounded-lg border p-3 flex items-start gap-3",
                            ok ? "border-emerald-500/40 bg-emerald-500/5" : "border-amber-500/40 bg-amber-500/10"
                          )}>
                            <div className={cn("h-8 w-8 rounded-full flex items-center justify-center flex-shrink-0", ok ? "bg-emerald-500/20 text-emerald-300" : "bg-amber-500/20 text-amber-300")}>
                              {ok ? <Check className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />}
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium text-pos-white whitespace-normal break-words">{item.name}</p>
                              <div className="flex flex-wrap gap-2 mt-1 text-[11px]">
                                <span className={item.feetChecked ? "text-emerald-300" : "text-amber-300"}>{item.feetChecked ? "✓ Par completo" : "⚠ Pés não conferidos"}</span>
                                <span className={item.defectChecked ? "text-emerald-300" : "text-amber-300"}>{item.defectChecked ? "✓ Sem defeito" : "⚠ Defeito não conferido"}</span>
                                {item.defectNote && <span className="text-amber-300">📝 {item.defectNote}</span>}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <div className="flex gap-2 pt-2">
                      <Button
                        className="flex-1 bg-pos-orange text-pos-black hover:bg-pos-orange-muted font-bold"
                        disabled={!allOk}
                        onClick={() => setStep("payment")}
                      >
                        {allOk ? <><Check className="h-4 w-4 mr-1" /> Conferência concluída — avançar</> : `Faltam ${pending.length} item(s) pra conferir`}
                      </Button>
                      {!allOk && (
                        <Button variant="outline" onClick={() => setStep("scan")} className="border-pos-orange/30 text-pos-orange hover:bg-pos-orange/10">
                          Voltar pra conferir
                        </Button>
                      )}
                    </div>
                  </>
                );
              })()}
            </div>
          )}

          {step === "payment" && (
            <div className="p-6 space-y-6 overflow-auto">
              {/* Itens editáveis */}
              <div className="rounded-xl border border-pos-orange/20 bg-pos-white/5 p-3 space-y-2">
                <div className="flex items-center justify-between mb-1">
                  <p className="text-sm font-bold text-pos-white">Itens da venda ({totalItems})</p>
                  <button onClick={() => setStep("scan")} className="text-[11px] text-pos-orange hover:underline">+ Adicionar item</button>
                </div>
                {cart.length === 0 ? (
                  <p className="text-xs text-pos-white/50 text-center py-3">Sem itens. Volte pra etapa Produtos.</p>
                ) : cart.map(item => (
                  <div key={item.id} className="flex items-start gap-2 p-2 rounded-lg bg-pos-black/40 border border-pos-white/10">
                    {cartPhotos.enabled && <ItemPhotoThumb photo={cartPhotos.get(itemPhotoKey(item))} size={36} alt={item.name} />}
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-medium text-pos-white whitespace-normal break-words leading-tight">{item.name}</p>
                      <div className="flex flex-wrap gap-1 mt-0.5">
                        <span className="text-[10px] text-pos-orange">{item.sku}</span>
                        {item.variant && <span className="text-[10px] text-pos-white/50">{item.variant}</span>}
                        {item.size && <span className="text-[10px] text-pos-white/40">Tam: {item.size}</span>}
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button variant="outline" size="icon" className="h-6 w-6 border-pos-white/20 text-pos-white" onClick={() => updateQuantity(item.id, -1)}>
                        <Minus className="h-3 w-3" />
                      </Button>
                      <span className="w-5 text-center font-bold text-xs text-pos-orange">{item.quantity}</span>
                      <Button variant="outline" size="icon" className="h-6 w-6 border-pos-white/20 text-pos-white" onClick={() => updateQuantity(item.id, 1)}>
                        <Plus className="h-3 w-3" />
                      </Button>
                    </div>
                    <div className="flex items-center gap-1">
                      <span className="text-[10px] text-pos-white/40">R$</span>
                      <Input
                        type="number"
                        step="0.01"
                        value={item.price}
                        onChange={(e) => updatePrice(item.id, parseFloat(e.target.value) || 0)}
                        className="h-6 w-20 text-xs px-1 text-right bg-pos-white/5 border-pos-white/15 text-pos-white"
                      />
                    </div>
                    <span className="text-xs font-bold text-pos-white min-w-[60px] text-right">R$ {(item.price * item.quantity).toFixed(2)}</span>
                    <Button variant="ghost" size="icon" className="h-6 w-6 text-red-400 hover:bg-red-500/10" onClick={() => {
                      removeItem(item.id);
                      if (cart.length === 1) { setStep("scan"); toast.info("Carrinho vazio — voltando pra Produtos"); }
                    }}>
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-lg font-bold mb-1 text-pos-white">Forma de Pagamento</h2>
                  <p className="text-sm text-pos-white/50">Formas de pagamento do Tiny ERP</p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-pos-white/50">Pagamento misto</span>
                  <Switch checked={useMultiPayment} onCheckedChange={(v) => { setUseMultiPayment(v); if (!v) setMultiPayments([]); }} />
                </div>
              </div>
              {loadingPayments ? (
                <div className="flex items-center justify-center py-12 text-pos-white/50">
                  <Loader2 className="h-6 w-6 animate-spin mr-2" /> Carregando formas de pagamento do Tiny...
                </div>
              ) : !useMultiPayment ? (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {paymentMethods.map(method => {
                      const isSelected = selectedPayment === method.id;
                      const lowerName = method.name.toLowerCase();
                      let Icon = CreditCard;
                      if (lowerName.includes('dinheiro')) Icon = Banknote;
                      else if (lowerName.includes('pix')) Icon = QrCode;
                      else if (lowerName.includes('crediário') || lowerName.includes('crediario')) Icon = FileText;
                      return (
                        <div key={method.id} className={cn(
                          "cursor-pointer rounded-xl border-2 p-6 flex flex-col items-center justify-center gap-3 transition-all hover:shadow-lg",
                          isSelected ? "border-pos-orange bg-pos-orange/10 shadow-[0_0_20px_hsl(25_100%_50%/0.15)]" : "border-pos-white/10 bg-pos-white/5 hover:border-pos-orange/30"
                        )} onClick={() => setSelectedPayment(method.id)}>
                          <div className={cn("p-3 rounded-xl transition-colors", isSelected ? "bg-pos-orange text-pos-black" : "bg-pos-white/10 text-pos-white/60")}>
                            <Icon className="h-6 w-6" />
                          </div>
                          <span className={cn("font-medium text-sm text-center", isSelected ? "text-pos-orange" : "text-pos-white/70")}>{method.name}</span>
                        </div>
                      );
                    })}
                  </div>
                  {(selectedPaymentName.toLowerCase().includes('crédito') || selectedPaymentName.toLowerCase().includes('credito') || selectedPaymentName.toLowerCase().includes('crediário') || selectedPaymentName.toLowerCase().includes('crediario')) && (
                    <div className="space-y-3 p-4 rounded-xl bg-pos-white/5 border border-pos-orange/20">
                      <Label className="text-pos-white">Parcelas</Label>
                      <Select value={installments} onValueChange={setInstallments}>
                        <SelectTrigger className="bg-pos-white/5 border-pos-orange/30 text-pos-white"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(n => (
                            <SelectItem key={n} value={String(n)}>{n}x de R$ {(totalWithDiscount / n).toFixed(2)}{n === 1 ? ' (à vista)' : ''}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  {/* gateway + vencimentos do crediário são renderizados abaixo (single e misto) */}
                  {selectedPaymentName.toLowerCase().includes('dinheiro') && (
                    <div className="space-y-3 p-4 rounded-xl bg-pos-white/5 border border-pos-orange/20">
                      <Label className="text-pos-white">Valor recebido</Label>
                      <Input type="number" value={cashReceived} onChange={e => setCashReceived(e.target.value)} placeholder="0,00" className="text-lg h-12 bg-pos-white/5 border-pos-orange/30 text-pos-white placeholder:text-pos-white/30" />
                      <div className="flex items-center justify-between text-sm">
                        <span className="text-pos-white/50">Troco:</span>
                        <span className="font-bold text-lg text-pos-orange">R$ {cashChange.toFixed(2)}</span>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="space-y-4">
                  {/* Multi-payment: add payment methods with amounts */}
                  <div className="space-y-2">
                    <div className="flex gap-2">
                      <Select value={multiPaymentMethodId} onValueChange={setMultiPaymentMethodId}>
                        <SelectTrigger className="flex-1 bg-pos-white/5 border-pos-orange/30 text-pos-white">
                          <SelectValue placeholder="Forma de pagamento" />
                        </SelectTrigger>
                        <SelectContent>
                          {paymentMethods.map(m => (
                            <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Input
                        type="number"
                        value={multiPaymentAmount}
                        onChange={e => setMultiPaymentAmount(e.target.value)}
                        placeholder="Valor R$"
                        className="w-32 bg-pos-white/5 border-pos-orange/30 text-pos-white placeholder:text-pos-white/30"
                      />
                    </div>
                    {/* Installments for credit/crediário in multi-payment */}
                    {(() => {
                      const selectedMethodName = paymentMethods.find(m => m.id === multiPaymentMethodId)?.name?.toLowerCase() || '';
                      if (selectedMethodName.includes('crédito') || selectedMethodName.includes('credito') || selectedMethodName.includes('crediário') || selectedMethodName.includes('crediario')) {
                        return (
                          <Select value={multiInstallments} onValueChange={setMultiInstallments}>
                            <SelectTrigger className="bg-pos-white/5 border-pos-orange/30 text-pos-white">
                              <SelectValue placeholder="Parcelas" />
                            </SelectTrigger>
                            <SelectContent>
                              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map(n => {
                                const amt = parseFloat(multiPaymentAmount) || 0;
                                return (
                                  <SelectItem key={n} value={String(n)}>
                                    {n}x {amt > 0 ? `de R$ ${(amt / n).toFixed(2)}` : ''}{n === 1 ? ' (à vista)' : ''}
                                  </SelectItem>
                                );
                              })}
                            </SelectContent>
                          </Select>
                        );
                      }
                      return null;
                    })()}
                    <Button
                      className="w-full bg-pos-orange text-pos-black hover:bg-pos-orange-muted font-bold"
                      onClick={() => {
                        if (!multiPaymentMethodId || !multiPaymentAmount) return;
                        const method = paymentMethods.find(m => m.id === multiPaymentMethodId);
                        if (!method) return;
                        const inst = parseInt(multiInstallments) || 1;
                        setMultiPayments(prev => [...prev, {
                          method_id: multiPaymentMethodId,
                          method_name: inst > 1 ? `${method.name} ${inst}x` : method.name,
                          amount: parseFloat(multiPaymentAmount) || 0,
                        }]);
                        setMultiPaymentMethodId("");
                        setMultiPaymentAmount("");
                        setMultiInstallments("1");
                      }}
                    >
                      <Plus className="h-4 w-4 mr-1" /> Adicionar
                    </Button>
                  </div>

                  {multiPayments.length > 0 && (
                    <div className="space-y-2">
                      {multiPayments.map((p, i) => (
                        <div key={i} className="flex items-center justify-between p-3 rounded-lg bg-pos-white/5 border border-pos-orange/20">
                          <div className="flex items-center gap-2">
                            <CreditCard className="h-4 w-4 text-pos-orange" />
                            <span className="text-sm text-pos-white">{p.method_name}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-pos-orange">R$ {p.amount.toFixed(2)}</span>
                            <Button variant="ghost" size="icon" className="h-6 w-6 text-red-400 hover:text-red-300" onClick={() => setMultiPayments(prev => prev.filter((_, idx) => idx !== i))}>
                              <Trash2 className="h-3 w-3" />
                            </Button>
                          </div>
                        </div>
                      ))}
                      <div className="flex items-center justify-between p-3 rounded-lg bg-pos-orange/10 border border-pos-orange/30">
                        <span className="text-sm text-pos-white/70">Total informado:</span>
                        <span className={cn("font-bold text-lg", multiPaymentsTotal === totalWithDiscount ? "text-green-400" : multiPaymentsTotal < totalWithDiscount ? "text-red-400" : "text-pos-orange")}>
                          R$ {multiPaymentsTotal.toFixed(2)}
                        </span>
                      </div>
                      {multiPaymentsTotal !== totalWithDiscount && (
                        <p className="text-xs text-red-400">
                          {multiPaymentsTotal < totalWithDiscount
                            ? `Faltam R$ ${(totalWithDiscount - multiPaymentsTotal).toFixed(2)} para completar o total`
                            : `Excede o total em R$ ${(multiPaymentsTotal - totalWithDiscount).toFixed(2)}`}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* 💳 Crediário — gateway + datas de vencimento (avulso e misto) */}
              {showCrediarioPanel && (
                <>
                  {!selectedCustomer?.id && (
                    <div className="p-4 rounded-xl border border-red-500/40 bg-red-500/10 space-y-2">
                      <p className="text-sm font-semibold text-red-300">
                        Crediário exige cliente vinculado ao pedido.
                      </p>
                      <p className="text-xs text-red-200/80">
                        Volte à etapa de identificação e selecione (ou cadastre) o cliente para concluir a venda.
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        className="h-9 border-red-400/40 text-red-200"
                        onClick={() => setStep("customer")}
                      >
                        Ir para identificação do cliente
                      </Button>
                    </div>
                  )}
                  <div className="space-y-4 p-6 rounded-xl bg-pos-white/5 border border-pos-orange/20">

                    <Label className="text-lg font-semibold text-pos-white">
                      Gateway do crediário <span className="text-red-400">*</span>
                    </Label>
                    {crediarioGateways.length === 0 ? (
                      <p className="text-sm text-pos-white/50 italic">Nenhum gateway cadastrado. Cadastre em Config → Gateways de Crediário.</p>
                    ) : (
                      <Select value={selectedCrediarioGateway} onValueChange={setSelectedCrediarioGateway}>
                        <SelectTrigger className="h-12 text-base bg-pos-white/5 border-pos-orange/30 text-pos-white">
                          <SelectValue placeholder="Selecione o gateway" />
                        </SelectTrigger>
                        <SelectContent>
                          {crediarioGateways.map(g => (
                            <SelectItem key={g.id} value={g.name} className="text-base">{g.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                    {!selectedCrediarioGateway && crediarioGateways.length > 0 && (
                      <p className="text-sm text-red-400">Selecione um gateway para finalizar a venda.</p>
                    )}
                  </div>
                  <POSCrediarioSchedule
                    amount={crediarioAmount}
                    count={crediarioCount}
                    showCountSelector={!singleIsCrediario}
                    onCountChange={setMultiCrediarioInstallments}
                    value={crediarioSchedule}
                    onChange={setCrediarioSchedule}
                  />
                </>
              )}


              {/* 🎟️ Vale-troca — resgatar voucher gerado em Trocas/Devoluções */}
              {showVoucherPanel && (
                <div className="space-y-3 p-4 rounded-xl bg-purple-500/5 border border-purple-500/30">
                  <Label className="text-pos-white flex items-center gap-2">
                    <Tag className="h-4 w-4 text-purple-300" /> Vale-troca — informe o código do voucher
                  </Label>
                  {voucherApplied ? (
                    <div className="flex items-center justify-between gap-2 rounded bg-purple-500/10 border border-purple-500/40 px-3 py-2">
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-purple-200 truncate">✓ {voucherApplied.codigo}</p>
                        <p className="text-[11px] text-pos-white/60">
                          Saldo R$ {voucherApplied.saldo.toFixed(2)}
                          {valeTrocaAmountRequired > 0 && ` · Usar R$ ${Math.min(voucherApplied.saldo, valeTrocaAmountRequired).toFixed(2)}`}
                        </p>
                      </div>
                      <button
                        onClick={() => { setVoucherApplied(null); setVoucherCodeInput(""); }}
                        className="text-red-400 text-xs px-2 hover:text-red-300"
                      >
                        Remover
                      </button>
                    </div>
                  ) : (
                    <div className="flex gap-2">
                      <Input
                        value={voucherCodeInput}
                        onChange={(e) => setVoucherCodeInput(e.target.value.toUpperCase())}
                        placeholder="Ex.: VC-2026-XXXX"
                        className="flex-1 uppercase bg-pos-white/5 border-purple-500/30 text-pos-white placeholder:text-pos-white/30"
                      />
                      <Button
                        size="sm"
                        className="bg-purple-500 hover:bg-purple-400 text-white"
                        onClick={applyVoucherForSale}
                        disabled={voucherLoading || !voucherCodeInput.trim()}
                      >
                        {voucherLoading ? "..." : "Aplicar"}
                      </Button>
                    </div>
                  )}
                  <p className="text-[10px] text-pos-white/40">
                    O código é gerado ao concluir uma troca/devolução com crédito ao cliente. Após finalizar a venda, o voucher é baixado por inteiro e não pode ser usado de novo.
                  </p>
                </div>
              )}

              {/* Discount Section */}
              <div className="space-y-3 p-4 rounded-xl bg-pos-white/5 border border-pos-orange/20">
                <Label className="text-pos-white flex items-center gap-2">
                  <Tag className="h-4 w-4 text-pos-orange" /> Desconto
                </Label>
                <div className="flex gap-2">
                  <Select value={discountType} onValueChange={(v: "value" | "percent") => setDiscountType(v)}>
                    <SelectTrigger className="w-24 bg-pos-white/5 border-pos-orange/30 text-pos-white">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="value">R$</SelectItem>
                      <SelectItem value="percent">%</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input
                    type="text"
                    inputMode="decimal"
                    value={discount}
                    onChange={e => {
                      // Allow only digits, comma and dot
                      const val = e.target.value.replace(/[^0-9.,]/g, '');
                      setDiscount(val);
                    }}
                    placeholder={discountType === "percent" ? "Ex: 10" : "Ex: 50"}
                    className="flex-1 bg-pos-white/5 border-pos-orange/30 text-pos-white placeholder:text-pos-white/30"
                  />
                </div>
                {discountValue > 0 && (
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-pos-white/50">Desconto aplicado:</span>
                    <span className="font-bold text-red-400">-R$ {discountValue.toFixed(2)}</span>
                  </div>
                )}
              </div>

              {/* Custo de Entrega Section */}
              <div className="space-y-3 p-4 rounded-xl bg-pos-white/5 border border-pos-orange/20">
                <div className="flex items-center justify-between">
                  <Label className="text-pos-white flex items-center gap-2">
                    <Truck className="h-4 w-4 text-pos-orange" /> Entrega (mototaxista / transportadora)
                  </Label>
                  <Switch checked={deliveryEnabled} onCheckedChange={(v) => { setDeliveryEnabled(v); if (!v) { setDeliveryProviderId(""); setDeliveryAmount(""); } }} />
                </div>
                {deliveryEnabled && (
                  <div className="space-y-3">
                    <p className="text-[11px] text-pos-white/40">O valor fica como "a pagar" ao entregador e aparece no Caixa da Loja.</p>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <Label className="text-pos-white/60 text-xs">Tipo</Label>
                        <Select value={deliveryType} onValueChange={(v) => { setDeliveryType(v as ProviderType); setDeliveryProviderId(""); }}>
                          <SelectTrigger className="bg-pos-white/5 border-pos-orange/30 text-pos-white"><SelectValue /></SelectTrigger>
                          <SelectContent>
                            <SelectItem value="mototaxi">🏍️ Mototaxista</SelectItem>
                            <SelectItem value="transportadora">🚚 Transportadora</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <div>
                        <Label className="text-pos-white/60 text-xs">Valor (R$)</Label>
                        <Input
                          type="number"
                          step="0.01"
                          value={deliveryAmount}
                          onChange={(e) => setDeliveryAmount(e.target.value)}
                          placeholder="0,00"
                          className="bg-pos-white/5 border-pos-orange/30 text-pos-white placeholder:text-pos-white/30"
                        />
                      </div>
                    </div>
                    <div>
                      <Label className="text-pos-white/60 text-xs">Entregador</Label>
                      <Select value={deliveryProviderId} onValueChange={setDeliveryProviderId}>
                        <SelectTrigger className="bg-pos-white/5 border-pos-orange/30 text-pos-white">
                          <SelectValue placeholder={deliveryProviders.filter(p => p.provider_type === deliveryType).length ? "Selecione o entregador..." : "Nenhum cadastrado deste tipo"} />
                        </SelectTrigger>
                        <SelectContent>
                          {deliveryProviders.filter(p => p.provider_type === deliveryType).map(p => (
                            <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {deliveryProviders.filter(p => p.provider_type === deliveryType).length === 0 && (
                        <p className="text-[10px] text-pos-white/40 mt-1">Cadastre entregadores em Config &gt; Prestadores de Serviço.</p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {step === "invoice" && isNewConditional && (
            <div className="p-6 space-y-6 overflow-auto">
              <div className="rounded-xl border-2 border-emerald-500/50 bg-emerald-500/10 p-6 text-center space-y-4">
                <div className="h-16 w-16 mx-auto rounded-full bg-emerald-500/20 flex items-center justify-center text-3xl">📦</div>
                <div>
                  <h3 className="text-xl font-bold text-pos-white">Condicional gerado!</h3>
                  <p className="text-pos-white/50 mt-1">
                    Produtos reservados (baixa de estoque). Ainda NÃO conta no faturamento —
                    finalize depois em <span className="text-emerald-300 font-semibold">Condicional → Finalizar</span>.
                  </p>
                </div>
                <div className="text-2xl font-bold text-emerald-400">R$ {totalWithDiscount.toFixed(2)}</div>
              </div>
              <Button
                className="w-full h-14 gap-2 text-base border-2 border-emerald-500/30 bg-pos-white/5 text-emerald-300 hover:bg-emerald-500/10"
                variant="outline"
                onClick={() => {
                  printConditionalReceipt({
                    storeName,
                    sellerName: sellers.find((s) => s.id === selectedSeller)?.name || "",
                    saleId: conditionalSaleId || saleResult?.sale_id,
                    items: cart.map((i) => ({ name: i.name, variant: i.variant, size: i.size, sku: i.sku, quantity: i.quantity, price: i.price })),
                    customer: selectedCustomer as any,
                  });
                }}
              >
                <Receipt className="h-5 w-5" /> Reimprimir comprovante
              </Button>
              <Button
                className="w-full h-14 gap-2 text-base bg-pos-orange text-pos-black hover:bg-pos-orange-muted font-bold"
                onClick={resetSale}
              >
                <ShoppingCart className="h-5 w-5" /> Nova venda
              </Button>
            </div>
          )}
          {step === "invoice" && !isNewConditional && (
            <div className="p-6 space-y-6 overflow-auto">
              <div className="rounded-xl border-2 border-pos-orange/50 bg-pos-orange/10 p-6 text-center space-y-4">
                <div className="h-16 w-16 mx-auto rounded-full bg-pos-orange/20 flex items-center justify-center">
                  <Check className="h-8 w-8 text-pos-orange" />
                </div>
                <div>
                  <h3 className="text-xl font-bold text-pos-white">Venda Finalizada!</h3>
                  <p className="text-pos-white/50 mt-1">Registrado no PDV</p>
                </div>
                <div className="text-2xl font-bold text-pos-orange">R$ {totalWithDiscount.toFixed(2)}</div>
                {discountValue > 0 && <p className="text-sm text-red-400">Desconto: -R$ {discountValue.toFixed(2)}</p>}
              </div>
              <div className="grid grid-cols-2 gap-3">
                {(() => {
                  const status = fiscalDoc?.status as string | undefined;
                  const authorized = status === 'authorized';
                  const contingencia = status === 'pending_sefaz';
                  const rejected = status === 'rejected';
                  const pending = status === 'pending';
                  const showEmit = !status || rejected;
                  const btnLabel = authorized ? 'NFC-e Autorizada ✓'
                    : contingencia ? 'Em contingência ⏳'
                    : pending ? 'Emitindo...'
                    : rejected ? 'Reemitir NFC-e'
                    : 'Emitir NFC-e';
                  return (
                    <>
                      <Button
                        className="h-14 gap-2 text-base border-2 border-pos-orange/30 bg-pos-white/5 text-pos-orange hover:bg-pos-orange/10"
                        variant="outline"
                        onClick={emitNfce}
                        disabled={emittingNfce || pending || authorized || contingencia}
                      >
                        {(emittingNfce || pending) ? <Loader2 className="h-5 w-5 animate-spin" /> : <Receipt className="h-5 w-5" />}
                        {btnLabel}
                      </Button>
                      {authorized && fiscalDoc?.danfe_url && (
                        <Button className="h-14 gap-2 text-base border-2 border-pos-orange/30 bg-pos-white/5 text-pos-orange hover:bg-pos-orange/10" variant="outline" onClick={() => {
                          void openFiscalDocument(fiscalDoc.danfe_url, { autoPrint: true }).catch((e) => {
                            toast.error(e?.message || 'Erro ao abrir DANFE');
                          });
                        }}>
                          <Printer className="h-5 w-5" /> Imprimir NFC-e
                        </Button>
                      )}
                      {authorized && fiscalDoc?.id && (
                        <Button className="h-14 gap-2 text-base col-span-2" variant="destructive" onClick={() => setCancelNfceOpen(true)}>
                          <AlertTriangle className="h-5 w-5" /> Cancelar NFC-e
                        </Button>
                      )}
                      {contingencia && (
                        <div className="col-span-2 rounded-lg bg-yellow-500/10 border border-yellow-500/30 p-3 text-sm text-yellow-300">
                          ⏳ SEFAZ indisponível. A venda foi concluída e a NFC-e será emitida automaticamente quando a SEFAZ voltar. O cliente receberá o link da nota por WhatsApp.
                        </div>
                      )}
                      {rejected && fiscalDoc?.rejection_message && (
                        <div className="col-span-2 rounded-lg bg-red-500/10 border border-red-500/30 p-3 text-xs text-red-300">
                          ❌ NFC-e rejeitada: {fiscalDoc.rejection_message}
                        </div>
                      )}
                    </>
                  );
                })()}

                {loyaltyConfig?.wheel_enabled && wheelSegments.length > 0 && !showWheel && (
                  <Button
                    className="h-14 gap-2 text-base bg-gradient-to-r from-yellow-400 via-orange-500 to-red-500 text-white font-bold col-span-2 hover:from-yellow-500 hover:via-orange-600 hover:to-red-600 shadow-lg"
                    onClick={() => setShowWheel(true)}
                  >
                    🎰 Girar Roleta de Prêmios
                  </Button>
                )}
                {showCrediarioPanel && saleResult?.sale_id && (
                  <Button
                    className="h-14 gap-2 text-xl col-span-2 border-2 border-amber-500/40 bg-amber-500/10 text-pos-white hover:bg-amber-500/20 font-bold"
                    variant="outline"
                    disabled={printingCarne}
                    onClick={async () => {
                      setPrintingCarne(true);
                      try {
                        const { printCarneForSale } = await import('@/lib/crediarioCarne');
                        const res = await printCarneForSale(saleResult.sale_id!, {
                          storeName,
                          customerName: selectedCustomer?.name || null,
                          customerPhone: (selectedCustomer as any)?.whatsapp || null,
                          customerCpf: (selectedCustomer as any)?.cpf || null,
                          orderLabel: saleResult?.tiny_order_number ? `Pedido #${saleResult.tiny_order_number}` : `Venda ${String(saleResult.sale_id).slice(0, 8).toUpperCase()}`,
                          saleDate: new Date().toISOString(),
                        });
                        if (!res.ok) toast.error(res.error || 'Não foi possível imprimir o carnê.');
                      } finally {
                        setPrintingCarne(false);
                      }
                    }}
                  >
                    {printingCarne ? <Loader2 className="h-5 w-5 animate-spin" /> : <Printer className="h-5 w-5" />}
                    Imprimir carnê de compra
                  </Button>
                )}
                <Button className="h-14 gap-2 text-base bg-pos-orange text-pos-black hover:bg-pos-orange-muted font-bold col-span-2" onClick={resetSale}>
                  <ShoppingCart className="h-5 w-5" /> Nova Venda
                </Button>
              </div>

              {fiscalDoc?.id && (
                <CancelFiscalDocDialog
                  open={cancelNfceOpen}
                  onOpenChange={setCancelNfceOpen}
                  fiscalDocumentId={fiscalDoc.id}
                  modelo={65}
                  numero={fiscalDoc.numero}
                />
              )}

              {/* Loyalty Screen (Slot -> Summary -> Prize) */}
              {showLoyaltyScreen && (
                <POSLoyaltyScreen
                  open={showLoyaltyScreen}
                  pointsEarned={earnedPoints}
                  totalPoints={loyaltyTotalPoints}
                  tiers={loyaltyTiers}
                  wonPrize={wonPrize}
                  wonCouponCode={wonCouponCode}
                  customerName={selectedCustomer?.name}
                  onClose={() => {
                    setShowLoyaltyScreen(false);
                  }}
                  onPrintNonFiscal={printNonFiscalReceipt}
                  onPrintFiscal={printFiscalReceipt}
                  onPrintGift={printGiftReceipt}
                  onRedeemPrize={async () => {
                    if (!wonPrize || !selectedCustomer?.whatsapp) return "";
                    const phone = selectedCustomer.whatsapp.replace(/\D/g, '');
                    const code = `FID-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;
                    
                    // Save prize
                    const prizeExpiry = new Date();
                    prizeExpiry.setDate(prizeExpiry.getDate() + 30);
                    await supabase.from('customer_prizes').insert({
                      customer_phone: phone,
                      customer_name: selectedCustomer.name || null,
                      customer_email: selectedCustomer.email || null,
                      store_id: storeId,
                      prize_label: wonPrize.prize_label,
                      prize_type: wonPrize.prize_type,
                      prize_value: wonPrize.prize_value,
                      coupon_code: code,
                      expires_at: prizeExpiry.toISOString(),
                      source: 'loyalty',
                    } as any);

                    // Deduct points
                    await supabase.from('customer_loyalty_points').update({
                      total_points: loyaltyTotalPoints - wonPrize.min_points,
                    } as any).eq('customer_phone', phone).eq('store_id', storeId);

                    await supabase.from('loyalty_points_log').insert({
                      customer_phone: phone,
                      store_id: storeId,
                      points: -wonPrize.min_points,
                      type: 'redeem',
                      description: `Prêmio: ${wonPrize.prize_label}`,
                    } as any);

                    setWonCouponCode(code);
                    return code;
                  }}
                />
              )}

              {/* Prize Wheel (events only) */}
              {showWheel && (
                <POSPrizeWheel
                  segments={wheelSegments}
                  storeId={storeId}
                  customerPhone={selectedCustomer?.whatsapp?.replace(/\D/g, '')}
                  customerName={selectedCustomer?.name}
                  customerEmail={selectedCustomer?.email}
                  onClose={() => setShowWheel(false)}
                />
              )}

              {/* Receipt Upload for non-cash payments */}
              {(() => {
                const payName = useMultiPayment
                  ? multiPayments.map(p => p.method_name).join(' + ')
                  : selectedPaymentName;
                const isCashOnly = payName.toLowerCase().includes('dinheiro') && !payName.includes('+');
                const needsReceipt = !isCashOnly && payName.length > 0;
                if (needsReceipt && !receiptDone && !showLoyaltyScreen) {
                  if (useMultiPayment && multiPayments.length > 0) {
                    const nonCash = multiPayments.filter(p => !p.method_name.toLowerCase().includes('dinheiro'));
                    if (nonCash.length > 0) {
                      return (
                        <div className="space-y-3">
                          {nonCash.map((p, i) => (
                            <POSReceiptUpload
                              key={i}
                              storeId={storeId}
                              cashRegisterId={currentRegisterId || undefined}
                              saleId={saleResult?.sale_id}
                              paymentMethodName={p.method_name}
                              amount={p.amount}
                              onDone={() => {
                                if (i === nonCash.length - 1) setReceiptDone(true);
                              }}
                            />
                          ))}
                        </div>
                      );
                    }
                  } else {
                    return (
                      <POSReceiptUpload
                        storeId={storeId}
                        cashRegisterId={currentRegisterId || undefined}
                        saleId={saleResult?.sale_id}
                        paymentMethodName={selectedPaymentName}
                        amount={totalWithDiscount}
                        onDone={() => setReceiptDone(true)}
                      />
                    );
                  }
                }
                return null;
              })()}
            </div>
          )}
        </div>

        {/* Right: Cart Summary (desktop only) */}
        <div className="hidden md:flex w-[280px] border-l border-pos-orange/20 bg-pos-black flex-col">
          <div className="p-3 border-b border-pos-orange/20">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShoppingCart className="h-4 w-4 text-pos-orange" />
                <span className="font-semibold text-sm text-pos-white">Resumo</span>
              </div>
              <Badge className="bg-pos-orange/20 text-pos-orange border-pos-orange/30">{totalItems} itens</Badge>
            </div>
          </div>
          <ScrollArea className="flex-1">
            <div className="p-3 space-y-1.5">
              {cart.map(item => (
                <div key={item.id} className="flex items-center justify-between py-1.5 text-sm">
                  <div className="flex-1 min-w-0">
                    <p className="truncate font-medium text-xs text-pos-white">{item.name}</p>
                    <p className="text-[10px] text-pos-white/40">{item.quantity}x R$ {item.price.toFixed(2)}</p>
                  </div>
                  <span className="font-semibold text-xs ml-2 text-pos-white">R$ {(item.price * item.quantity).toFixed(2)}</span>
                </div>
              ))}
            </div>
          </ScrollArea>
          <div className="border-t border-pos-orange/20 p-3 space-y-2">
            {selectedSeller && (
              <div className="flex items-center gap-2 text-xs text-pos-white/50">
                <Users className="h-3 w-3" />{sellers.find(s => s.id === selectedSeller)?.name}
              </div>
            )}
            {selectedCustomer && (
              <div className="flex items-center gap-2 text-xs text-pos-white/50">
                <User className="h-3 w-3" />{selectedCustomer.name}
              </div>
            )}
            {useMultiPayment && multiPayments.length > 0 ? (
              <div className="space-y-1">
                {multiPayments.map((p, i) => (
                  <div key={i} className="flex items-center gap-2 text-xs text-pos-white/50">
                    <CreditCard className="h-3 w-3" />{p.method_name}: R$ {p.amount.toFixed(2)}
                  </div>
                ))}
              </div>
            ) : selectedPayment ? (
              <div className="flex items-center gap-2 text-xs text-pos-white/50">
                <CreditCard className="h-3 w-3" />{selectedPaymentName}
              </div>
            ) : null}
            <Separator className="bg-pos-orange/20" />
            <div className="flex items-center justify-between">
              <span className="text-sm text-pos-white/50">Subtotal</span>
              <span className="text-sm text-pos-white/50">R$ {subtotal.toFixed(2)}</span>
            </div>
            {discountValue > 0 && (
              <div className="flex items-center justify-between">
                <span className="text-sm text-red-400">Desconto</span>
                <span className="text-sm text-red-400">-R$ {discountValue.toFixed(2)}</span>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="text-sm font-bold text-pos-white">Total</span>
              <span className="font-bold text-lg text-pos-orange">R$ {totalWithDiscount.toFixed(2)}</span>
            </div>
            {step === "payment" && (
              selectedCustomer ? (
                <div className="flex items-center gap-2 text-xs text-emerald-400">
                  <User className="h-3 w-3" /> Cliente: {selectedCustomer.name}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setStep("customer")}
                  className="flex w-full items-center gap-2 text-xs text-amber-400 hover:underline"
                >
                  <User className="h-3 w-3" /> Cliente não identificado — toque para selecionar
                </button>
              )
            )}
            <Button
              className="w-full h-12 text-sm gap-2 bg-pos-orange text-pos-black hover:bg-pos-orange-muted font-bold"
              disabled={cart.length === 0 || finalizingSale || (step === "scan" && !scanConferenceOk)}
              onClick={handlePrimaryAction}
            >
              {finalizingSale ? (
                <><Loader2 className="h-4 w-4 animate-spin" /> {primaryActionLabel}</>
              ) : step === "invoice" ? (
                <><ShoppingCart className="h-4 w-4" /> {primaryActionLabel}</>
              ) : (step === "payment" || (isNewConditional && step === "customer")) ? (
                <><Check className="h-4 w-4" /> {primaryActionLabel}</>
              ) : step === "scan" && !scanConferenceOk ? (
                <><AlertTriangle className="h-4 w-4" /> {primaryActionLabel}</>
              ) : (
                <>{primaryActionLabel} <ChevronRight className="h-4 w-4" /></>
              )}
            </Button>
          </div>
        </div>
      </div>

      {/* Mobile: Fixed bottom cart bar */}
      <div className="md:hidden flex-shrink-0 border-t border-pos-orange/20 bg-pos-black p-2 safe-area-pb">
        <div className="flex items-center gap-3">
          {selectedSeller && (
            <div className="flex items-center gap-1 text-[10px] text-pos-white/50">
              <Users className="h-3 w-3" /> {sellers.find(s => s.id === selectedSeller)?.name}
            </div>
          )}
          <div className="flex-1" />
          <div className="text-right mr-2">
            <p className="text-[10px] text-pos-white/50">Subtotal</p>
            <p className="font-bold text-pos-white text-sm">Total <span className="text-pos-orange">R$ {totalWithDiscount.toFixed(2)}</span></p>
          </div>
          <Button
            className="h-12 px-4 text-sm gap-1 bg-pos-orange text-pos-black hover:bg-pos-orange-muted font-bold"
            disabled={cart.length === 0 || finalizingSale || (step === "scan" && !scanConferenceOk)}
            onClick={handlePrimaryAction}
          >
            {finalizingSale ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : step === "invoice" ? (
              <><ShoppingCart className="h-4 w-4" /> {primaryActionLabel}</>
            ) : (step === "payment" || (isNewConditional && step === "customer")) ? (
              <><Check className="h-4 w-4" /> {primaryActionLabel}</>
            ) : step === "scan" && !scanConferenceOk ? (
              <><AlertTriangle className="h-4 w-4" /> {primaryActionLabel}</>
            ) : (
              <>{primaryActionLabel} <ChevronRight className="h-4 w-4" /></>
            )}
          </Button>
        </div>
      </div>

      {/* Camera Overlay (not Dialog - avoids DOM conflicts with html5-qrcode) */}
      {showCamera && (
        <div className="fixed inset-0 z-50 bg-pos-black/95 flex flex-col items-center justify-center p-4">
          <div className="w-full max-w-md space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-pos-white font-bold flex items-center gap-2">
                <Camera className="h-5 w-5 text-pos-orange" /> Scanner de Código de Barras
              </h3>
            </div>
            <POSBarcodeScanner
              onScan={(code) => {
                setBarcodeInput(code);
                handleBarcodeScan(code);
              }}
              onClose={() => setShowCamera(false)}
            />
          </div>
        </div>
      )}

      {/* Customer Form Dialog */}
      <POSCustomerForm
        open={showCustomerForm}
        onOpenChange={setShowCustomerForm}
        existingCustomer={selectedCustomer}
        onSaved={async (customer) => {
          // Fetch full customer data to preserve all fields
          const { data } = await supabase
            .from('pos_customers')
            .select('*')
            .eq('id', customer.id)
            .single();
          setSelectedCustomer(data || customer);
          setShowCustomerForm(false);
        }}
      />
    </div>
  );
}
