import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrderTrackingLinkActions } from "@/components/pos/OrderTrackingLinkActions";
import PublicTracking from "@/pages/PublicTracking";
import {
  availableManualTypes,
  manualFormProblem,
  manualUpdatePreview,
  shipmentManualAction,
  type ShipmentManualState,
} from "@/lib/shipmentTracking";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/useConversationInstance", () => ({
  useConversationInstance: () => ({ effectiveNumberId: null }),
}));
vi.mock("@/lib/shipmentTracking", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/shipmentTracking")>();
  return { ...actual, shipmentManualAction: vi.fn(), getShipmentTracking: vi.fn().mockResolvedValue(null) };
});

const base: ShipmentManualState = {
  shipment_id: "s1", tracking_code: "BCTESTE1", real_tracking_code: "AA123456789BR", fulfillment: "carrier",
  has_code: true, cancelled: false, confirmed: false, released: true, block_reason: null, shipped_confirmation: null,
  updates: [
    { id: "old", type: "atraso_rota", at: "2026-12-01T10:00:00.000Z" },
    { id: "a", type: "passou_cidade", at: "2026-12-02T10:00:00.000Z", city: "Contagem", state: "MG", created_by_name: "Ana", created_at: "2026-12-02T10:01:00.000Z" },
    { id: "b", type: "passou_cidade", at: "2026-12-03T10:00:00.000Z", city: "Betim", state: null, note: "Chega amanhã", created_by_name: "Bia", created_at: "2026-12-03T10:01:00.000Z" },
  ],
  cities: [{ city: "Contagem", state: "MG" }, { city: "Governador Valadares", state: "MG" }],
  log: [{ id: "l1", item_id: "a", action: "criou", actor_name: "Ana", at: "2026-12-02T10:01:00.000Z", type: "passou_cidade", city: "Contagem", method: null }],
};
const noExit: ShipmentManualState = { ...base, real_tracking_code: null, has_code: false, released: false, block_reason: "sem_saida", updates: [], cities: [], log: [] };

const mockAction = vi.mocked(shipmentManualAction);
const serve = (state: ShipmentManualState, after: (action: string, payload: any) => ShipmentManualState = () => state) =>
  mockAction.mockImplementation(async (_sale, action, payload) => (action === "get" ? state : after(action, payload)));
const optionsOf = (label: string) => Array.from((screen.getByLabelText(label) as HTMLSelectElement).options).map((o) => o.value);

describe("atualizações manuais no modal do pedido", () => {
  beforeEach(() => mockAction.mockReset());

  it("mostra várias do mesmo tipo numa lista que rola e mantém o aviso antigo", async () => {
    serve(base);
    render(<OrderTrackingLinkActions saleId="sale-1" />);
    const chip = await screen.findByRole("button", { name: "Atualizações do acompanhamento: 3" });
    expect(chip).toHaveTextContent("Passou por uma cidade");
    expect(chip).toHaveTextContent("+2");
    fireEvent.click(chip);
    const list = await screen.findByRole("list", { name: "Atualizações lançadas" });
    expect(list.className).toContain("overflow-y-auto");
    expect(within(list).getAllByText("Passou por uma cidade")).toHaveLength(2);
    expect(within(list).getByText("Atraso na rota")).toBeInTheDocument();
    expect(within(list).getByText(/^Betim — /)).toBeInTheDocument(); // cidade sem UF: só a cidade
    expect(within(list).getByText(/^Contagem\/MG — /)).toBeInTheDocument();
    expect(within(list).getByText(/Lançada por Bia/)).toBeInTheDocument();
    expect(mockAction).toHaveBeenCalledTimes(1); // uma consulta só, ao abrir o pedido
  });

  it("edita uma por inteiro e apaga outra pelo id, sem regravar a lista", async () => {
    serve(base);
    render(<OrderTrackingLinkActions saleId="sale-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Atualizações do acompanhamento: 3" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Editar Passou por uma cidade de 02\/12/ }));
    fireEvent.change(screen.getByLabelText("O que aconteceu"), { target: { value: "correcao_rota" } });
    fireEvent.change(screen.getByLabelText("Cidade (opcional)"), { target: { value: "governador valadares" } });
    expect((screen.getByLabelText("UF") as HTMLSelectElement).value).toBe("MG"); // sugestão preenche a UF
    fireEvent.change(screen.getByLabelText("Data e hora"), { target: { value: "2026-11-28T13:45" } });
    fireEvent.change(screen.getByLabelText("Observação (opcional)"), { target: { value: " Voltou pra rota " } });
    expect(screen.getByText(/a CLIENTE VÊ este texto/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Salvar correção" }));
    await waitFor(() => expect(mockAction).toHaveBeenCalledWith("sale-1", "edit", {
      id: "a", type: "correcao_rota", at: new Date("2026-11-28T13:45").toISOString(),
      city: "governador valadares", state: "MG", reason: "", note: "Voltou pra rota",
    }));

    fireEvent.click(await screen.findByRole("button", { name: /^Apagar Passou por uma cidade de 03\/12/ }));
    fireEvent.click(screen.getByRole("button", { name: "Apagar" }));
    await waitFor(() => expect(mockAction).toHaveBeenCalledWith("sale-1", "delete", { id: "b" }));
    expect(mockAction.mock.calls.every(([, , payload]) => !Array.isArray(payload) && !("updates" in (payload || {})))).toBe(true);
  });

  it("sem código e sem confirmação só oferece os avisos gerais e explica o motivo", async () => {
    serve(noExit, (action) => (action === "confirm_shipped"
      ? { ...noExit, released: true, confirmed: true, block_reason: null, shipped_confirmation: { method: "mototaxi", by_name: "Ana", at: "2026-12-30T10:00:00.000Z" } }
      : noExit));
    render(<OrderTrackingLinkActions saleId="sale-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Atualização" }));
    expect(await screen.findByText(/não tem código de rastreio, então só aparecem os avisos de antes do envio/)).toBeInTheDocument();
    expect(optionsOf("O que aconteceu")).toEqual(["atraso_separacao", "produto_reposicao", "erro_envio", "conferencia_endereco", "cancelado"]);
    expect(screen.queryByLabelText(/^Cidade/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Este pedido já saiu da loja"));
    fireEvent.change(screen.getByLabelText("Como foi enviado"), { target: { value: "mototaxi" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirmar saída" }));
    await waitFor(() => expect(mockAction).toHaveBeenCalledWith("sale-1", "confirm_shipped", { method: "mototaxi" }));
    expect(await screen.findByText(/Saída confirmada por Ana/)).toBeInTheDocument();
    expect(optionsOf("O que aconteceu")).toContain("passou_cidade");
    expect(screen.queryByLabelText("Este pedido já saiu da loja")).not.toBeInTheDocument(); // pedida uma vez
  });

  it("venda cancelada sem código não oferece a confirmação de saída", async () => {
    serve({ ...noExit, cancelled: true, block_reason: "cancelada" });
    render(<OrderTrackingLinkActions saleId="sale-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Atualização" }));
    expect(await screen.findByText(/Venda cancelada e sem código de rastreio/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Este pedido já saiu da loja")).not.toBeInTheDocument();
    expect(optionsOf("O que aconteceu")).not.toContain("extraviado");
  });

  it("prévia mostra o que a cliente vê e data futura trava o botão", async () => {
    serve(base);
    render(<OrderTrackingLinkActions saleId="sale-1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Atualização" }));
    fireEvent.change(await screen.findByLabelText("O que aconteceu"), { target: { value: "passou_cidade" } });
    expect(screen.getByRole("button", { name: "Publicar atualização" })).toBeDisabled(); // cidade obrigatória
    fireEvent.change(screen.getByLabelText("Cidade"), { target: { value: "Ipatinga" } });
    fireEvent.change(screen.getByLabelText("Observação (opcional)"), { target: { value: "Chega amanhã cedo" } });
    const preview = screen.getByLabelText("Como a cliente vai ver");
    expect(preview).toHaveTextContent("Seu pedido passou por Ipatinga e continua a caminho.");
    expect(preview).toHaveTextContent("Chega amanhã cedo");
    expect(preview).toHaveTextContent("Atualizado pela loja");
    expect(preview).not.toHaveTextContent("Ipatinga/");
    expect(screen.getByRole("button", { name: "Publicar atualização" })).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Data e hora"), { target: { value: "2099-01-01T10:00" } });
    expect(screen.getByRole("button", { name: "Publicar atualização" })).toBeDisabled();
    expect(screen.getByText("A data não pode estar no futuro")).toBeInTheDocument();
  });
});

describe("regras da tela das atualizações", () => {
  const now = new Date("2026-12-30T12:00:00.000Z");
  it("libera os tipos de 'pedido já saiu' só com a saída comprovada", () => {
    expect(availableManualTypes(false)).toEqual(["atraso_separacao", "produto_reposicao", "erro_envio", "conferencia_endereco", "cancelado"]);
    expect(availableManualTypes(true)).toHaveLength(13);
    expect(availableManualTypes(false, "atraso_rota")).toContain("atraso_rota"); // aviso antigo continua editável
  });
  it("aponta o que falta antes de salvar", () => {
    const ok = { type: "atraso_rota" as const, at: "2026-12-29T10:00" };
    expect(manualFormProblem(ok, true, now)).toBeNull();
    expect(manualFormProblem(ok, false, now)).toMatch(/já saiu da loja/);
    expect(manualFormProblem({ ...ok, type: "tentativa_entrega" }, true, now)).toMatch(/motivo/);
    expect(manualFormProblem({ ...ok, type: "passou_cidade" }, true, now)).toMatch(/cidade/);
    expect(manualFormProblem({ ...ok, at: "2027-01-01T10:00" }, true, now)).toMatch(/futuro/);
    expect(manualFormProblem({ ...ok, note: "a".repeat(301) }, true, now)).toMatch(/300/);
  });
  it("texto de correção de rota é o combinado e a prévia não leva cidade em aviso geral", () => {
    expect(manualUpdatePreview({ type: "correcao_rota", at: "2026-12-29T10:00" }, true, now)?.detail)
      .toBe("Seu pedido foi para a unidade errada e já está sendo reencaminhado.");
    expect(manualUpdatePreview({ type: "produto_reposicao", at: "2026-12-29T10:00", city: "Contagem", state: "MG" }, true, now)?.city).toBeUndefined();
  });
});

describe("página pública do acompanhamento", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("mostra a atualização da loja com cidade, observação e marca, sem '/ —' e sem autor", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        tracking_code: "BCTESTE1", status: "Correção de rota", customer_name: "Maria", local_delivery: false, posted_at: null,
        events: [
          { title: "Correção de rota", detail: "Seu pedido foi para a unidade errada e já está sendo reencaminhado.", city: "Contagem", note: "<b>Chega amanhã</b>", manual: true, at: "2026-12-29T10:00:00.000Z" },
          { title: "Atraso na separação", detail: "A separação está demorando.", manual: true, at: "2026-12-28T10:00:00.000Z" },
          { title: "Pedido em trânsito", city: "BELO HORIZONTE", state: "MG", at: "2026-12-27T10:00:00.000Z" },
          { title: "Pedido embalado", at: "2026-12-26T10:00:00.000Z" },
        ],
      }),
    }));
    render(
      <MemoryRouter initialEntries={["/rastreio/BCTESTE1"]}>
        <Routes><Route path="/rastreio/:codigo" element={<PublicTracking />} /></Routes>
      </MemoryRouter>,
    );
    expect((await screen.findAllByText("Correção de rota")).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Atualizado pela loja")).toHaveLength(2);
    expect(screen.getByText("<b>Chega amanhã</b>")).toBeInTheDocument(); // observação sempre como texto puro
    expect(screen.getByText(/^Contagem — /)).toBeInTheDocument();
    expect(screen.getByText(/^BELO HORIZONTE\/MG — /)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\/ —|undefined/);
    expect(document.body.textContent).not.toMatch(/Ana|Bia|Lançada por/);
  });
});
