import { resolveSelfServiceInstallments, DEFAULT_INSTALLMENT_CONFIG } from "@/lib/installmentRules";
import { LiveInstallmentPreselect } from "@/components/events/LiveInstallmentPreselect";
import { useState, useEffect, useRef } from "react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, Send, Save, Copy, Search, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { DbOrder } from "@/types/database";
import { normalizeBRPhone } from "@/lib/phoneUtils";
import { ensureEventShippingOnOrder } from "@/lib/eventShipping";
import { cn } from "@/lib/utils";
import { formatCpf, isValidCpf, onlyDigitsCpf } from "@/lib/cpfUtils";
import { ChatPixButton } from "@/components/ChatPixButton";
import type { PixSendChannel } from "@/lib/pix/sendPixMessages";
import { SplitPaymentSetupButton } from "@/components/checkout/SplitPaymentSetupButton";
import { SplitPartsSummary } from "@/components/checkout/SplitPartsSummary";
import { getOrderFinalValue } from "@/lib/orderTotal";
import { posSendText } from "@/lib/pos/posWhatsappSend";
import { OrderCashbackBox } from "@/components/events/OrderCashbackBox";
import { OrderVoucherBox } from "@/components/events/OrderVoucherBox";
import { CustomerActivePrizesBox } from "@/components/prizes/CustomerActivePrizes";
import { useEventStore } from "@/stores/eventStore";
import { useDbOrderStore } from "@/stores/dbOrderStore";
import type { VoucherWriteResult } from "@/lib/vouchers";
import { liveStaffCartLink, loadSelfServiceDraftRow, mergeSelfServiceDraft, selfServiceDraftMatch, selfServiceDraftPhoneKey } from "@/lib/selfServiceStaff";
import { PurchaseBanControls } from '@/components/chat/PurchaseBanControls';
import { reuseLiveRegistration } from '@/lib/liveRegistrationGate';
import { LivePhonesBox } from '@/components/events/LivePhonesBox';
import { setLiveCustomerPhone } from '@/lib/liveCustomerPhones';

/** Envia pela instância configurada na Live (nunca pela Z-API padrão, que pode estar vencida). */
async function sendViaLiveInstance(eventId: string | null | undefined, phone: string, message: string) {
  let numberId: string | null = null;
  if (eventId) {
    const { data: ev } = await supabase.from("events").select("wa_initial_number_id").eq("id", eventId).maybeSingle();
    numberId = (ev as any)?.wa_initial_number_id || null;
  }
  if (!numberId) throw new Error("A live não tem instância de WhatsApp configurada (etapa MENSAGEM).");
  const { data: num } = await supabase.from("whatsapp_numbers_safe" as any).select("provider").eq("id", numberId).maybeSingle();
  await posSendText({ provider: (num as any)?.provider, phone, message, numberId });
}

/** CEP visual: 00000-000. */
function formatCep(value?: string | null): string {
  const d = String(value ?? "").replace(/\D/g, "").slice(0, 8);
  return d.length > 5 ? `${d.slice(0, 5)}-${d.slice(5)}` : d;
}

/** Telefone BR visual: (11) 96913-0022 (ou (11) 3691-0022 com 10 dígitos). */
function formatBRPhone(value?: string | null): string {
  let d = String(value ?? "").replace(/\D/g, "");
  if (d.startsWith("55") && d.length > 11) d = d.slice(2); // DDI colado no cadastro
  d = d.slice(0, 11);
  if (d.length <= 2) return d.length ? `(${d}` : "";
  const ddd = d.slice(0, 2);
  const rest = d.slice(2);
  if (rest.length <= 4) return `(${ddd}) ${rest}`;
  const split = rest.length > 8 ? 5 : 4;
  return `(${ddd}) ${rest.slice(0, split)}-${rest.slice(split)}`;
}

/** Cadastro considerado "aproveitável": tem nome, CPF e endereço real (sem placeholders). */
function isRegUsable(r: any): boolean {
  const txt = (v: any) => String(v || "").trim();
  const cep = txt(r?.cep).replace(/\D/g, "");
  return Boolean(
    txt(r?.full_name) &&
      txt(r?.cpf).replace(/\D/g, "").length === 11 &&
      cep && cep !== "00000000" &&
      txt(r?.address) && txt(r?.address) !== "Pendente" &&
      txt(r?.city) && txt(r?.city) !== "Pendente",
  );
}

interface CustomerFichaDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  order: DbOrder;
}

export interface CustomerFichaPanelProps {
  order: DbOrder;
  /** Chamado ao clicar no X (modo painel lateral). */
  onClose?: () => void;
  className?: string;
  /** Canal de envio da conversa aberta ao lado — habilita "Enviar PIX na conversa". */
  getPixChannel?: () => PixSendChannel | null;
}

type Form = {
  full_name: string;
  cpf: string;
  email: string;
  whatsapp: string;
  cep: string;
  address: string;
  address_number: string;
  complement: string;
  neighborhood: string;
  city: string;
  state: string;
};

const EMPTY: Form = {
  full_name: "",
  cpf: "",
  email: "",
  whatsapp: "",
  cep: "",
  address: "",
  address_number: "",
  complement: "",
  neighborhood: "",
  city: "",
  state: "",
};

/** Campos do rascunho do autoatendimento que espelham na ficha (sem o WhatsApp). */
const DRAFT_KEYS: (keyof Form)[] = [
  "full_name", "cep", "address", "address_number", "complement",
  "neighborhood", "city", "state", "cpf", "email",
];

/**
 * Conteúdo da ficha do cliente SEM o Dialog — usado tanto no modal clássico
 * quanto no painel lateral lado a lado com o chat (WhatsAppChatDialog).
 */
export function CustomerFichaPanel({ order, onClose, className, getPixChannel }: CustomerFichaPanelProps) {
  const [form, setForm] = useState<Form>(EMPTY);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const [copying, setCopying] = useState(false);
  const [fetchingCep, setFetchingCep] = useState(false);
  const [livePhones, setLivePhones] = useState<{ phones: string[]; principal: string | null; available: boolean; conflict: boolean; needsCopy: boolean }>({ phones: [], principal: null, available: false, conflict: false, needsCopy: false });
  const [reusingRegistration, setReusingRegistration] = useState(false);
  /** Qual link os botões usam: checkout do pedido ou área de membros autenticada. */
  const [linkMode, setLinkMode] = useState<"checkout" | "member" | "live">("member");
  const event = useEventStore((s) => s.events.find((e) => e.id === order.event_id));
  const [eventInstallments, setEventInstallments] = useState<{ max: number | null; min: number | null } | null>(null);
  useEffect(() => {
    if (!order.event_id) { setEventInstallments(null); return; }
    let cancelled = false;
    supabase.from("events").select("installment_max, installment_min_value").eq("id", order.event_id).maybeSingle()
      .then(({ data }) => { if (!cancelled) setEventInstallments(data ? { max: (data as any).installment_max ?? null, min: (data as any).installment_min_value ?? null } : null); });
    return () => { cancelled = true; };
  }, [order.event_id]);
  const liveCartLink = liveStaffCartLink(event as (typeof event & { operation_mode?: string; self_service_slug?: string }), order.id);
  const lastDraftRef = useRef<Record<string, string> | null>(null);
  const draftSourceRef = useRef<"order" | "phone" | null>(null);
  const sellerTouchedRef = useRef<Set<string>>(new Set());
  const loadVersionRef = useRef(0);
  useEffect(() => { setLinkMode(liveCartLink ? "live" : "member"); }, [order.id, liveCartLink]);

  // Conversas da Central da Live sem pedido usam um id virtual ("live-conv-<fone>"),
  // que não é UUID — nesse caso a ficha só pode ser preenchida após criar o pedido.
  const isRealOrder = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    String(order.id),
  );

  const paymentLink = `https://checkout.bananacalcados.com.br/checkout/order/${order.id}?step=3`;

  useEffect(() => {
    const version = ++loadVersionRef.current;
    sellerTouchedRef.current = new Set();
    lastDraftRef.current = null;
    setLivePhones({ phones: [], principal: null, available: false, conflict: false, needsCopy: false });
    (async () => {
      setLoading(true);
      try {
        // 1. Cadastro DESTE pedido (mesmo parcial) — nunca é descartado.
        const { data: reg } = isRealOrder
          ? await supabase
              .from("customer_registrations")
              .select("full_name,cpf,email,whatsapp,cep,address,address_number,complement,neighborhood,city,state")
              .eq("order_id", order.id)
              .maybeSingle()
          : { data: null as any };

        const clean = (v: any) => {
          const s = String(v ?? "").trim();
          if (!s || s === "Pendente" || s === "0" || s === "00000000") return "";
          return s;
        };
        const fromRow = (r: any): Form => ({
          full_name: clean(r?.full_name),
          cpf: formatCpf(clean(r?.cpf)),
          email: clean(r?.email),
          whatsapp: formatBRPhone(clean(r?.whatsapp)),
          cep: formatCep(clean(r?.cep)),
          address: clean(r?.address),
          address_number: clean(r?.address_number),
          complement: clean(r?.complement),
          neighborhood: clean(r?.neighborhood),
          city: clean(r?.city),
          state: clean(r?.state),
        });

        const base = reg ? fromRow(reg) : { ...EMPTY };

        // 2. Cliente recorrente: só preenche os campos que ficaram vazios.
        const needsFill = !isRegUsable(reg);
        if (needsFill && (order.customer_id || order.customer?.whatsapp)) {
          let prev: any = null;
          if (order.customer_id) {
            const { data } = await supabase
              .rpc("get_customer_checkout_prefill" as any, { p_customer_id: order.customer_id });
            prev = data || null;
          }
          if (!prev && order.customer?.whatsapp) {
            const { data } = await supabase
              .rpc("find_customer_prefill_by_phone" as any, { p_phone: order.customer.whatsapp });
            prev = data || null;
          }
          if (prev) {
            const p = fromRow(prev);
            (Object.keys(base) as (keyof Form)[]).forEach((k) => {
              if (!base[k] && p[k]) base[k] = p[k];
            });
          }
        }

        // 3. Ficha salva SEM pedido fica no cadastro unificado (CRM) — preenche
        //    tanto conversas sem pedido quanto pedidos cujo cadastro ainda é parcial.
        const stillEmpty = !isRegUsable(base as any);
        if (stillEmpty) {
          const ig = String(order.customer?.instagram_handle || "")
            .replace(/^@/, "")
            .trim()
            .toLowerCase();
          const phone8 = String(order.customer?.whatsapp || "").replace(/\D/g, "").slice(-8);
          const orParts: string[] = [];
          if (ig) orParts.push(`instagram_handle.ilike.${ig}`);
          if (phone8.length === 8) orParts.push(`phone_suffix8.eq.${phone8}`);
          if (orParts.length) {
            const { data: cu } = await supabase
              .from("customers_unified")
              .select(
                "name,cpf,email,phone_e164,cep,address,address_number,complement,neighborhood,city,state",
              )
              .or(orParts.join(","))
              .order("updated_at", { ascending: false })
              .limit(1)
              .maybeSingle();
            if (cu) {
              const p = fromRow({
                full_name: cu.name,
                cpf: cu.cpf,
                email: cu.email,
                whatsapp: cu.phone_e164,
                cep: cu.cep,
                address: cu.address,
                address_number: cu.address_number,
                complement: cu.complement,
                neighborhood: cu.neighborhood,
                city: cu.city,
                state: cu.state,
              });
              (Object.keys(base) as (keyof Form)[]).forEach((k) => {
                if (!base[k] && p[k]) base[k] = p[k];
              });
            }
          }
        }

        if (!base.whatsapp) base.whatsapp = formatBRPhone(order.customer?.whatsapp || "");

        // 4. Rascunho do autoatendimento (cliente digitando na página da live
        //    neste momento) tem prioridade sobre o que estava salvo.
        const draftKey = selfServiceDraftPhoneKey(order.customer?.whatsapp || base.whatsapp);
        if (order.event_id && (isRealOrder || draftKey)) {
          const dr = await loadSelfServiceDraftRow(supabase as any, order.event_id, isRealOrder ? String(order.id) : null, draftKey);
          const draft = (dr as any)?.form_draft as Record<string, string> | null;
          if (!base.whatsapp && (dr as any)?.entered_phone) base.whatsapp = formatBRPhone((dr as any).entered_phone);
          if (draft) {
            for (const k of DRAFT_KEYS) {
              const v = String(draft[k] ?? "");
              if (v) (base as any)[k] = v;
            }
          }
        }

        if (version !== loadVersionRef.current) return;
        if (order.customer_id && order.event_id) {
          const { data: lifetime } = await supabase.rpc("live_registration_lifetime_ficha", { p_customer_id: order.customer_id, p_order_id: isRealOrder ? order.id : null });
          if (version !== loadVersionRef.current) return;
          if (lifetime && typeof lifetime === "object" && !Array.isArray(lifetime)) {
            const row = lifetime as Record<string, unknown>;
            setLivePhones({ phones: Array.isArray(row.phones) ? row.phones.filter((value): value is string => typeof value === "string") : [], principal: typeof row.principal === "string" ? row.principal : null, available: row.available === true, conflict: row.conflict === true, needsCopy: row.needs_copy === true });
          }
        }
        setForm((current) => {
          for (const key of sellerTouchedRef.current) {
            if (key in base) base[key as keyof Form] = current[key as keyof Form];
          }
          return lastDraftRef.current ? mergeSelfServiceDraft(base, lastDraftRef.current, DRAFT_KEYS, sellerTouchedRef.current) : base;
        });
      } catch (e) {
        console.error("[CustomerFicha] load error:", e);
      } finally {
        if (version === loadVersionRef.current) setLoading(false);
      }
    })();
    return () => { loadVersionRef.current++; };
  }, [order.id, order.event_id, order.customer_id, order.customer?.whatsapp, isRealOrder]);

  // Espelho em tempo real: enquanto a cliente digita no formulário da página
  // da live (modo autoatendimento), os campos aparecem aqui. Atualiza qualquer
  // campo que a vendedora NÃO editou manualmente — inclusive os que já vieram
  // preenchidos do cadastro.
  useEffect(() => {
    const eventId = order.event_id;
    const key = selfServiceDraftPhoneKey(order.customer?.whatsapp);
    if (!eventId || (!isRealOrder && !key)) return;
    draftSourceRef.current = null;
    const applyDraft = (row: any) => {
      const match = selfServiceDraftMatch(row, isRealOrder ? String(order.id) : null, key);
      if (!match || !row?.form_draft) return;
      // Cadastro ligado ao pedido não é sobrescrito por outro só do telefone.
      if (match === "phone" && draftSourceRef.current === "order") return;
      draftSourceRef.current = match;
      const draft = row.form_draft as Record<string, string>;
      setForm((cur) => mergeSelfServiceDraft(cur, draft, DRAFT_KEYS, sellerTouchedRef.current));
      lastDraftRef.current = draft;
    };
    const channel = supabase
      .channel(`ficha-draft-${order.id}-${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "live_selfservice_accesses", filter: `event_id=eq.${eventId}` }, (p) => applyDraft(p.new))
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "live_selfservice_accesses", filter: `event_id=eq.${eventId}` }, (p) => applyDraft(p.new))
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [order.id, order.event_id, order.customer?.whatsapp, isRealOrder]);


  const handleChange = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    sellerTouchedRef.current.add(k);
    setForm((p) => ({ ...p, [k]: e.target.value }));
  };

  // CPF: máscara automática (000.000.000-00) + aviso quando o número é inválido.
  // CPF errado é a causa nº 1 de recusa do gateway ("validation_error | customer | Invalid CPF").
  const handleCpfChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    sellerTouchedRef.current.add("cpf");
    setForm((p) => ({ ...p, cpf: formatCpf(e.target.value) }));
  };

  const cpfDigits = onlyDigitsCpf(form.cpf);
  const cpfInvalid = cpfDigits.length > 0 && !isValidCpf(cpfDigits);

  const lookupCep = async (rawCep: string) => {
    const digits = rawCep.replace(/\D/g, "");
    if (digits.length !== 8) return;
    setFetchingCep(true);
    try {
      const res = await fetch(`https://viacep.com.br/ws/${digits}/json/`);
      const data = await res.json();
      if (!data.erro) {
        ["address", "neighborhood", "city", "state"].forEach((k) => sellerTouchedRef.current.add(k));
        setForm((p) => ({
          ...p,
          address: data.logradouro || p.address,
          neighborhood: data.bairro || p.neighborhood,
          city: data.localidade || p.city,
          state: data.uf || p.state,
        }));
      } else {
        toast.error("CEP não encontrado");
      }
    } catch {
      toast.error("Erro ao buscar CEP");
    } finally {
      setFetchingCep(false);
    }
  };

  const handleCepChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    sellerTouchedRef.current.add("cep");
    const value = formatCep(e.target.value);
    setForm((p) => ({ ...p, cep: value }));
    if (value.replace(/\D/g, "").length === 8) lookupCep(value);
  };

  // WhatsApp: máscara automática (11) 96913-0022, aceitando 10 ou 11 dígitos.
  const handlePhoneChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    sellerTouchedRef.current.add("whatsapp");
    setForm((p) => ({ ...p, whatsapp: formatBRPhone(e.target.value) }));
  };

  const phoneDigits = form.whatsapp.replace(/\D/g, "");
  const phoneInvalid = phoneDigits.length > 0 && phoneDigits.length < 10;
  const cepDigits = form.cep.replace(/\D/g, "");
  const cepInvalid = cepDigits.length > 0 && cepDigits.length < 8;


  /** Conversa sem pedido: salva a ficha no cadastro unificado (CRM) da cliente. */
  const handleSaveWithoutOrder = async () => {
    if (cpfInvalid) {
      toast.error("CPF inválido — corrija antes de salvar.");
      return;
    }
    if (phoneInvalid) {
      toast.error("WhatsApp incompleto — informe DDD + número.");
      return;
    }
    setSaving(true);
    try {
      const ig = String(order.customer?.instagram_handle || "")
        .replace(/^@/, "")
        .trim()
        .toLowerCase();
      const phone = normalizeBRPhone(form.whatsapp || order.customer?.whatsapp || "");
      const phone8 = String(phone || form.whatsapp || "").replace(/\D/g, "").slice(-8);
      if (!ig && phone8.length !== 8) {
        toast.error("Informe ao menos o WhatsApp da cliente para salvar a ficha.");
        return;
      }

      const values = {
        name: form.full_name.trim() || null,
        cpf: form.cpf.replace(/\D/g, "") || null,
        email: form.email.trim() || null,
        cep: form.cep.replace(/\D/g, "") || null,
        address: form.address.trim() || null,
        address_number: form.address_number.trim() || null,
        complement: form.complement.trim() || null,
        neighborhood: form.neighborhood.trim() || null,
        city: form.city.trim() || null,
        state: form.state.trim().toUpperCase() || null,
      };

      const orParts: string[] = [];
      if (ig) orParts.push(`instagram_handle.ilike.${ig}`);
      if (phone8.length === 8) orParts.push(`phone_suffix8.eq.${phone8}`);
      const { data: existing, error: findErr } = await supabase
        .from("customers_unified")
        .select("id")
        .or(orParts.join(","))
        .limit(1)
        .maybeSingle();
      if (findErr) throw findErr;

      if (existing) {
        const { error } = await supabase
          .from("customers_unified")
          .update({
            ...values,
            ...(ig ? { instagram_handle: ig } : {}),
            ...(phone ? { phone_e164: phone, phone_suffix8: phone8 } : {}),
          })
          .eq("id", existing.id);
        if (error) throw error;
      } else {
        const { error } = await supabase.from("customers_unified").insert({
          instagram_handle: ig || null,
          phone_e164: phone || null,
          phone_suffix8: phone8.length === 8 ? phone8 : null,
          ...values,
        });
        if (error) throw error;
      }

      toast.success("Ficha salva no cadastro da cliente — será aproveitada quando o pedido for criado");
    } catch (e: any) {
      console.error(e);
      toast.error(`Erro ao salvar ficha: ${e?.message || e}`);
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    if (!isRealOrder) {
      await handleSaveWithoutOrder();
      return;
    }
    if (cpfInvalid) {
      toast.error("CPF inválido — corrija antes de salvar (o cartão é recusado com CPF errado).");
      return false;
    }
    setSaving(true);
    try {
      const payload = {
        order_id: order.id,
        full_name: form.full_name.trim(),
        cpf: form.cpf.replace(/\D/g, ""),
        email: form.email.trim(),
        whatsapp: form.whatsapp.replace(/\D/g, ""),
        cep: form.cep.replace(/\D/g, "") || "00000000",
        address: form.address.trim() || "Pendente",
        address_number: form.address_number.trim() || "0",
        complement: form.complement.trim(),
        neighborhood: form.neighborhood.trim() || "Pendente",
        city: form.city.trim() || "Pendente",
        state: (form.state.trim().toUpperCase() || "MG"),
        ...(order.customer_id ? { customer_id: order.customer_id } : {}),
      };

      const { error } = await supabase
        .from("customer_registrations")
        .upsert(payload, { onConflict: "order_id" });
      if (error) throw error;

      // A equipe corrigiu o WhatsApp na ficha de um pedido da live: a conversa
      // e o cartão passam para esse número (o anterior fica guardado).
      const typedPhone = normalizeBRPhone(form.whatsapp);
      if (sellerTouchedRef.current.has("whatsapp") && order.event_id && order.customer_id && phoneDigits.length >= 10
        && typedPhone !== normalizeBRPhone(order.customer?.whatsapp || "")) {
        try {
          const moved = await setLiveCustomerPhone(order.customer_id, typedPhone, order.id);
          useDbOrderStore.setState((state) => ({
            orders: state.orders.map((o) => o.customer_id === order.customer_id && o.customer
              ? { ...o, customer: { ...o.customer, whatsapp: moved.phone, other_phones: moved.other_phones.length ? moved.other_phones : null } as typeof o.customer }
              : o),
          }));
          sellerTouchedRef.current.delete("whatsapp");
          toast.success("A conversa da cliente passou para o número novo. O anterior ficou guardado na ficha.");
          if (moved.shared_with.length) toast.warning(`Esse número também está em ${moved.shared_with.join(", ")}. Confira se é a mesma pessoa.`);
        } catch (phoneError) {
          toast.error(`Ficha salva, mas o número da conversa não foi trocado: ${phoneError instanceof Error ? phoneError.message : "tente pelo quadro Telefones da cliente"}`);
        }
      }

      // Frete: garante a regra do evento (valor fixo / grátis acima de X) no pedido,
      // já que ao ir direto para o pagamento a etapa de frete é pulada.
      const subtotal = (order.products || []).reduce(
        (acc: number, p: any) => acc + Number(p.price || 0) * Number(p.quantity || 1),
        0,
      );
      // A regra de frete grátis do evento considera o valor COM desconto.
      const discountAmount = order.discount_type && order.discount_value
        ? order.discount_type === "percentage"
          ? subtotal * (Number(order.discount_value) / 100)
          : Number(order.discount_value)
        : 0;
      const applied = await ensureEventShippingOnOrder({
        orderId: order.id,
        eventId: order.event_id,
        subtotal: Math.max(0, subtotal - discountAmount),
        currentShippingCost: order.shipping_cost,
        currentFreeShipping: order.free_shipping,
      });

      toast.success(
        applied
          ? applied.freeShipping
            ? "Ficha salva — frete grátis aplicado (regra do evento)"
            : `Ficha salva — frete de R$ ${applied.shippingCost.toFixed(2)} aplicado ao pedido`
          : "Ficha do cliente salva com sucesso",
      );
      return true;
    } catch (e: any) {
      console.error(e);
      toast.error(`Erro ao salvar ficha: ${e?.message || e}`);
      return false;
    } finally {
      setSaving(false);
    }
  };

  /** Link autenticado da Área de Membros para o telefone da cliente. */
  const buildMemberAreaLink = async (): Promise<string> => {
    const phone = normalizeBRPhone(form.whatsapp || order.customer?.whatsapp || "");
    if (!phone) throw new Error("WhatsApp do cliente não informado");
    const { data, error } = await supabase.functions.invoke("issue-member-magic-link", {
      body: { phone, orderId: order.id },
    });
    if (error) throw error;
    const url = (data as { url?: string } | null)?.url;
    if (!url) throw new Error("Não foi possível gerar o link da área de membros");
    return url;
  };

  const handleCopyLink = async () => {
    setCopying(true);
    try {
      const link = linkMode === "live" ? liveCartLink : linkMode === "member" ? await buildMemberAreaLink() : paymentLink;
      if (!link) throw new Error("Carrinho da live indisponível para este pedido.");
      try {
        await navigator.clipboard.writeText(link);
        toast.success(
          linkMode === "member"
            ? "Link da área de membros (já autenticado) copiado!"
            : "Link de pagamento copiado!",
        );
      } catch {
        window.prompt("Copie o link:", link);
      }
    } catch (e: any) {
      toast.error(`Erro ao gerar link: ${e?.message || e}`);
    } finally {
      setCopying(false);
    }
  };

  const handleSendPaymentLink = async () => {
    const phone = normalizeBRPhone(form.whatsapp || order.customer?.whatsapp || "");
    if (!phone) {
      toast.error("WhatsApp do cliente não informado");
      return;
    }
    setSending(true);
    try {
      // Save first to ensure pre-fill works
      if (!(await handleSave())) return;

      // Envio manual: não depende de código/automação e não confirma a identidade.
      if (linkMode === "live") {
        if (!liveCartLink) throw new Error("Carrinho da live indisponível para este pedido.");
        const greet = order.customer?.instagram_handle || form.full_name.split(" ")[0] || "";
        const message = `Olá ${greet}! 🍌\n\nSegue o link do seu carrinho da live:\n\n${liveCartLink}\n\nDaqui há pouco volto pra ver se deu certo o pagamento, ta bom?`;
        const channel = getPixChannel?.();
        if (channel && !["instagram", "messenger"].includes(channel.provider)) {
          const messageId = await channel.sendText(message);
          await channel.persist({ message, message_id: messageId });
        } else {
          await sendViaLiveInstance(order.event_id, phone, message);
        }
        // Marca o envio manual para os lembretes de pagamento da live começarem a contar.
        await supabase
          .from("orders")
          .update({ live_followup_cart_sent_at: new Date().toISOString() } as any)
          .eq("id", order.id)
          .is("live_followup_cart_sent_at", null);
        toast.success("Link do carrinho da live enviado no WhatsApp!");
        return;
      }

      // 0) Pagamento dividido: a Área de Membros cobra o total, então enviamos o
      //    link do checkout, que cobra só as partes ainda pendentes.
      const { data: splitRows, error: splitError } = await supabase
        .from("payment_splits" as any)
        .select("method, charge_amount, status")
        .eq("order_id", order.id)
        .order("seq");
      if (splitError) throw new Error("Não foi possível conferir os pagamentos deste pedido. Tente novamente.");
      const activeSplits = ((splitRows as any[]) || []).filter(
        (p) => !["refunded", "canceled"].includes(p.status),
      );
      if (activeSplits.length) {
        const pending = activeSplits.filter((p) => p.status !== "approved");
        if (!pending.length) {
          toast.info("Todas as partes já estão pagas.");
          return;
        }
        const brl = (v: number) => `R$ ${Number(v).toFixed(2).replace(".", ",")}`;
        const lbl: Record<string, string> = { pix: "Pix", credit: "cartão de crédito", debit: "cartão de débito" };
        const paidAny = activeSplits.some((p) => p.status === "approved");
        const greet = form.full_name?.split(" ")[0] || (order.customer?.instagram_handle || "");
        const falta = pending.map((p) => `${brl(p.charge_amount)} no ${lbl[p.method] || p.method}`).join(" + ");
        const message =
          `Olá ${greet}! 🍌\n\n` +
          (paidAny ? `Recebemos a primeira parte ✅ ` : ``) +
          `Falta pagar ${falta}. É só finalizar aqui:\n\n${paymentLink}`;
        await sendViaLiveInstance(order.event_id, phone, message);
        toast.success(`Link enviado só com o que falta: ${falta}`);
        return;
      }

      // 1) Mensagem inicial configurada na Live (instância não-API / uazapi),
      //    com rodízio de variações e tokens {checkout_link} / {member_area_link}.
      const { data: waData, error: waError } = await supabase.functions.invoke(
        "event-order-wa-initial-send",
        { body: { orderId: order.id, purpose: "payment_link" } },
      );
      const waErrMsg =
        (waError as any)?.message || (waData as { error?: string } | null)?.error || null;
      if (!waErrMsg) {
        toast.success("Mensagem da Live enviada no WhatsApp!");
        return;
      }

      // 2) Fallback: envia o link escolhido em mensagem simples.
      console.warn("[CustomerFicha] mensagem inicial indisponível:", waErrMsg);
      const link = linkMode === "member" ? await buildMemberAreaLink() : paymentLink;
      const greet = form.full_name?.split(" ")[0] || (order.customer?.instagram_handle || "");
      const message =
        `Olá ${greet}! 🍌\n\n` +
        (linkMode === "member"
          ? `Seus pedidos estão aqui, é só abrir e pagar:\n\n`
          : `Sua ficha está pré-preenchida. Para concluir, é só revisar e finalizar o pagamento aqui:\n\n`) +
        `${link}`;

      await sendViaLiveInstance(order.event_id, phone, message);

      toast.success("Link enviado no WhatsApp (mensagem padrão)");
    } catch (e: any) {
      console.error(e);
      toast.error(`Erro ao enviar link: ${e?.message || e}`);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className={cn("flex h-full min-h-0 flex-col", className)}>
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b px-4 py-3 shrink-0">
        <h2 className="text-sm font-semibold truncate">
          Ficha do Cliente — {order.customer?.instagram_handle || "Sem @"}
        </h2>
        <PurchaseBanControls identity={{ legacy_id: order.customer_id, phone: order.customer?.whatsapp, instagram: order.customer?.instagram_handle }}/>
        {onClose && (
          <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={onClose} title="Fechar ficha">
            <X className="h-4 w-4" />
          </Button>
        )}
      </div>

      {/* Body */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3">
        {isRealOrder && order.event_id && order.customer_id && (
          <LivePhonesBox
            key={`${order.customer_id}:${order.customer?.whatsapp || ""}`}
            customerId={order.customer_id}
            orderId={order.id}
            principal={order.customer?.whatsapp}
            otherPhones={(order.customer as any)?.other_phones}
            fichaPhone={loading ? null : form.whatsapp}
            onPrincipalChange={(phone) => setForm((p) => ({ ...p, whatsapp: formatBRPhone(phone) }))}
          />
        )}
        {livePhones.phones.length > 0 && <div className="mb-3 border-b pb-3 text-sm">
          <p className="font-semibold">WhatsApps do cadastro da live</p>
          {livePhones.phones.map((phone) => <p key={phone} className="text-muted-foreground">{formatBRPhone(phone)}{normalizeBRPhone(phone) === normalizeBRPhone(livePhones.principal || "") ? " · principal da live" : ""}</p>)}
          {livePhones.available && livePhones.needsCopy && isRealOrder && <Button variant="outline" className="mt-2 h-auto whitespace-normal" disabled={reusingRegistration || loading} onClick={async () => {
            setReusingRegistration(true);
            try {
              await reuseLiveRegistration(order.id);
              const { data: copied, error } = await supabase.from("customer_registrations").select("full_name,cpf,email,whatsapp,cep,address,address_number,complement,neighborhood,city,state").eq("order_id", order.id).maybeSingle();
              if (error) throw error;
              if (copied) setForm((current) => ({ ...current, ...copied, cpf: formatCpf(copied.cpf), whatsapp: formatBRPhone(copied.whatsapp), cep: formatCep(copied.cep) }));
              toast.success("Cadastro aproveitado. Confira o endereço de entrega com a cliente.");
              setLivePhones((current) => ({ ...current, needsCopy: false }));
            }
            catch (error) { toast.error(error instanceof Error ? error.message : "Confira com a cliente antes de continuar."); }
            finally { setReusingRegistration(false); }
          }}>{reusingRegistration ? "Usando cadastro…" : "Usar o cadastro que ela já fez"}</Button>}
        </div>}
        {livePhones.conflict && <p className="mb-3 text-sm font-semibold text-destructive">Há CPFs ou telefones diferentes: confira com a cliente.</p>}
        {isRealOrder && (order.products || []).length > 0 && (() => {
          const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
          const subtotal = (order.products || []).reduce((s, p) => s + (Number(p.price) || 0) * (Number(p.quantity) || 0), 0);
          const discount = order.discount_type && order.discount_value
            ? order.discount_type === "percentage" ? subtotal * (Number(order.discount_value) / 100) : Number(order.discount_value)
            : 0;
          const ship = Number(order.shipping_cost || 0);
          return (
            <div className="mb-3 rounded-md border bg-muted/40 px-3 py-2 text-xs space-y-1">
              <p className="font-semibold text-foreground">Pedido</p>
              {(order.products || []).map((p, i) => (
                <div key={p.id || i} className="flex justify-between gap-2">
                  <span className="truncate">
                    {p.quantity}x {p.title}{p.variant ? ` — ${p.variant}` : ""}
                  </span>
                  <span className="shrink-0">{brl((Number(p.price) || 0) * (Number(p.quantity) || 0))}</span>
                </div>
              ))}
              {discount > 0 && (
                <div className="flex justify-between text-muted-foreground"><span>Desconto</span><span>- {brl(discount)}</span></div>
              )}
              <div className="flex justify-between text-muted-foreground">
                <span>Frete</span>
                <span>{order.free_shipping ? "Grátis" : ship > 0 ? brl(ship) : "Sem frete"}</span>
              </div>
              <div className="flex justify-between border-t pt-1 font-semibold text-foreground">
                <span>Total</span><span>{brl(getOrderFinalValue(order))}</span>
              </div>
            </div>
          );
        })()}
        {isRealOrder && (
          <>
            <OrderCashbackBox order={order} phone={form.whatsapp || order.customer?.whatsapp || ""} />
            <OrderVoucherBox order={order} onChanged={(result: VoucherWriteResult) => {
              useDbOrderStore.getState().upsertOrderRealtime({
                ...order,
                voucher_id: result.voucher_id,
                voucher_amount: result.voucher_amount,
                discount_type: result.discount_type || undefined,
                discount_value: result.discount_value,
              });
            }} />
            <CustomerActivePrizesBox phone={form.whatsapp || order.customer?.whatsapp || ""} />
          </>
        )}
        {!isRealOrder && (
          <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 mb-3">
            Esta conversa ainda não tem pedido. Você já pode salvar a ficha — os dados ficam no
            cadastro da cliente e serão aproveitados quando o pedido for criado. O link de pagamento
            só fica disponível após criar o pedido.
          </p>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-10">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="md:col-span-2">
              <Label>Nome completo</Label>
              <Input value={form.full_name} onChange={handleChange("full_name")} />
            </div>
            <div>
              <Label>CPF</Label>
              <Input
                value={form.cpf}
                onChange={handleCpfChange}
                inputMode="numeric"
                maxLength={14}
                placeholder="000.000.000-00"
                className={cn(cpfInvalid && "border-destructive focus-visible:ring-destructive")}
                aria-invalid={cpfInvalid}
              />
              {cpfInvalid && (
                <p className="mt-1 text-xs text-destructive">
                  CPF inválido — confira os números (o pagamento no cartão é recusado com CPF errado).
                </p>
              )}
            </div>
            <div>
              <Label>WhatsApp</Label>
              <Input
                value={form.whatsapp}
                onChange={handlePhoneChange}
                inputMode="numeric"
                maxLength={16}
                placeholder="(00) 00000-0000"
                className={cn(phoneInvalid && "border-destructive focus-visible:ring-destructive")}
                aria-invalid={phoneInvalid}
              />
              {phoneInvalid && (
                <p className="mt-1 text-xs text-destructive">Número incompleto — informe DDD + número.</p>
              )}
            </div>
            <div className="md:col-span-2">
              <Label>Email</Label>
              <Input type="email" value={form.email} onChange={handleChange("email")} />
            </div>
            <div>
              <Label>CEP</Label>
              <div className="relative">
                <Input
                  value={form.cep}
                  onChange={handleCepChange}
                  onBlur={(e) => lookupCep(e.target.value)}
                  placeholder="00000-000"
                  inputMode="numeric"
                  maxLength={9}
                  className={cn(cepInvalid && "border-destructive focus-visible:ring-destructive")}
                  aria-invalid={cepInvalid}
                />
                <div className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground">
                  {fetchingCep ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                </div>
              </div>
              {cepInvalid && <p className="mt-1 text-xs text-destructive">CEP incompleto — 8 números.</p>}
            </div>
            <div>
              <Label>Cidade</Label>
              <Input value={form.city} onChange={handleChange("city")} />
            </div>
            <div className="md:col-span-2">
              <Label>Endereço</Label>
              <Input value={form.address} onChange={handleChange("address")} />
            </div>
            <div>
              <Label>Número</Label>
              <Input value={form.address_number} onChange={handleChange("address_number")} />
            </div>
            <div>
              <Label>Complemento</Label>
              <Input value={form.complement} onChange={handleChange("complement")} />
            </div>
            <div>
              <Label>Bairro</Label>
              <Input value={form.neighborhood} onChange={handleChange("neighborhood")} />
            </div>
            <div>
              <Label>Estado (UF)</Label>
              <Input
                value={form.state}
                maxLength={2}
                onChange={(e) => {
                  sellerTouchedRef.current.add("state");
                  setForm((p) => ({ ...p, state: e.target.value.toUpperCase() }));
                }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="border-t px-3 py-3 shrink-0 space-y-2">
        {/* Tipo de link usado ao copiar/enviar */}
        <div className="flex items-center gap-1 rounded-md bg-muted p-1">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setLinkMode("member")}
            className={cn(
              "flex-1 rounded px-2 py-1 text-xs font-medium transition-colors",
              linkMode === "member"
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Área de membros
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setLinkMode("checkout")}
            className={cn(
              "flex-1 rounded px-2 py-1 text-xs font-medium transition-colors",
              linkMode === "checkout"
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Link do checkout
          </Button>
          {liveCartLink && (
            <Button variant="ghost" size="sm" onClick={() => setLinkMode("live")}
              className={cn("flex-1 rounded px-2 py-1 text-xs font-medium whitespace-normal", linkMode === "live" ? "bg-background text-foreground shadow-sm" : "text-muted-foreground")}>
              Carrinho da live
            </Button>
          )}
        </div>

        {isRealOrder && !order.is_paid && (
          <SplitPaymentSetupButton
            orderId={order.id}
            total={getOrderFinalValue(order)}
            maxInstallments={resolveSelfServiceInstallments(DEFAULT_INSTALLMENT_CONFIG, getOrderFinalValue(order), eventInstallments?.max, eventInstallments?.min).interest_free_installments}
          />
        )}
        {isRealOrder && !order.is_paid && (
          <LiveInstallmentPreselect orderId={order.id} value={(order as any).preselected_installments ?? null} />
        )}
        {isRealOrder && <SplitPartsSummary orderId={order.id} />}

        <div className="flex flex-wrap gap-2">
          <ChatPixButton
            orderId={isRealOrder ? order.id : null}
            variant="button"
            className="flex-1 min-w-[100px]"
            channel={getPixChannel?.() ?? null}
          />
          <Button
            variant="outline"
            size="sm"
            className="flex-1 min-w-[110px]"
            onClick={handleCopyLink}
            disabled={!isRealOrder || copying}
          >
            {copying ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Copy className="h-4 w-4 mr-1.5" />}
            Copiar link
          </Button>
          <Button
            variant="secondary"
            size="sm"
            className="flex-1 min-w-[100px]"
            onClick={handleSave}
            disabled={saving || loading}
          >
            {saving ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Save className="h-4 w-4 mr-1.5" />}
            Salvar
          </Button>
          <Button
            size="sm"
            className="flex-1 basis-full min-w-[160px]"
            onClick={handleSendPaymentLink}
            disabled={sending || loading || !isRealOrder}
          >
            {sending ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Send className="h-4 w-4 mr-1.5" />}
            {linkMode === "live" ? "Enviar carrinho da live" : "Enviar link Pagamento"}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function CustomerFichaDialog({ open, onOpenChange, order }: CustomerFichaDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] p-0 gap-0 overflow-hidden">
        {open && <CustomerFichaPanel order={order} className="max-h-[90vh]" />}
      </DialogContent>
    </Dialog>
  );
}
