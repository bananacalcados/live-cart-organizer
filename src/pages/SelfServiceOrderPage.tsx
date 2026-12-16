import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { parseShoeSize } from "@/lib/customers/shoeSize";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, ShieldCheck, Clock, MessageCircle } from "lucide-react";
import { SelfServicePrivacy } from "@/components/live/SelfServicePrivacy";
import { advertisingSignals, ensureAdvertisingRegion, trackSelfservice } from "@/lib/selfServiceAdvertising";
import { OfficialWhatsAppBanner, ConfirmStepsCard } from "@/components/live/OfficialWhatsAppBanner";
import { SelfServicePrizeBanner } from "@/components/live/SelfServicePrizeBanner";
import { toast } from "sonner";
import { buildInstallmentOptions, parseInstallmentRule, resolveSelfServiceInstallments, type InstallmentConfig } from "@/lib/installmentRules";
import { maskCpf, maskCep, maskPhoneBR, digitsOnly } from "@/lib/formatMasks";
import { registrationErrors, type RegistrationErrorKey } from "@/lib/selfServiceRegistrationValidation";
import { formatMmSs, registrationDeadline } from "@/lib/liveModes";
import { openWhatsAppDeepLink } from "@/lib/waDeepLink";
import { completeInitialPhone } from "@/lib/selfServiceInitial";
import { canFillSelfServiceRegistration, canPayRegisteredOrder, selfServiceShipping } from "@/lib/selfServiceCheckout";

type Ev = {
  id: string; name: string; prize_name: string | null; prize_image_url: string | null;
  registration_minutes: number; product_notice: string | null; official_phone: string | null;
  official_last4: string | null; installment_max: number | null; installment_min_value: number | null;
  pix_discount_percent: number;
  /** Chave do evento: tela só de cadastro (o servidor não envia produtos nem valores). */
  hide_order_on_registration?: boolean;
  /** Chave do evento: pergunta opcional "Qual número você calça?". */
  ask_shoe_size?: boolean;
};
type Ord = {
  /** Com a tela sem produtos, o id só chega depois do cadastro confirmado. */
  id: string | null; products: { title: string; variant?: string; price: number; quantity: number; image?: string | null; full_price?: number; final_price?: number }[];
  total: number; pix_total: number; created_at: string; payment_window_expires_at: string | null; registered_at: string | null;
  registration_confirmed: boolean; shipping_cost: number; free_shipping: boolean; checkout_installment_config?: unknown;
};
type OrderCandidate = Partial<Pick<Ord, "id" | "products" | "total">> & { instagram: string | null };
const NO_CHARGE_NOTICE = "Cadastrar não gera cobrança. Seu pedido você confere e paga depois, pelo link que enviamos no WhatsApp.";
type LifetimeRegistration = { first_name: string; delivery_address: string; auto_send_at: string | null; auto_seconds: number };
type Screen = "identify" | "choose_order" | "product" | "no_order" | "code" | "register" | "confirm_wa";

const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

// Código do disparo em massa (?d=): segue com a cliente até o cadastro/pedido.
const DISPATCH_RE = /^[a-z0-9]{6,8}$/;
function readDispatchCode(slug: string): string | null {
  const key = `ss_dispatch_${slug}`;
  const fromUrl = (new URLSearchParams(window.location.search).get("d") || "").toLowerCase();
  try {
    if (DISPATCH_RE.test(fromUrl)) {
      localStorage.setItem(key, JSON.stringify({ code: fromUrl, at: Date.now() }));
      return fromUrl;
    }
    const saved = JSON.parse(localStorage.getItem(key) || "null");
    if (saved && DISPATCH_RE.test(saved.code) && Date.now() - saved.at < 7 * 86400000) return saved.code;
  } catch { /* armazenamento bloqueado: segue só com a URL */ }
  return DISPATCH_RE.test(fromUrl) ? fromUrl : null;
}
let currentDispatchCode: string | null = null;

async function call(body: Record<string, unknown>) {
  if (currentDispatchCode && ["capture", "identify", "register"].includes(String(body.action))) body = { ...body, dispatch_code: currentDispatchCode };
  const { data, error } = await supabase.functions.invoke("live-selfservice", { body });
  if (error) {
    try { const j = await (error as any).context?.json?.(); if (j) return j; } catch { /* ignore */ }
    return { ok: false, error: "Falha de conexão. Tente de novo." };
  }
  return data;
}

export default function SelfServiceOrderPage() {
  const { eventSlug = "" } = useParams();
  const slug = eventSlug.toLowerCase();
  // Link único do direct do Instagram (?c=): identifica o pedido pelo @.
  const invite = useMemo(() => {
    const c = new URLSearchParams(window.location.search).get("c") || "";
    return /^[0-9a-f]{32}$/.test(c) ? c : null;
  }, []);
  const [ev, setEv] = useState<Ev | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [screen, setScreen] = useState<Screen>("identify");
  const [busy, setBusy] = useState(false);
  const [phone, setPhone] = useState("");
  const [instagram, setInstagram] = useState("");
  const [accessId, setAccessId] = useState<string | null>(null);
  const [orders, setOrders] = useState<Ord[]>([]);
  const [candidates, setCandidates] = useState<OrderCandidate[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [known, setKnown] = useState(false);
  const [reuseRegistration, setReuseRegistration] = useState(false);
  const [lifetime, setLifetime] = useState<LifetimeRegistration | null>(null);
  const [lifetimeEditing, setLifetimeEditing] = useState(false);
  const [code, setCode] = useState("");
  const [now, setNow] = useState(Date.now());
  const [form, setForm] = useState({ full_name: "", cep: "", address: "", address_number: "", complement: "", neighborhood: "", city: "", state: "", cpf: "", email: "" });
  const [shoeSize, setShoeSize] = useState("");
  const [attemptedSubmit, setAttemptedSubmit] = useState(false);
  const [touched, setTouched] = useState<Partial<Record<RegistrationErrorKey, boolean>>>({});
  const [useAlt, setUseAlt] = useState(false);
  const [alt, setAlt] = useState({ cep: "", address: "", address_number: "", complement: "", neighborhood: "", city: "", state: "" });
  const [confirmUrl, setConfirmUrl] = useState<string | null>(null);
  const [installmentConfig, setInstallmentConfig] = useState<InstallmentConfig | null>(null);
  useEffect(() => { ensureAdvertisingRegion().then(() => trackSelfservice("PageView")); }, [slug]);
  useEffect(() => {
    currentDispatchCode = readDispatchCode(slug);
    const fromUrl = (new URLSearchParams(window.location.search).get("d") || "").toLowerCase();
    if (!DISPATCH_RE.test(fromUrl)) return;
    const flag = `ss_dispatch_click_${fromUrl}`;
    try { if (sessionStorage.getItem(flag)) return; sessionStorage.setItem(flag, "1"); } catch { /* ignore */ }
    supabase.rpc("dispatch_link_click" as any, { p_code: fromUrl, p_page: `pedido:${slug}` }).then(() => {}, () => {});
  }, [slug]);
  const captured = useRef<{ phone: string; accessId: string } | null>(null);
  const latestPhone = useRef(phone);
  latestPhone.current = phone;

  useEffect(() => {
    if (screen !== "identify") return;
    const fullPhone = completeInitialPhone(phone);
    if (!fullPhone || captured.current?.phone === fullPhone) return;
    const timer = setTimeout(async () => {
      const result = await call({ action: "capture", slug, phone: fullPhone, instagram });
      if (result?.ok && result.access_id && completeInitialPhone(latestPhone.current) === fullPhone) {
        captured.current = { phone: fullPhone, accessId: result.access_id };
        setAccessId(result.access_id);
      }
    }, 1000);
    return () => clearTimeout(timer);
  }, [phone, instagram, screen, slug]);

  useEffect(() => {
    call({ action: "event", slug }).then((r) => (r?.ok ? setEv(r.event) : setNotFound(true)));
  }, [slug]);

  useEffect(() => {
    if (!invite) return;
    call({ action: "invite", slug, invite }).then((r) => {
      if (r?.ok && r.instagram) setInstagram((cur) => cur || `@${r.instagram}`);
    });
  }, [slug, invite]);

  // Relógio só para os cronômetros na tela (não busca dados).
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const hide = ev?.hide_order_on_registration === true;
  const askShoe = ev?.ask_shoe_size === true;
  const primary = orders[0] || null;
  const registrationConfirmed = orders.length > 0 && orders.every(canPayRegisteredOrder);
  const reserveLeft = primary?.payment_window_expires_at ? new Date(primary.payment_window_expires_at).getTime() - now : null;
  const reserveExpired = reserveLeft !== null && reserveLeft <= 0;
  const registrationAvailable = canFillSelfServiceRegistration(orders.length > 0, registrationConfirmed, reserveExpired);
  const showRegistration = registrationAvailable && (!lifetime || lifetimeEditing) && (screen === "product" || screen === "no_order" || screen === "register");
  const prizeLeft = primary && ev ? registrationDeadline(primary.created_at, ev.registration_minutes) - now : 0;
  const prizeActive = !!ev?.prize_name && !!primary && !primary.registered_at && prizeLeft > 0;
  // Cronômetro visível enquanto houver prazo, mesmo já cadastrada (mantém a urgência).
  const prizeTimer = !!ev?.prize_name && !!primary && prizeLeft > 0;
  const totalAll = orders.reduce((s, o) => s + o.total, 0);
  const pixAll = orders.reduce((s, o) => s + o.pix_total, 0);
  const waLink = ev?.official_phone ? `https://wa.me/${ev.official_phone}` : null;

  useEffect(() => {
    if (!ev || !primary || hide) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase.from("app_settings").select("value").eq("key", "installment_config").maybeSingle();
      const base = !error ? parseInstallmentRule(data?.value) : null;
      if (!cancelled) setInstallmentConfig(base);
    })();
    return () => { cancelled = true; };
  }, [ev, primary?.id, primary?.total, hide]);

  const identify = async (selectedId?: string | null, selectedInstagram?: string | null) => {
    const d = digitsOnly(phone);
    if (d.length < 10 || d.length > 13) { toast.error("Digite o WhatsApp completo com DDD."); return; }
    setBusy(true);
    const r = await call({ action: "identify", slug, phone: d, instagram, invite, selected_order_id: selectedId || null, ...(selectedInstagram ? { selected_instagram: selectedInstagram } : {}), access_id: captured.current?.phone === completeInitialPhone(d) ? captured.current.accessId : accessId });
    setBusy(false);
    if (!r?.ok) { toast.error(r?.error || "Não foi possível buscar agora."); return; }
    setAccessId(r.access_id); setKnown(!!r.known); setOrders(r.orders || []);
    const lifetimeNext = r.lifetime_registration === true ? { first_name: String(r.first_name || ""), delivery_address: String(r.delivery_address || ""), auto_send_at: r.auto_send_at || null, auto_seconds: Number(r.auto_seconds || 60) } : null;
    setLifetime(lifetimeNext); setLifetimeEditing(false);
    if (lifetimeNext) {
      setForm({ full_name: "", cep: "", address: "", address_number: "", complement: "", neighborhood: "", city: "", state: "", cpf: "", email: "" });
      setUseAlt(false); setAlt({ cep: "", address: "", address_number: "", complement: "", neighborhood: "", city: "", state: "" });
    }
    setReuseRegistration(r.reusable_registration === true);
    setSelectedOrderId(r.selected_order_id || null);
    if (r.needs_order_choice) {
      setCandidates(r.candidates || []);
      setScreen("choose_order");
      return;
    }
    setCandidates([]);
    // @ do Instagram descoberto pelo WhatsApp (o pedido da live já tem o @ anexado).
    if (r.instagram_hint) setInstagram(String(r.instagram_hint));
    if (r.reusable_registration === true) {
      const sent = await call({ action: "send_code", slug, phone: d });
      if (!sent?.ok) { toast.error(sent?.error || "Não foi possível enviar o código."); return; }
      setScreen("code");
      return;
    }
    const sd = r.details;
    if (sd) setForm((f) => ({
      ...f,
      full_name: sd.full_name || f.full_name, cep: maskCep(sd.cep || f.cep), address: sd.address || f.address,
      address_number: sd.address_number || f.address_number, complement: sd.complement || f.complement, neighborhood: sd.neighborhood || f.neighborhood,
      city: sd.city || f.city, state: sd.state || f.state, cpf: maskCpf(sd.cpf || f.cpf), email: sd.email || f.email,
    }));
    // Rascunho de uma visita anterior tem prioridade: ela continua de onde parou.
    const dr = r.draft as Record<string, string> | null;
    if (dr) {
      setForm((f) => {
        const next = { ...f };
        for (const [k, v] of Object.entries(dr)) if (v && k in next) (next as any)[k] = v;
        return next;
      });
      setUseAlt(dr.use_alt === "1");
      setAlt((a) => {
        const next = { ...a };
        for (const k of Object.keys(next) as (keyof typeof next)[]) {
          const v = dr[`alt_${k}`];
          if (v) next[k] = v;
        }
        return next;
      });
    }
    if ((r.orders || []).length) {
      setScreen("product");
      call({ action: "viewed", slug, phone: d, access_id: r.access_id });
    } else setScreen("no_order");
  };

  // Sem código de confirmação: o WhatsApp real chega no redirecionamento final.
  const goRegister = () => setScreen("register");

  // Rascunho em tempo real: 1 s após parar de digitar, os campos vão para o
  // backend e aparecem na ficha da cliente no chat da live (sem confirmar).
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!showRegistration || !accessId) return;
    if (draftTimer.current) clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(() => {
      const altFields = Object.fromEntries(Object.entries(alt).map(([k, v]) => [`alt_${k}`, v]));
      call({ action: "draft", slug, phone: digitsOnly(phone), access_id: accessId, details: { ...form, use_alt: useAlt ? "1" : "", ...altFields } });
    }, 1000);
    return () => { if (draftTimer.current) clearTimeout(draftTimer.current); };
  }, [form, alt, useAlt, showRegistration, accessId, slug, phone]);

  const verify = async () => {
    setBusy(true);
    if (reuseRegistration) {
      const r = await call({ action: "reuse_registration", slug, phone: digitsOnly(phone), code, access_id: accessId });
      setBusy(false);
      if (!r?.ok || !r.wa_url) { toast.error(r?.error || "Não foi possível confirmar agora."); return; }
      setConfirmUrl(r.wa_url); setScreen("confirm_wa"); openWhatsAppDeepLink(r.wa_url);
      return;
    }
    const r = await call({ action: "verify_code", slug, phone: digitsOnly(phone), code });
    setBusy(false);
    if (!r?.ok) { toast.error(r?.error || "Código incorreto."); return; }
    const d = r.details || {};
    setForm((f) => ({
      ...f,
      full_name: d.full_name || f.full_name, cep: maskCep(d.cep || ""), address: d.address || "",
      address_number: d.address_number || "", complement: d.complement || "", neighborhood: d.neighborhood || "",
      city: d.city || "", state: d.state || "", cpf: maskCpf(d.cpf || ""), email: d.email || "",
    }));
    setScreen("register");
  };

  const lookupCep = async (v: string) => {
    const d = digitsOnly(v);
    if (d.length !== 8) return;
    try {
      const res = await fetch(`https://viacep.com.br/ws/${d}/json/`);
      const j = await res.json();
      if (j?.erro) { toast.error("CEP não encontrado."); return; }
      setForm((f) => ({ ...f, address: j.logradouro || f.address, neighborhood: j.bairro || f.neighborhood, city: j.localidade || f.city, state: j.uf || f.state }));
    } catch { /* cliente digita manualmente */ }
  };

  const lookupAltCep = async (v: string) => {
    const d = digitsOnly(v);
    if (d.length !== 8) return;
    try {
      const res = await fetch(`https://viacep.com.br/ws/${d}/json/`);
      const j = await res.json();
      if (j?.erro) { toast.error("CEP não encontrado."); return; }
      setAlt((a) => ({ ...a, address: j.logradouro || a.address, neighborhood: j.bairro || a.neighborhood, city: j.localidade || a.city, state: j.uf || a.state }));
    } catch { /* cliente digita manualmente */ }
  };

  const errors = registrationErrors(form, alt, useAlt);
  const visibleError = (key: RegistrationErrorKey) => (attemptedSubmit || touched[key]) ? errors[key] : undefined;
  const fieldProps = (key: RegistrationErrorKey) => ({
    id: `registration-${key}`,
    "aria-invalid": !!visibleError(key),
    "aria-describedby": visibleError(key) ? `registration-${key}-error` : undefined,
    className: visibleError(key) ? "border-destructive" : undefined,
    onBlur: () => setTouched((current) => ({ ...current, [key]: true })),
  });
  const fieldError = (key: RegistrationErrorKey) => visibleError(key)
    ? <p id={`registration-${key}-error`} className="text-xs text-destructive">{visibleError(key)}</p>
    : null;

  const submit = async () => {
    if (!showRegistration || busy) return;
    setAttemptedSubmit(true);
    const firstError = Object.keys(errors)[0] as RegistrationErrorKey | undefined;
    if (firstError) {
      document.getElementById(`registration-${firstError}`)?.focus();
      document.getElementById(`registration-${firstError}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      toast.error(errors[firstError]);
      return;
    }
    setBusy(true);
    const r = await call({
      action: "register", slug, phone: digitsOnly(phone), code, access_id: accessId, instagram: instagram || null, invite,
      selected_order_id: selectedOrderId,
      order_ids: hide ? [] : orders.map((o) => o.id), signals: advertisingSignals(), details: form, alt_address: useAlt ? alt : null,
      // Opcional: só vai quando a chave do evento está ligada e o número é válido; nunca trava o envio.
      ...(askShoe && parseShoeSize(shoeSize) ? { shoe_size: parseShoeSize(shoeSize) } : {}),
    });
    setBusy(false);
    if (!r?.ok) {
      if (r.needs_order_choice) {
        setOrders([]); setSelectedOrderId(null); setScreen("identify");
      }
      toast.error(r?.error || "Não foi possível salvar."); return;
    }
    // Fim do cadastro = confirmação no WhatsApp (mesmo deep link do /zap).
    if (!r.wa_url) { toast.error("WhatsApp oficial não configurado neste evento."); return; }
    setConfirmUrl(r.wa_url);
    setScreen("confirm_wa");
    openWhatsAppDeepLink(r.wa_url);
  };

  const beginLifetimeEdit = async (kind: "address" | "all") => {
    if (busy || !accessId) return;
    setBusy(true);
    const r = await call({ action: "lifetime_cancel", slug, phone: digitsOnly(phone), access_id: accessId });
    setBusy(false);
    if (!r?.ok) { toast.error(r?.error || "Não foi possível pausar o envio automático. Tente novamente."); return; }
    if (kind === "address") { setUseAlt(true); return; }
    setKnown(false); setLifetimeEditing(true); setUseAlt(false);
    setForm({ full_name: "", cep: "", address: "", address_number: "", complement: "", neighborhood: "", city: "", state: "", cpf: "", email: "" });
    setAlt({ cep: "", address: "", address_number: "", complement: "", neighborhood: "", city: "", state: "" });
  };

  const confirmLifetime = async () => {
    if (busy || !accessId) return;
    setAttemptedSubmit(true);
    const firstAltError = useAlt ? Object.keys(errors).find((key) => key.startsWith("alt_")) as RegistrationErrorKey | undefined : undefined;
    if (firstAltError) {
      document.getElementById(`registration-${firstAltError}`)?.focus();
      toast.error(errors[firstAltError]);
      return;
    }
    setBusy(true);
    const r = await call({ action: "lifetime_confirm", slug, phone: digitsOnly(phone), access_id: accessId, alt_address: useAlt ? alt : null });
    setBusy(false);
    if (!r?.ok || !r.wa_url) { toast.error(r?.error || "Não foi possível confirmar agora."); return; }
    setConfirmUrl(r.wa_url); setScreen("confirm_wa"); openWhatsAppDeepLink(r.wa_url);
  };

  const footer = (
    <p className="mt-6 text-center text-xs text-muted-foreground">
      <ShieldCheck className="mr-1 inline h-3.5 w-3.5" />
      Único WhatsApp oficial da Banana: <strong>{ev?.official_phone ? maskPhoneBR(ev.official_phone) : "não configurado"}</strong>. Qualquer outro número é golpe.
    </p>
  );

  const items = useMemo(() => orders.flatMap((o) => o.products), [orders]);
  // Cada carrinho é pago separadamente: somar pedidos não libera uma oferta indevida.
  const offers = installmentConfig ? orders.map((o) => {
    const config = parseInstallmentRule(o.checkout_installment_config)
      || resolveSelfServiceInstallments(installmentConfig, o.total, ev?.installment_max, ev?.installment_min_value);
    const options = buildInstallmentOptions(o.total, config);
    return { free: options.filter((p) => !p.hasInterest).at(-1), interest: options.filter((p) => p.hasInterest).at(-1) };
  }) : [];
  const freeCount = offers.length ? Math.min(...offers.map((o) => o.free?.installments || 1)) : 0;
  const interestCount = offers.length ? Math.min(...offers.map((o) => o.interest?.installments || 0)) : 0;

  if (notFound) return <div className="flex min-h-screen items-center justify-center p-6 text-center text-muted-foreground">Link não encontrado.</div>;
  if (!ev) return <div className="flex min-h-screen items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>;

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const lifetimeCard = lifetime && !lifetimeEditing ? (
    <section className="space-y-4 rounded-2xl border border-primary/40 bg-primary/5 p-4" aria-label="Cadastro vitalício">
      <div>
        <h2 className="text-xl font-bold">Você já tem cadastro ✅</h2>
        {lifetime.first_name && <p className="mt-1 text-sm font-semibold">{lifetime.first_name}, confira a entrega antes de confirmar.</p>}
      </div>
      <p className="rounded-xl bg-background p-3 text-sm"><strong>Entrega em:</strong> {lifetime.delivery_address}</p>
      {hide ? <p className="text-sm font-semibold">{NO_CHARGE_NOTICE}</p> : ev.product_notice && <p className="text-sm font-medium">{ev.product_notice}</p>}
      {lifetime.auto_send_at && orders.length > 0 && <p className="text-xs text-muted-foreground">{hide ? `Se você não confirmar em até ${lifetime.auto_seconds} segundos, seu cadastro segue automaticamente pelo WhatsApp já confirmado.` : `Se você não confirmar em até ${lifetime.auto_seconds} segundos, o link do carrinho chega automaticamente no WhatsApp já confirmado.`}</p>}
      {useAlt && (
        <div className="space-y-3 rounded-xl border border-primary/40 bg-background p-3">
          <p className="text-xs font-semibold text-muted-foreground">{hide ? "Endereço de entrega (seu endereço principal continua salvo)" : "Endereço de entrega deste pedido (seu endereço principal continua salvo)"}</p>
          <div className="space-y-1"><Label>CEP de entrega</Label><Input {...fieldProps("alt_cep")} inputMode="numeric" autoComplete="section-alt postal-code" value={alt.cep} onChange={(e) => { const v = maskCep(e.target.value); setAlt((a) => ({ ...a, cep: v })); lookupAltCep(v); }} />{fieldError("alt_cep")}</div>
          <div className="space-y-1"><Label>Rua</Label><Input {...fieldProps("alt_address")} autoComplete="section-alt address-line1" value={alt.address} onChange={(e) => setAlt((a) => ({ ...a, address: e.target.value }))} />{fieldError("alt_address")}</div>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1"><Label>Número</Label><Input {...fieldProps("alt_address_number")} autoComplete="section-alt address-line2" value={alt.address_number} onChange={(e) => setAlt((a) => ({ ...a, address_number: e.target.value }))} />{fieldError("alt_address_number")}</div>
            <div className="space-y-1"><Label>Complemento</Label><Input {...fieldProps("alt_complement")} autoComplete="section-alt address-line3" value={alt.complement} onChange={(e) => setAlt((a) => ({ ...a, complement: e.target.value }))} />{fieldError("alt_complement")}</div>
          </div>
          <div className="space-y-1"><Label>Bairro</Label><Input {...fieldProps("alt_neighborhood")} autoComplete="section-alt address-level3" value={alt.neighborhood} onChange={(e) => setAlt((a) => ({ ...a, neighborhood: e.target.value }))} />{fieldError("alt_neighborhood")}</div>
          <div className="grid grid-cols-3 gap-2">
            <div className="col-span-2 space-y-1"><Label>Cidade</Label><Input {...fieldProps("alt_city")} autoComplete="section-alt address-level2" value={alt.city} onChange={(e) => setAlt((a) => ({ ...a, city: e.target.value }))} />{fieldError("alt_city")}</div>
            <div className="space-y-1"><Label>UF</Label><Input {...fieldProps("alt_state")} autoComplete="section-alt address-level1" maxLength={2} value={alt.state} onChange={(e) => setAlt((a) => ({ ...a, state: e.target.value }))} />{fieldError("alt_state")}</div>
          </div>
        </div>
      )}
      <Button className="h-14 w-full whitespace-normal text-base font-bold" onClick={confirmLifetime} disabled={busy}>
        {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <><MessageCircle className="mr-2 h-5 w-5" />{hide ? "CONFIRMAR MEU CADASTRO NO WHATSAPP" : orders.length ? "CONFIRMAR PEDIDO NO WHATSAPP" : "CONFIRMAR MEUS DADOS NO WHATSAPP"}</>}
      </Button>
      <div className="flex flex-col items-center gap-2">
        <button type="button" className="text-sm font-semibold text-primary underline" disabled={busy} onClick={() => beginLifetimeEdit("address")}>Enviar para outro endereço</button>
        <button type="button" className="text-sm font-semibold text-primary underline" disabled={busy} onClick={() => beginLifetimeEdit("all")}>Meus dados mudaram</button>
      </div>
    </section>
  ) : null;

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-md p-4">
        <h1 className="mb-1 text-center text-xl font-bold">{ev.name}</h1>
        <p className="mb-1 text-center text-sm text-muted-foreground">Banana Calçados · {hide ? "cadastro da live" : "pedido da live"}</p>
        {screen !== "confirm_wa" && <OfficialWhatsAppBanner eventId={ev.id} slug={slug} />}

        {screen === "identify" && (
          <div className="space-y-4 rounded-2xl border p-4">
            <p className="text-sm font-semibold">Seu cadastro só fica confirmado depois de preencher os dados e enviar a mensagem de confirmação no WhatsApp.</p>
            <div className="space-y-1">
              <Label>Seu WhatsApp com DDD</Label>
              <Input inputMode="tel" autoComplete="tel" placeholder="(33) 9.9999-9999" value={maskPhoneBR(phone)} onChange={(e) => setPhone(digitsOnly(e.target.value))} className="h-14 text-lg" />
            </div>
            <div className="space-y-1">
              <Label>@ do Instagram (opcional)</Label>
              <Input placeholder="@seuinsta" value={instagram} onChange={(e) => setInstagram(e.target.value)} />
            </div>
            <Button className="h-14 w-full text-base font-bold" onClick={() => identify()} disabled={busy}>
              {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : "Continuar para preencher meus dados"}
            </Button>
          </div>
        )}

        {screen === "choose_order" && hide && (
          <section className="space-y-4 py-4" aria-label="Escolha seu Instagram">
            <div className="space-y-2">
              <h2 className="text-xl font-bold">Qual destes é o seu Instagram?</h2>
              <p className="text-sm">Mais de uma pessoa informou o final <strong>{digitsOnly(phone).slice(-4)}</strong> nesta live. Toque no seu @ para continuar o cadastro.</p>
            </div>
            {candidates.filter((c) => c.instagram).map((candidate) => (
              <Button key={candidate.instagram} variant="outline" className="min-h-14 w-full whitespace-normal break-words text-lg font-bold" disabled={busy} onClick={() => identify(null, candidate.instagram)}>
                {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : `@${candidate.instagram}`}
              </Button>
            ))}
            <Button variant="ghost" className="min-h-12 w-full" disabled={busy} onClick={() => { setCandidates([]); setSelectedOrderId(null); setScreen("identify"); }}>Voltar e conferir meu WhatsApp</Button>
          </section>
        )}

        {screen === "choose_order" && !hide && (
          <section className="space-y-4 py-4" aria-label="Escolha seu pedido">
            <div className="space-y-2">
              <h2 className="text-xl font-bold">Qual destes pedidos é o seu?</h2>
              <p className="text-sm">Mais de uma pessoa informou o final <strong>{digitsOnly(phone).slice(-4)}</strong> nesta live. Confira seu @, os produtos e o valor antes de escolher.</p>
            </div>
            {candidates.map((candidate) => (
              <article key={candidate.id} className="space-y-3 rounded-lg border p-4">
                <h3 className="break-words text-xl font-bold text-primary">{candidate.instagram ? `@${candidate.instagram}` : "Pedido sem @ informado"}</h3>
                {(candidate.products || []).map((p, i) => (
                  <div key={i} className="flex gap-3">
                    {p.image && <img src={p.image} alt={p.title} className="h-20 w-20 shrink-0 rounded-md object-cover" />}
                    <div className="min-w-0 flex-1">
                      <p className="break-words font-semibold">{p.title}</p>
                      {p.variant && <p className="text-sm text-muted-foreground">{p.variant}</p>}
                      <p className="text-sm">{p.quantity} par{p.quantity === 1 ? "" : "es"} · {brl(p.final_price ?? p.price)}</p>
                    </div>
                  </div>
                ))}
                <p className="text-lg font-bold">Total: {brl(candidate.total || 0)}</p>
                <Button className="min-h-12 w-full whitespace-normal text-base font-bold" disabled={busy} onClick={() => identify(candidate.id)}>
                  {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : "Este é meu pedido"}
                </Button>
              </article>
            ))}
            <Button variant="outline" className="min-h-12 w-full" disabled={busy} onClick={() => { setCandidates([]); setSelectedOrderId(null); setScreen("identify"); }}>Voltar e conferir meu WhatsApp</Button>
          </section>
        )}

        {screen === "product" && primary && (
          <div className="space-y-4">
            {!hide && items.map((p, i) => (
              <div key={i} className="flex gap-3 rounded-2xl border p-3">
                {p.image && <img src={p.image} alt={p.title} className="h-24 w-24 rounded-lg object-cover" />}
                <div className="flex-1">
                  <p className="font-semibold leading-tight">{p.title}</p>
                  {p.variant && <p className="text-sm text-muted-foreground">{p.variant}</p>}
                  <ItemPrice p={p} />
                </div>
              </div>
            ))}
            {!hide && <div className="rounded-2xl border p-3 text-sm">
              <p className="mb-2 flex justify-between"><span>Frete{orders.length > 1 ? " dos pedidos" : ""}</span><strong>{orders.every((o) => o.free_shipping) ? "Grátis" : brl(orders.reduce((sum, o) => sum + selfServiceShipping(o), 0))}</strong></p>
              <p className="text-lg font-bold">{brl(pixAll)} no Pix</p>
              <p className="text-muted-foreground">ou {brl(totalAll)} no cartão</p>
              {freeCount > 0 && <p className="font-semibold">Até {freeCount}x sem juros{orders.length === 1 && offers[0]?.free ? ` de ${brl(offers[0].free.installmentAmount)}` : " por pedido"}</p>}
              {interestCount > 0 && <p className="text-muted-foreground">Ou até {interestCount}x com juros — parcelas e total apresentados antes de pagar.</p>}
              {orders.length > 1 && <p className="text-xs text-muted-foreground">As condições são calculadas pelo valor de cada pedido.</p>}
              {ev.product_notice && !lifetime && <p className="mt-2 text-xs text-muted-foreground">{ev.product_notice}</p>}
            </div>}
            {!hide && reserveLeft !== null && !reserveExpired && (
              <div className="flex items-center gap-2 rounded-2xl bg-muted p-3 text-sm">
                <Clock className="h-4 w-4" /> Reservado pra você por <strong>{formatMmSs(reserveLeft)}</strong>
              </div>
            )}
            {ev.prize_name && !registrationConfirmed && (
              <SelfServicePrizeBanner name={ev.prize_name} image={ev.prize_image_url} left={prizeLeft} active={prizeTimer} description={prizeActive ? "Confirme seus dados antes do tempo acabar para concorrer ao sorteio." : primary.registered_at || known ? "Confira e confirme seus dados para concluir seu cadastro no WhatsApp." : "O prazo para cadastrar e concorrer terminou. Você ainda pode confirmar seus dados."} />
            )}
            {registrationConfirmed ? (
              <div className="grid gap-2">
                <p className="text-center text-sm font-semibold text-primary">Cadastro confirmado ✅</p>
                {orders.filter((o) => o.id).map((o, i) => <Button key={o.id} asChild className="h-14 w-full text-base font-bold"><a href={`/pedido/${slug}/carrinho/${o.id}`}>Pagar meu pedido{orders.length > 1 ? ` ${i + 1}` : ""}</a></Button>)}
              </div>
            ) : reserveExpired ? (
              <div className="space-y-3 rounded-2xl border border-destructive/40 p-4 text-center">
                <p className="font-semibold">Reserva expirada — fale no WhatsApp</p>
                {waLink && <Button asChild className="w-full"><a href={waLink} target="_blank" rel="noreferrer"><MessageCircle className="mr-2 h-4 w-4" />Falar no WhatsApp</a></Button>}
              </div>
            ) : null}
            {!registrationConfirmed && !reserveExpired && lifetimeCard}
          </div>
        )}

        {screen === "no_order" && (
          <div className="space-y-4 py-4 text-center">
            {!hide && <p>{known ? "Ainda não encontrei um pedido seu nesta live, mas você já tem cadastro." : "Ainda não encontrei um pedido seu nesta live. Preencha seus dados abaixo e confirme no WhatsApp."}</p>}
            {lifetimeCard}
          </div>
        )}

        {screen === "code" && (
          <div className="space-y-4 rounded-2xl border p-4">
            <p className="text-center font-semibold">Já te conhecemos! Enviamos um código no seu WhatsApp</p>
            <Input inputMode="numeric" autoComplete="one-time-code" placeholder="Código" value={code} onChange={(e) => setCode(digitsOnly(e.target.value).slice(0, 8))} className="h-14 text-center text-2xl tracking-widest" />
            <Button className="h-14 w-full font-bold" onClick={verify} disabled={busy || code.length < 4}>
              {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : "Confirmar código"}
            </Button>
            <Button type="button" variant="link" className="w-full text-xs" onClick={async () => {
              if (!reuseRegistration) { goRegister(); return; }
              const r = await call({ action: "send_code", slug, phone: digitsOnly(phone) });
              if (!r?.ok) toast.error(r?.error || "Não foi possível reenviar o código.");
            }}>Reenviar código</Button>
          </div>
        )}

        {showRegistration && (
          <div className="mt-5 space-y-3 border-t pt-5">
            {screen === "register" && prizeTimer && (
              <SelfServicePrizeBanner name={ev.prize_name || ""} image={ev.prize_image_url} left={prizeLeft} active={prizeTimer} description="Conclua seu cadastro antes do tempo acabar para concorrer ao sorteio." />
            )}
            {hide && <p className="rounded-xl border border-primary/40 bg-primary/5 p-3 text-sm font-semibold">{NO_CHARGE_NOTICE}</p>}
            {known ? (
              <div className="space-y-1 rounded-xl border border-primary/40 bg-primary/5 p-3">
                <h2 className="text-lg font-bold">Você já tem cadastro ✅</h2>
                <p className="text-sm font-semibold">{hide ? "Só confira se seus dados estão corretos e confirme seu cadastro." : orders.length ? "Só confira se seus dados estão corretos e confirme seu pedido." : "Só confirme aqui se seus dados estão corretos."}</p>
                <p className="text-xs text-muted-foreground">{hide ? "Ao confirmar, o WhatsApp abre com a mensagem pronta. Envie para concluir seu cadastro." : orders.length ? "Ao confirmar, o WhatsApp abre com a mensagem do seu pedido. Envie para receber o link do seu carrinho." : "Ao confirmar, o WhatsApp abre com a mensagem pronta. Envie para concluir."}</p>
              </div>
            ) : (<>
              <h2 className="text-lg font-bold">Preencha seus dados</h2>
              <p className="text-sm font-semibold">Seu cadastro só fica confirmado depois de enviar a mensagem de confirmação no WhatsApp.</p>
            </>)}
            <div className="space-y-1"><Label>Nome completo</Label><Input {...fieldProps("full_name")} autoComplete="section-main name" value={form.full_name} onChange={set("full_name")} />{fieldError("full_name")}</div>
            <div className="space-y-1"><Label>CEP</Label><Input {...fieldProps("cep")} inputMode="numeric" autoComplete="section-main postal-code" value={form.cep} onChange={(e) => { const v = maskCep(e.target.value); setForm((f) => ({ ...f, cep: v })); lookupCep(v); }} />{fieldError("cep")}</div>
            <div className="space-y-1"><Label>Rua</Label><Input {...fieldProps("address")} autoComplete="section-main address-line1" value={form.address} onChange={set("address")} />{fieldError("address")}</div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1"><Label>Número</Label><Input {...fieldProps("address_number")} autoComplete="section-main address-line2" value={form.address_number} onChange={set("address_number")} />{fieldError("address_number")}</div>
              <div className="space-y-1"><Label>Complemento</Label><Input {...fieldProps("complement")} autoComplete="section-main address-line3" value={form.complement} onChange={set("complement")} />{fieldError("complement")}</div>
            </div>
            <div className="space-y-1"><Label>Bairro</Label><Input {...fieldProps("neighborhood")} autoComplete="section-main address-level3" value={form.neighborhood} onChange={set("neighborhood")} />{fieldError("neighborhood")}</div>
            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-2 space-y-1"><Label>Cidade</Label><Input {...fieldProps("city")} autoComplete="section-main address-level2" value={form.city} onChange={set("city")} />{fieldError("city")}</div>
              <div className="space-y-1"><Label>UF</Label><Input {...fieldProps("state")} autoComplete="section-main address-level1" maxLength={2} value={form.state} onChange={set("state")} />{fieldError("state")}</div>
            </div>
            <button type="button" className="text-sm font-semibold text-primary underline" onClick={() => setUseAlt((v) => !v)}>
              {useAlt ? "Usar meu endereço principal" : "Enviar para outro endereço"}
            </button>
            {useAlt && (
              <div className="space-y-3 rounded-xl border border-primary/40 p-3">
                <p className="text-xs font-semibold text-muted-foreground">{hide ? "Endereço de entrega (seu endereço principal continua salvo)" : "Endereço de entrega deste pedido (seu endereço principal continua salvo)"}</p>
                <div className="space-y-1"><Label>CEP de entrega</Label><Input {...fieldProps("alt_cep")} inputMode="numeric" autoComplete="section-alt postal-code" value={alt.cep} onChange={(e) => { const v = maskCep(e.target.value); setAlt((a) => ({ ...a, cep: v })); lookupAltCep(v); }} />{fieldError("alt_cep")}</div>
                <div className="space-y-1"><Label>Rua</Label><Input {...fieldProps("alt_address")} autoComplete="section-alt address-line1" value={alt.address} onChange={(e) => setAlt((a) => ({ ...a, address: e.target.value }))} />{fieldError("alt_address")}</div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1"><Label>Número</Label><Input {...fieldProps("alt_address_number")} autoComplete="section-alt address-line2" value={alt.address_number} onChange={(e) => setAlt((a) => ({ ...a, address_number: e.target.value }))} />{fieldError("alt_address_number")}</div>
                  <div className="space-y-1"><Label>Complemento</Label><Input {...fieldProps("alt_complement")} autoComplete="section-alt address-line3" value={alt.complement} onChange={(e) => setAlt((a) => ({ ...a, complement: e.target.value }))} />{fieldError("alt_complement")}</div>
                </div>
                <div className="space-y-1"><Label>Bairro</Label><Input {...fieldProps("alt_neighborhood")} autoComplete="section-alt address-level3" value={alt.neighborhood} onChange={(e) => setAlt((a) => ({ ...a, neighborhood: e.target.value }))} />{fieldError("alt_neighborhood")}</div>
                <div className="grid grid-cols-3 gap-2">
                  <div className="col-span-2 space-y-1"><Label>Cidade</Label><Input {...fieldProps("alt_city")} autoComplete="section-alt address-level2" value={alt.city} onChange={(e) => setAlt((a) => ({ ...a, city: e.target.value }))} />{fieldError("alt_city")}</div>
                  <div className="space-y-1"><Label>UF</Label><Input {...fieldProps("alt_state")} autoComplete="section-alt address-level1" maxLength={2} value={alt.state} onChange={(e) => setAlt((a) => ({ ...a, state: e.target.value }))} />{fieldError("alt_state")}</div>
                </div>
              </div>
            )}
            <div className="space-y-1">
              <Label>CPF</Label>
              <Input {...fieldProps("cpf")} inputMode="numeric" autoComplete="off" value={form.cpf} onChange={(e) => setForm((f) => ({ ...f, cpf: maskCpf(e.target.value) }))} />{fieldError("cpf")}
            </div>
            <div className="space-y-1"><Label>E-mail</Label><Input {...fieldProps("email")} type="email" autoComplete="section-main email" value={form.email} onChange={set("email")} />{fieldError("email")}</div>
            {askShoe && (
              <div className="space-y-1">
                <Label htmlFor="registration-shoe-size">Qual número você calça? <span className="font-normal text-muted-foreground">(opcional)</span></Label>
                <Input id="registration-shoe-size" inputMode="numeric" autoComplete="off" maxLength={2} placeholder="Ex.: 37" value={shoeSize} onChange={(e) => setShoeSize(e.target.value.replace(/\D/g, "").slice(0, 2))} />
              </div>
            )}
            {attemptedSubmit && Object.keys(errors).length > 0 && <p role="alert" className="text-sm font-semibold text-destructive">Corrija os campos destacados acima para confirmar seu cadastro.</p>}
            <p className="text-sm text-muted-foreground">Ao tocar abaixo, o WhatsApp vai abrir. Envie a mensagem pronta para concluir a confirmação — só abrir o WhatsApp não confirma.</p>
            <Button className="h-14 w-full text-base font-bold" onClick={submit} disabled={busy}>
              {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <><MessageCircle className="mr-2 h-5 w-5" />{hide ? "CONFIRMAR MEU CADASTRO NO WHATSAPP" : known ? (orders.length ? "CONFIRMAR MEU PEDIDO NO WHATSAPP" : "CONFIRMAR MEUS DADOS NO WHATSAPP") : "CONFIRMAR CADASTRO NO WHATSAPP"}</>}
            </Button>
          </div>
        )}

        {screen === "confirm_wa" && (
          <div className="space-y-4 rounded-2xl border p-4 text-center">
            <MessageCircle className="mx-auto h-12 w-12 text-primary" />
            <p className="font-semibold">Falta só um passo: envie a mensagem que abriu no WhatsApp</p>
            <OfficialWhatsAppBanner eventId={ev.id} slug={slug} />
            <ConfirmStepsCard />
            <p className="text-sm font-semibold">{!hide && known && orders.length ? "Seu pedido só fica confirmado depois que essa mensagem chegar para nós." : "Seu cadastro só fica confirmado depois que essa mensagem chegar para nós."}</p>
            <p className="text-sm text-muted-foreground">
              {hide ? "Assim que ela chegar, seu cadastro fica confirmado e a gente te responde por lá." : orders.length ? "Assim que ela chegar, a gente te responde com o link do seu carrinho." : "Assim que ela chegar, seu cadastro fica confirmado."}
            </p>
            {confirmUrl && (
              <Button asChild className="h-14 w-full text-base font-bold">
                <a href={confirmUrl} target="_blank" rel="noreferrer"><MessageCircle className="mr-2 h-5 w-5" />Abrir o WhatsApp</a>
              </Button>
            )}
          </div>
        )}

        {footer}
        <SelfServicePrivacy slug={slug} />
      </div>
    </div>
  );
}

function ItemPrice({ p }: { p: { price: number; quantity: number; full_price?: number; final_price?: number } }) {
  const full = p.full_price ?? p.price;
  const final = p.final_price ?? p.price;
  const brlx = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  if (final >= full - 0.009) return <p className="mt-1 text-sm">{p.quantity}x {brlx(final)}</p>;
  return (
    <div className="mt-1">
      <p className="text-xs text-muted-foreground line-through">De {brlx(full)}</p>
      <p className="text-lg font-extrabold text-primary">{p.quantity}x {brlx(final)} <span className="ml-1 rounded bg-primary px-1.5 py-0.5 align-middle text-[10px] font-bold uppercase text-primary-foreground">preço da live</span></p>
    </div>
  );
}
