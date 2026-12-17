import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

type Row = { id: string; kind: "Pedido" | "Venda PDV"; label: string; created_at: string; note?: string; held?: boolean; stuck?: boolean };

const CANCEL_NOTE: Record<string, string> = {
  pendente: "Oferta: lote esgotado — cancelamento do Pix ainda não confirmado",
  processando: "Oferta: lote esgotado — cancelamento do Pix ainda não confirmado",
  falhou: "Oferta: lote esgotado — o Pix NÃO foi cancelado no provedor",
  nao_cancelavel: "Oferta: lote esgotado — o provedor não deixou cancelar o Pix",
  pago: "Oferta: lote esgotado — o Pix foi pago mesmo assim",
};

/** Pedidos/vendas cujo pagamento veio com valor divergente — conferir à mão. */
export function PaymentReviewPanel() {
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    const [o, s] = await Promise.all([
      supabase.from("orders").select("id, created_at, size_offer_hold, customer:customers(instagram_handle)").eq("payment_review_required", true).order("created_at", { ascending: false }).limit(50),
      supabase.from("pos_sales").select("id, created_at, customer_name, total").eq("payment_review_required", true).order("created_at", { ascending: false }).limit(50),
    ]);
    // Ofertas por tamanho: só consulta o registro de cancelamento quando algum pedido da lista é de oferta sem marca.
    const orderIds = ((o.data as any[]) || []).filter((r) => !r.size_offer_hold).map((r) => r.id);
    const cancels = new Map<string, string>();
    if (orderIds.length) {
      const { data: cx } = await (supabase as any).from("campanha_oferta_pix_cancelamentos").select("order_id, status").in("order_id", orderIds).neq("status", "cancelado").limit(100);
      for (const c of (cx as any[]) || []) cancels.set(c.order_id, c.status);
    }
    // Cancelamento do Pix da oferta que não andou (cancelador fora do ar): aparece aqui mesmo sem outro aviso.
    const { data: stuckRows } = await (supabase as any).from("campanha_oferta_pix_cancelamentos").select("order_id, created_at")
      .in("status", ["pendente", "processando"]).lt("created_at", new Date(Date.now() - 5 * 60 * 1000).toISOString())
      .order("created_at", { ascending: true }).limit(20);
    const listed = new Set(((o.data as any[]) || []).map((r) => r.id));
    const stuck = new Map<string, string>();
    for (const c of (stuckRows as any[]) || []) if (!listed.has(c.order_id) && !stuck.has(c.order_id)) stuck.set(c.order_id, c.created_at);
    const list: Row[] = [
      ...[...stuck].map(([id, created_at]) => ({
        id, kind: "Pedido" as const, label: id.slice(0, 8), created_at, stuck: true,
        note: "Oferta: lote esgotado — o cancelamento automático do Pix não respondeu",
      })),
      ...((o.data as any[]) || []).map((r) => ({
        id: r.id, kind: "Pedido" as const, label: r.customer?.instagram_handle || r.id.slice(0, 8), created_at: r.created_at,
        held: !!r.size_offer_hold && !r.size_offer_hold.liberado_em,
        note: r.size_offer_hold ? "Pago após lote esgotado — fora da Expedição. Troque o produto ou estorne pela tela de Estornos." : CANCEL_NOTE[cancels.get(r.id) || ""],
      })),
      ...((s.data as any[]) || []).map((r) => ({ id: r.id, kind: "Venda PDV" as const, label: `${r.customer_name || r.id.slice(0, 8)} — R$ ${Number(r.total || 0).toFixed(2)}`, created_at: r.created_at })),
    ];
    setRows(list);
    setLoading(false);
  };

  useEffect(() => { load(); }, []);

  const resolve = async (r: Row) => {
    await supabase.from(r.kind === "Pedido" ? "orders" : "pos_sales").update({ payment_review_required: false }).eq("id", r.id);
    setRows((prev) => prev.filter((x) => x.id !== r.id));
  };

  // Pedido "pago após lote esgotado" que a loja decidiu atender: libera e manda para a Expedição.
  const release = async (r: Row) => {
    const { data, error } = await (supabase as any).rpc("campanha_oferta_hold_liberar", { p_order_id: r.id });
    if (error) { window.alert(error.message || "Não foi possível liberar."); return; }
    await supabase.functions.invoke("event-order-route-to-pos", { body: { order_id: r.id } });
    // Liberado: a cliente recebe a confirmação normal que tinha ficado retida (o servidor impede mensagem repetida).
    await supabase.functions.invoke("livete-payment-confirmation", { body: { orderId: r.id } });
    if ((data as any)?.conferir_estoque) window.alert("Pedido liberado. Este evento não tem loja padrão e a venda não é criada sozinha: confira a baixa do par no estoque da Pérola.");
    setRows((prev) => prev.filter((x) => x.id !== r.id));
  };

  // Tenta de novo o cancelamento do Pix da oferta (só administrador; o servidor confere).
  const retryCancel = async () => {
    const { error } = await supabase.functions.invoke("campanha-oferta-cancelar-pix", { body: { source: "painel" } });
    if (error) { window.alert("Não foi possível tentar agora."); return; }
    load();
  };

  return (
    <Card className={rows.length ? "border-destructive" : ""}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          Pagamentos para conferir
          {rows.length > 0 && <Badge variant="destructive">{rows.length}</Badge>}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {loading ? <p className="text-sm text-muted-foreground">Carregando…</p>
          : rows.length === 0 ? <p className="text-sm text-muted-foreground">Nenhum pagamento com valor divergente.</p>
          : rows.map((r) => (
            <div key={r.id} className="flex items-center justify-between gap-2 rounded border p-2 text-sm">
              <div>
                <Badge variant="outline" className="mr-2">{r.kind}</Badge>
                {r.label}
                <span className="ml-2 text-xs text-muted-foreground">{new Date(r.created_at).toLocaleString("pt-BR")}</span>
                {r.note && <p className="mt-1 text-xs font-medium text-destructive">{r.note}</p>}
              </div>
              <div className="flex shrink-0 gap-2">
                {r.held && <Button size="sm" variant="outline" onClick={() => release(r)}>Liberar para a Expedição</Button>}
                {r.stuck && <Button size="sm" variant="outline" onClick={retryCancel}>Tentar cancelar o Pix</Button>}
                {!r.held && !r.stuck && <Button size="sm" variant="outline" onClick={() => resolve(r)}>Conferido</Button>}
              </div>
            </div>
          ))}
      </CardContent>
    </Card>
  );
}
