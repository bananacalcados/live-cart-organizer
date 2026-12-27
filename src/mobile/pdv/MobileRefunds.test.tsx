import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
const m = vi.hoisted(() => ({ invoke: vi.fn(), password: vi.fn(), search: vi.fn(), can: true, admin: false, events: vi.fn(), remove: vi.fn(), toast: vi.fn() }));
const saleId = "11111111-1111-4111-8111-111111111111";
const row = { id: "refund-1", source: "pos_sale", source_id: saleId, amount: 125.5, gateway: "mercadopago", reason: "devolucao", customer_name: "Cliente Simulada", source_label: "Venda #TESTE", status: "aguardando_aprovacao" };
const totals = { pending_amount: 125.5, pending_count: 1, open_amount: 205.5, open_count: 2, completed_amount: 80, completed_count: 1 };
vi.mock("@/integrations/supabase/client", () => ({ supabase: {
  functions: { invoke: m.invoke }, auth: { getUser: async () => ({ data: { user: { email: "teste@example.invalid" } } }), signInWithPassword: m.password },
  channel: () => ({ on: (...args: unknown[]) => { m.events(...args); return { subscribe: () => ({}) }; } }), removeChannel: m.remove,
  from: (table: string) => {
    const data = table === "pos_sales" ? [{ id: "11111111-1111-4111-8111-111111111111", created_at: "2026-12-07T12:00:00Z", total: 125.5, status: "paid", payment_method: "pix", payment_gateway: "mercadopago" }] : [];
    const q: Record<string, unknown> = { then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data }).then(resolve) };
    for (const key of ["select", "or", "gte", "order", "limit", "ilike", "in"]) q[key] = () => q;
    return q;
  },
} }));
vi.mock("@/hooks/useCanRefund", () => ({ useCanRefund: () => m.can }));
vi.mock("@/hooks/useIsAdmin", () => ({ useIsAdmin: () => ({ isAdmin: m.admin }) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: m.toast }) }));
vi.mock("@/lib/posCustomerResolve", () => ({ searchPosAndUnifiedCustomers: m.search }));
vi.mock("@/components/refunds/ManualRefundDialog", () => ({ ManualRefundDialog: () => null }));
vi.mock("@/components/refunds/RefundFiscalNotice", () => ({ RefundFiscalNotice: () => null }));
vi.mock("@/components/refunds/RefundWindowNotice", () => ({ RefundWindowNotice: () => null }));
vi.mock("@/components/refunds/RefundReceiptButton", () => ({ RefundReceiptButton: () => null }));
vi.mock("@/components/refunds/SendRefundReceiptButton", () => ({ SendRefundReceiptButton: () => null }));
vi.mock("@/components/refunds/RefundRowCard", () => ({ RefundRowCard: ({ actions }: { actions: React.ReactNode }) => <article>{actions}</article> }));
vi.mock("@/components/refunds/RefundFiscalPendingPanel", () => ({ RefundFiscalPendingPanel: () => null }));
vi.mock("./MobileExpedition", () => ({ MobileExpedition: () => null }));
import { MobileRefunds } from "./MobileRefunds";
import { MobileExpeditionArea } from "./MobileExpeditionArea";
import { RefundDecisionButtons } from "@/components/refunds/RefundDecisionButtons";
import { RefundRequestDialog } from "@/components/refunds/RefundRequestDialog";
import type { RefundListRow } from "@/lib/refunds";

function mount(element: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false, refetchOnMount: false } } });
  return render(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
}
const calls = (action: string) => m.invoke.mock.calls.filter(([, opts]) => opts.body.action === action);
beforeEach(() => {
  vi.clearAllMocks(); m.can = true; m.admin = false;
  vi.stubGlobal("PointerEvent", MouseEvent);
  if (!Element.prototype.hasPointerCapture) Element.prototype.hasPointerCapture = () => false;
  if (!Element.prototype.releasePointerCapture) Element.prototype.releasePointerCapture = () => {};
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  m.password.mockResolvedValue({ error: null });
  m.search.mockResolvedValue([{ id: "customer", name: "Cliente Simulada", whatsapp: "5533999998888" }]);
  m.invoke.mockImplementation(async (_name: string, { body }: { body: Record<string, unknown> }) => {
    if (body.action === "list") return { data: { ok: true, rows: body.scope === "pending" ? [row] : [], hasMore: body.scope === "history" && body.page === 0, isAdmin: m.admin, ...(body.include_totals ? { totals } : {}) }, error: null };
    if (body.action === "preview") return { data: { ok: true, gateway: "Mercado Pago", source: { id: saleId, customerName: "Cliente Simulada", channel: "pdv", shipped: false }, payment: { method: "pix", type: "bank_transfer", amount: 125.5 }, remaining: 125.5 }, error: null };
    if (body.action === "fiscal_check") return { data: { allowed: true }, error: null };
    if (body.action === "eligibility") return { data: { results: [{ source: "pos_sale", id: saleId, eligible: true, method: "pix", remaining: 125.5 }] }, error: null };
    return { data: { ok: true, pending_approval: true, message: "Solicitação recebida" }, error: null };
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
describe("estornos mobile sem operações reais", () => {
  it("entrada direta sem permissão não consulta estornos", async () => {
    m.can = false;
    mount(<MemoryRouter initialEntries={["/estornos"]}><MobileExpeditionArea storeId="store" /></MemoryRouter>);
    await act(async () => {});
    expect(m.invoke).not.toHaveBeenCalled();
  });
  it("abre três listas limitadas a 50, sem busca automática e sem filtro de solicitante", async () => {
    mount(<MobileRefunds storeId="store" />);
    await waitFor(() => expect(calls("list")).toHaveLength(3));
    expect(calls("list").map(([, o]) => o.body.scope).sort()).toEqual(["active", "history", "pending"]);
    for (const [name, o] of calls("list")) { expect(name).toBe("mp-refund"); expect(o.body.limit).toBe(50); expect(o.body.page).toBe(0); expect(o.body.search).toBeUndefined(); expect(o.body.requested_by).toBeUndefined(); }
    expect(screen.queryByRole("button", { name: "Aprovar" })).toBeNull();
  });
  it("mostra no topo o total exato aguardando aprovação, sem consulta extra", async () => {
    mount(<MobileRefunds storeId="store" />);
    const dashboard = await screen.findByRole("region", { name: "Total aguardando aprovação" });
    await screen.findByText("R$ 125,50");
    expect(dashboard).toHaveTextContent("R$ 125,50");
    expect(dashboard).toHaveTextContent("1 estorno(s)");
    expect(screen.getByRole("region", { name: "Total de estornos realizados no período" })).toHaveTextContent("R$ 80,00");
    expect(calls("list")).toHaveLength(3);
    expect(calls("list").find(([, o]) => o.body.scope === "history")?.[1].body.include_totals).toBe(true);
  });
  it("busca apenas no servidor e carrega a próxima página com os mesmos filtros", async () => {
    mount(<MobileRefunds storeId="store" />);
    await waitFor(() => expect(calls("list")).toHaveLength(3));
    const input = screen.getByRole("searchbox");
    fireEvent.change(input, { target: { value: "autofill" } });
    await act(async () => { await new Promise(r => setTimeout(r, 450)); });
    expect(calls("list")).toHaveLength(3);
    fireEvent.keyDown(input, { key: "A" }); fireEvent.change(input, { target: { value: "Ana" } });
    await waitFor(() => expect(calls("list").at(-1)?.[1].body.search).toBe("Ana"));
    fireEvent.click(await screen.findByRole("button", { name: "Carregar mais" }));
    await waitFor(() => expect(calls("list").at(-1)?.[1].body.page).toBe(1));
    expect(calls("list").at(-1)?.[1].body).toMatchObject({ scope: "history", search: "Ana", show_failures: true, limit: 50 });
  });
  it("aprovar exige confirmação e senha, e toque duplo envia uma única aprovação", async () => {
    m.admin = true;
    mount(<RefundDecisionButtons mobile refundId={row.id} row={row as RefundListRow} />);
    fireEvent.click(screen.getByRole("button", { name: "Aprovar" }));
    await screen.findByText("Mercado Pago", { exact: false });
    expect(calls("approve")).toHaveLength(0);
    const confirm = screen.getByRole("button", { name: "Confirmar estorno" });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Confirme sua senha do sistema"), { target: { value: "senha-ficticia" } });
    await waitFor(() => expect(confirm).not.toBeDisabled());
    m.password.mockImplementation(() => new Promise(() => {}));
    await act(async () => { fireEvent.click(confirm); fireEvent.click(confirm); });
    expect(m.password).toHaveBeenCalledTimes(1);
    expect(calls("approve")).toHaveLength(0);
  });
  it("status e origem do histórico são enviados ao mesmo serviço, sem filtrar linhas no celular", async () => {
    mount(<MobileRefunds storeId="store" />);
    await waitFor(() => expect(calls("list")).toHaveLength(3));
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Status dos estornos" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "Recusado" }));
    await waitFor(() => expect(calls("list").at(-1)?.[1].body.status).toBe("recusado"));
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Origem dos estornos" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: /^PDV$/ }));
    await waitFor(() => expect(calls("list").at(-1)?.[1].body.channel).toBe("pdv"));
    expect(calls("list").at(-1)?.[1].body).toMatchObject({ scope: "history", status: "recusado", channel: "pdv", page: 0, limit: 50 });
  });
  it("não repete consultas por relógio e agrupa alterações recebidas em tempo real", async () => {
    mount(<MobileRefunds storeId="store" />);
    await waitFor(() => expect(calls("list")).toHaveLength(3));
    vi.useFakeTimers();
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(calls("list")).toHaveLength(3);
    const receive = m.events.mock.calls[0][2] as () => void;
    await act(async () => { for (let i = 0; i < 10; i++) receive(); await vi.advanceTimersByTimeAsync(1600); });
    expect(calls("list")).toHaveLength(6);
  });
  it("usa a aprovação desktop e mostra o motivo real do gateway, sem repetir", async () => {
    const refreshed = vi.fn();
    mount(<RefundDecisionButtons mobile refundId={row.id} row={row as RefundListRow} onDone={refreshed} />);
    fireEvent.click(screen.getByRole("button", { name: "Aprovar" }));
    await screen.findByText("Mercado Pago", { exact: false });
    fireEvent.change(screen.getByLabelText("Confirme sua senha do sistema"), { target: { value: "senha-ficticia" } });
    const original = m.invoke.getMockImplementation();
    m.invoke.mockImplementation(async (name, opts) => opts.body.action === "approve" ? { data: { error: "Prazo de estorno encerrado na operadora." }, error: null } : original?.(name, opts));
    const confirm = screen.getByRole("button", { name: "Confirmar estorno" });
    await waitFor(() => expect(confirm).not.toBeDisabled());
    await act(async () => { fireEvent.click(confirm); fireEvent.click(confirm); });
    await screen.findByRole("alert");
    expect(calls("approve")).toHaveLength(1);
    expect(calls("approve")[0]).toEqual(["mp-refund", { body: { action: "approve", id: "refund-1", fiscal_override: false, fiscal_override_reason: "" } }]);
    expect(screen.getByRole("alert")).toHaveTextContent("Prazo de estorno encerrado na operadora.");
    expect(calls("execute")).toHaveLength(0);
    expect(refreshed).toHaveBeenCalledTimes(1);
  });
  it("recusa exige motivo e usa a mesma ação do desktop", async () => {
    mount(<RefundDecisionButtons mobile refundId={row.id} row={row as RefundListRow} />);
    fireEvent.click(screen.getByRole("button", { name: "Recusar" }));
    const confirm = screen.getByRole("button", { name: "Confirmar recusa" });
    fireEvent.change(screen.getByLabelText("Confirme sua senha do sistema"), { target: { value: "senha-ficticia" } });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Pedido incorreto" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(calls("reject")).toHaveLength(1));
    expect(calls("reject")[0][1].body).toEqual({ action: "reject", id: "refund-1", rejected_reason: "Pedido incorreto" });
    expect(calls("approve")).toHaveLength(0);
  });
  it("senha incorreta nunca chama a aprovação", async () => {
    m.password.mockResolvedValue({ error: new Error("invalid") });
    mount(<RefundDecisionButtons mobile refundId={row.id} row={row as RefundListRow} />);
    fireEvent.click(screen.getByRole("button", { name: "Aprovar" }));
    await screen.findByText("Mercado Pago", { exact: false });
    fireEvent.change(screen.getByLabelText("Confirme sua senha do sistema"), { target: { value: "errada" } });
    const confirm = screen.getByRole("button", { name: "Confirmar estorno" });
    await waitFor(() => expect(confirm).not.toBeDisabled());
    fireEvent.click(confirm);
    await screen.findByRole("alert");
    expect(calls("approve")).toHaveLength(0);
    expect(screen.getByRole("alert")).toHaveTextContent("Senha incorreta");
  });
  it("falha na conferência fiscal bloqueia aprovação e cancelar não movimenta dinheiro", async () => {
    const original = m.invoke.getMockImplementation();
    m.invoke.mockImplementation(async (name, opts) => opts.body.action === "fiscal_check" ? { data: { allowed: false, error: "Devolução ainda não conferida" }, error: null } : original?.(name, opts));
    mount(<RefundDecisionButtons mobile refundId={row.id} row={row as RefundListRow} />);
    fireEvent.click(screen.getByRole("button", { name: "Aprovar" }));
    await screen.findByText("Devolução ainda não conferida");
    fireEvent.change(screen.getByLabelText("Confirme sua senha do sistema"), { target: { value: "senha-ficticia" } });
    expect(screen.getByRole("button", { name: "Confirmar estorno" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(calls("approve")).toHaveLength(0);
    expect(m.password).not.toHaveBeenCalled();
  });
  it("solicita pelo diálogo desktop com os mesmos dados, sem aprovação automática da equipe", async () => {
    mount(<RefundRequestDialog mobile />);
    fireEvent.click(screen.getByRole("button", { name: "Novo estorno" }));
    fireEvent.change(screen.getByPlaceholderText("Buscar por nome, telefone ou CPF"), { target: { value: "Cliente" } });
    fireEvent.click(await screen.findByRole("button", { name: /Cliente Simulada/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Estorno" }));
    await screen.findByText("Disponível para estorno:");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "devolucao" } });
    fireEvent.click(screen.getByRole("button", { name: "Revisar e confirmar" }));
    fireEvent.click(await screen.findByRole("button", { name: "Enviar solicitação de estorno" }));
    await waitFor(() => expect(calls("execute")).toHaveLength(1));
    expect(calls("execute")[0][1].body).toMatchObject({ action: "execute", source: "pos_sale", id: saleId, amount: 125.5, reason: "devolucao", cancel_order: false });
    expect(calls("approve")).toHaveLength(0);
    expect(m.password).not.toHaveBeenCalled();
  });
  it("administrador usa a mesma confirmação de valor e senha no novo estorno, sem duplicar", async () => {
    m.admin = true;
    mount(<RefundRequestDialog mobile />);
    fireEvent.click(screen.getByRole("button", { name: "Novo estorno" }));
    fireEvent.change(screen.getByPlaceholderText("Buscar por nome, telefone ou CPF"), { target: { value: "Cliente" } });
    fireEvent.click(await screen.findByRole("button", { name: /Cliente Simulada/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Estorno" }));
    await screen.findByText("Disponível para estorno:");
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "devolucao" } });
    fireEvent.click(screen.getByRole("button", { name: "Revisar e confirmar" }));
    const confirm = await screen.findByRole("button", { name: "Confirmar estorno" });
    fireEvent.click(confirm);
    expect(calls("execute")).toHaveLength(0);
    fireEvent.change(screen.getByPlaceholderText("0,00"), { target: { value: "125,50" } });
    fireEvent.change(screen.getByPlaceholderText("••••••••"), { target: { value: "senha-ficticia" } });
    await act(async () => { fireEvent.click(confirm); fireEvent.click(confirm); });
    await waitFor(() => expect(calls("execute")).toHaveLength(1));
    expect(m.password).toHaveBeenCalledTimes(1);
    expect(calls("execute")[0][1].body.amount).toBe(125.5);
  });
});