import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, MapPin, Save, Pencil } from "lucide-react";
import { ExpOrder, isPickup } from "./expeditionTypes";
import { ExpShippingFields, ShippingFieldsValue } from "./ExpShippingFields";
import { saveExpeditionShippingCost } from "./shippingCost";
import { isValidCpf, formatCpf, onlyDigitsCpf } from "@/lib/cpfUtils";
import { isOnlineOnlyStore } from "@/lib/pos/onlineStore";
import { fetchExpeditionCustomer } from "./customerHydrate";




interface Props {
  order: ExpOrder;
  storeId: string;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onSaved: () => void;
}

const onlyDigits = (v: string) => (v || "").replace(/\D/g, "");

/**
 * Edição dos dados do pedido/NF-e (cliente + endereço + envio) em qualquer etapa
 * da expedição. NÃO altera itens da venda — evita novos movimentos de estoque.
 */
export function ExpOrderEditDialog({ order, storeId, open, onOpenChange, onSaved }: Props) {
  const pd: any = order.payment_details || {};
  const addr: any = order.shipping_address || {};

  const [saving, setSaving] = useState(false);
  const [cepLoading, setCepLoading] = useState(false);
  const [form, setForm] = useState({
    name: "",
    phone: "",
    cpf: "",
    email: "",
    cep: "",
    address: "",
    number: "",
    complement: "",
    neighborhood: "",
    city: "",
    state: "",
  });
  const [shipping, setShipping] = useState<ShippingFieldsValue>({
    carrier: "",
    courier: "",
    courierProviderId: "",
    cost: "",
  });
  const [sellers, setSellers] = useState<{ id: string; name: string }[]>([]);
  const [sellerId, setSellerId] = useState<string>("");
  const [onlineOnlyStore, setOnlineOnlyStore] = useState(false);

  useEffect(() => {
    if (!open) return;
    supabase
      .from("pos_stores")
      .select("name")
      .eq("id", storeId)
      .maybeSingle()
      .then(({ data }) => setOnlineOnlyStore(isOnlineOnlyStore((data as any)?.name)));
    // A vendedora tem de ser da loja DA VENDA, não da loja de quem está com a Expedição aberta:
    // com "todas as lojas", uma venda da Pérola recebia a homônima do Centro e sumia da tela de pedidos.
    // Venda da loja Site/Live não tem equipe própria e segue com a lista da loja aberta, como sempre.
    let cancelled = false;
    (async () => {
      let sellerStoreId = storeId;
      const saleStoreId = (order as any).store_id as string | undefined;
      if (saleStoreId && saleStoreId !== storeId) {
        const { data: saleStore } = await supabase.from("pos_stores").select("name").eq("id", saleStoreId).maybeSingle();
        if (saleStore && !isOnlineOnlyStore((saleStore as any).name)) sellerStoreId = saleStoreId;
      }
      const { data } = await supabase
        .from("pos_sellers")
        .select("id, name")
        .eq("store_id", sellerStoreId)
        .eq("is_active", true)
        .order("name");
      let list = ((data as any) || []) as { id: string; name: string }[];
      // A venda pode estar na ficha principal da vendedora, que é de outra loja: mostra o nome em vez de campo vazio.
      if (order.seller_id && !list.some((x) => x.id === order.seller_id)) {
        const { data: current } = await supabase.from("pos_sellers").select("id, name").eq("id", order.seller_id).maybeSingle();
        if (current) list = [...list, current as any];
      }
      if (!cancelled) setSellers(list);
    })();
    return () => { cancelled = true; };
  }, [open, storeId, (order as any).store_id, order.seller_id]);


  useEffect(() => {
    if (!open) return;
    setSellerId(order.seller_id || "");
    setForm({
      name: order.customer_name || pd.customer_name || "",
      phone: order.customer_phone || pd.customer_phone || "",
      cpf: order.customer_cpf || pd.customer_cpf || "",
      email: order.customer_email || pd.customer_email || "",
      cep: addr.cep || pd.customer_cep || "",
      address: addr.address || pd.customer_address || "",
      number: addr.number || pd.customer_address_number || "",
      complement: addr.complement || pd.customer_complement || "",
      neighborhood: addr.neighborhood || pd.customer_neighborhood || "",
      city: addr.city || pd.customer_city || "",
      state: addr.state || pd.customer_state || "",
    });
    setShipping({
      carrier: order.shipping_carrier || order.delivery_method || "",
      courier: order.courier_name || "",
      courierProviderId: "",
      cost: order.shipping_cost != null ? String(order.shipping_cost) : "",
    });
    // A venda pode ter nascido sem CPF/e-mail/endereço (PIX avulso, link, live):
    // completamos com a ficha viva do cliente, sem sobrescrever o que já existe.
    let cancelled = false;
    fetchExpeditionCustomer(order).then((c) => {
      if (!c || cancelled) return;
      setForm((f) => ({
        name: f.name || c.name || "",
        phone: f.phone || c.phone || "",
        cpf: f.cpf || (c.cpf ? formatCpf(c.cpf) : ""),
        email: f.email || c.email || "",
        cep: f.cep || c.cep || "",
        address: f.address || c.address || "",
        number: f.number || c.number || "",
        complement: f.complement || c.complement || "",
        neighborhood: f.neighborhood || c.neighborhood || "",
        city: f.city || c.city || "",
        state: f.state || (c.state || "").toUpperCase(),
      }));
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, order.id]);




  const lookupCep = async (rawCep?: string) => {
    const cep = onlyDigits(rawCep ?? form.cep);
    if (cep.length !== 8) return toast.error("Digite um CEP com 8 dígitos");
    setCepLoading(true);
    try {
      const res = await fetch(`https://viacep.com.br/ws/${cep}/json/`);
      const data = await res.json();
      if (data?.erro) return toast.error("CEP não encontrado");
      setForm((f) => ({
        ...f,
        cep,
        address: data.logradouro || f.address,
        neighborhood: data.bairro || f.neighborhood,
        city: data.localidade || f.city,
        state: (data.uf || f.state || "").toUpperCase(),
      }));
      toast.success("Endereço preenchido pelo CEP");
    } catch {
      toast.error("Falha ao consultar CEP");
    } finally {
      setCepLoading(false);
    }
  };

  const cpfDigits = onlyDigitsCpf(form.cpf);
  const cpfInvalid = cpfDigits.length > 0 && !isValidCpf(cpfDigits);

  const save = async () => {
    if (!form.name.trim()) return toast.error("Informe o nome do cliente");
    if (cpfInvalid)
      return toast.error("CPF do cliente inválido — confira os números antes de salvar (a NF-e será rejeitada).");

    if (!isPickup(shipping.carrier) && shipping.carrier) {
      if (onlyDigits(form.cep).length !== 8) return toast.error("CEP inválido (obrigatório para NF-e)");
      if (!form.address.trim()) return toast.error("Informe o logradouro (obrigatório para NF-e)");
      if (!form.number.trim()) return toast.error("Informe o número");
      if (!form.neighborhood.trim()) return toast.error("Informe o bairro");
      if (!form.city.trim() || !form.state.trim()) return toast.error("Informe cidade e UF");
    }

    setSaving(true);
    try {
      const shippingAddress = isPickup(shipping.carrier)
        ? order.shipping_address
        : {
            ...(addr || {}),
            cep: onlyDigits(form.cep),
            address: form.address.trim(),
            number: form.number.trim(),
            complement: form.complement.trim(),
            neighborhood: form.neighborhood.trim(),
            city: form.city.trim(),
            state: form.state.trim().toUpperCase(),
          };

      const { error } = await supabase
        .from("pos_sales")
        .update({
          customer_name: form.name.trim(),
          customer_phone: onlyDigits(form.phone) || null,
          customer_cpf: onlyDigits(form.cpf) || null,
          customer_email: form.email.trim() || null,
          customer_cep: onlyDigits(form.cep) || null,
          customer_city: form.city.trim() || null,
          customer_state: form.state.trim().toUpperCase() || null,
          shipping_address: shippingAddress,
          shipping_carrier: shipping.carrier || null,
          tracking_carrier: shipping.carrier || null,
          courier_name: shipping.courier.trim() || null,
          pickup_store_id: isPickup(shipping.carrier) ? storeId : null,
          seller_id: onlineOnlyStore ? null : sellerId || null,
        } as any)
        .eq("id", order.id);
      if (error) throw error;

      await saveExpeditionShippingCost({
        saleId: order.id,
        storeId,
        carrier: shipping.carrier,
        courierProviderId: shipping.courierProviderId,
        courierName: shipping.courier,
        cost: Number(shipping.cost) || 0,
        customerName: form.name.trim(),
      });

      toast.success("Dados do pedido atualizados");
      onSaved();
      onOpenChange(false);
    } catch (e: any) {
      toast.error(e.message || "Erro ao salvar dados do pedido");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-2xl font-black flex items-center gap-2">
            <Pencil className="h-6 w-6 text-exp-prep" /> Editar dados do pedido / NF-e
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-5">
          <div>
            <h3 className="text-lg font-black mb-2">1. Cliente</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <Label>Nome completo</Label>
                <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </div>
              <div>
                <Label>CPF</Label>
                <Input
                  value={form.cpf}
                  onChange={(e) => setForm({ ...form, cpf: formatCpf(e.target.value) })}
                  inputMode="numeric"
                  placeholder="000.000.000-00"
                  className={cpfInvalid ? "border-destructive focus-visible:ring-destructive" : ""}
                />
                {cpfInvalid && (
                  <p className="mt-1 text-sm font-bold text-destructive">
                    CPF inválido (dígito verificador não confere) — a SEFAZ vai rejeitar a NF-e.
                  </p>
                )}
              </div>

              <div>
                <Label>Telefone</Label>
                <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
              </div>
              <div>
                <Label>E-mail</Label>
                <Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
              </div>
            </div>
          </div>

          <div>
            <h3 className="text-lg font-black mb-2">2. Endereço de entrega (usado na NF-e)</h3>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <Label>CEP</Label>
                <div className="flex gap-2">
                  <Input
                    value={form.cep}
                    onChange={(e) => {
                      const v = e.target.value;
                      setForm({ ...form, cep: v });
                      if (onlyDigits(v).length === 8) lookupCep(v);
                    }}
                    placeholder="00000-000"
                  />
                  <Button type="button" variant="outline" onClick={() => lookupCep()} disabled={cepLoading}>
                    {cepLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <MapPin className="h-4 w-4" />}
                  </Button>
                </div>
              </div>
              <div className="md:col-span-2">
                <Label>Logradouro</Label>
                <Input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
              </div>
              <div>
                <Label>Número</Label>
                <Input value={form.number} onChange={(e) => setForm({ ...form, number: e.target.value })} />
              </div>
              <div>
                <Label>Complemento</Label>
                <Input value={form.complement} onChange={(e) => setForm({ ...form, complement: e.target.value })} />
              </div>
              <div>
                <Label>Bairro</Label>
                <Input value={form.neighborhood} onChange={(e) => setForm({ ...form, neighborhood: e.target.value })} />
              </div>
              <div className="md:col-span-2">
                <Label>Cidade</Label>
                <Input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
              </div>
              <div>
                <Label>UF</Label>
                <Input
                  maxLength={2}
                  value={form.state}
                  onChange={(e) => setForm({ ...form, state: e.target.value.toUpperCase() })}
                />
              </div>
            </div>
          </div>

          {onlineOnlyStore ? (
            <div>
              <h3 className="text-lg font-black mb-2">3. Vendedora</h3>
              <p className="text-sm text-muted-foreground">
                Loja Site/Live não possui vendedora humana — estes pedidos não são atribuídos a ninguém.
              </p>
            </div>
          ) : (
            <div>
              <h3 className="text-lg font-black mb-2">3. Vendedora</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <Label>Vendedora responsável</Label>
                  <Select value={sellerId || "none"} onValueChange={(v) => setSellerId(v === "none" ? "" : v)}>
                    <SelectTrigger>
                      <SelectValue placeholder="Selecionar vendedora" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Sem vendedora definida</SelectItem>
                      {sellers.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {!order.seller_id && order.seller_label && (
                    <p className="text-xs text-muted-foreground mt-1">
                      Atribuição atual (automática): {order.seller_label}
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}


          <div>
            <h3 className="text-lg font-black mb-2">4. Envio</h3>
            <ExpShippingFields value={shipping} onChange={setShipping} compact />

          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              Cancelar
            </Button>
            <Button onClick={save} disabled={saving} className="bg-exp-prep hover:bg-exp-prep/90 text-white font-black">
              {saving ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : <Save className="h-4 w-4 mr-1" />}
              SALVAR DADOS
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default ExpOrderEditDialog;
