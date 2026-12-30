import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PACE_CONFIG, activeMismatch, colorsForSize, commentMentionsOtherCode, commentOrdersModel, countPaceOrders, fewSizesWarning, mismatchMessage, modelSizes,
  normalizePaceConfig, orderHasModel, paceModelName, paceStatus,
  type PaceMismatch, type PaceModel,
} from "@/lib/livePace";
import { LivePaceBanner } from "@/components/events/LivePaceBanner";
import type { LivePace } from "@/hooks/useLivePace";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (...args: unknown[]) => rpc(...args) } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const MIN = 60_000;
const t0 = Date.parse("2026-12-30T20:00:00.000Z");
const model: PaceModel = {
  master_id: "m1", name: "C30796.0001 Tênis 530", shopify_product_id: "111",
  codes: [
    { code: "T280", color: "Verde", sizes: [{ size: "34", stock: 1 }, { size: "35", stock: 2 }, { size: "36", stock: 3 }, { size: "37", stock: 2 }, { size: "39", stock: 0 }] },
    { code: "T281", color: "Branco", sizes: [{ size: "35", stock: 1 }, { size: "37", stock: 0 }, { size: "39", stock: 2 }] },
    { code: "T282", color: "Preto", sizes: [{ size: "37", stock: 4 }] },
  ],
};
const status = (minutesIn: number, signals: number[] = [], config = DEFAULT_PACE_CONFIG) =>
  paceStatus({ startedAt: t0, signals, now: t0 + minutesIn * MIN, config, modelName: "Tênis 530" });

describe("aviso de troca de produto (relógio por modelo)", () => {
  it("sem pedido: amarelo aos 4 min e vermelho aos 6 min", () => {
    expect(status(3.9).level).toBe("none");
    expect(status(4)).toMatchObject({ level: "amarelo", kind: "sem_pedido", message: "Há 4 min no Tênis 530 sem pedido. Prepare a troca." });
    expect(status(5.9).level).toBe("amarelo");
    expect(status(6.5)).toMatchObject({ level: "vermelho", message: "Há 6 min no Tênis 530 sem pedido. Troque de produto." });
  });
  it("já teve pedido e parou: amarelo com 6 min e vermelho com 10 min desde o último pedido", () => {
    const last = t0 + 2 * MIN;
    expect(status(7.9, [t0 + MIN, last]).level).toBe("none"); // 5,9 min desde o último
    expect(status(8, [t0 + MIN, last])).toMatchObject({ level: "amarelo", kind: "parou", orders: 2 });
    expect(status(12, [last])).toMatchObject({ level: "vermelho", message: "Último pedido do Tênis 530 foi há 10 min. Troque de produto." });
  });
  it("some sozinho quando chega pedido", () => {
    expect(status(7).level).toBe("vermelho");
    expect(status(7, [t0 + 6.9 * MIN])).toMatchObject({ level: "none", message: null, orders: 1 });
  });
  it("pedido de antes da primeira cor do modelo não conta", () => {
    expect(status(6, [t0 - MIN])).toMatchObject({ level: "vermelho", kind: "sem_pedido", orders: 0 });
  });
  it("mostra há quanto tempo está no modelo e identifica o aviso para registrar uma vez por pedido", () => {
    const s = status(12, [t0 + 2 * MIN]);
    expect(Math.floor(s.onModelMinutes)).toBe(12);
    expect(s.ref).toBe(new Date(t0 + 2 * MIN).toISOString());
    expect(status(6).ref).toBe("");
  });
  it("tempos vêm da configuração geral; desligar de emergência cala os avisos", () => {
    const cfg = normalizePaceConfig({ no_order_yellow: 2, no_order_red: 3 });
    expect(status(2, [], cfg).level).toBe("amarelo");
    expect(status(3, [], cfg).level).toBe("vermelho");
    expect(status(30, [], normalizePaceConfig({ enabled: false })).level).toBe("none");
  });
  it("ligado por padrão, sem som, e o vermelho nunca vem antes do amarelo", () => {
    expect(normalizePaceConfig(null)).toEqual({ enabled: true, no_order_yellow: 4, no_order_red: 6, stalled_yellow: 6, stalled_red: 10, min_sizes: 4, sound: false, grace_after_switch: 3, mismatch_window: 3, mismatch_min: 2 });
    expect(normalizePaceConfig({ grace_after_switch: 0, mismatch_min: 99 })).toMatchObject({ grace_after_switch: 0, mismatch_min: 2 });
    expect(normalizePaceConfig({ no_order_yellow: 8, no_order_red: 5, stalled_yellow: "x" })).toMatchObject({ no_order_yellow: 8, no_order_red: 8, stalled_yellow: 6 });
  });
});

describe("sinal de pedido do modelo", () => {
  const codes = ["T280", "T281", "T282"];
  it("comentário com código de qualquer cor do modelo + número conta", () => {
    expect(commentOrdersModel("quero t280 37", codes)).toBe(true);
    expect(commentOrdersModel("T-281 no 35 final 4494", codes)).toBe(true);
    expect(commentOrdersModel("t 282 tamanho 37,5", codes)).toBe(true);
  });
  it("comentário comum, código sem número e código de outro modelo não contam", () => {
    expect(commentOrdersModel("que lindo esse verde, quero", codes)).toBe(false);
    expect(commentOrdersModel("T280", codes)).toBe(false);        // os dígitos do código não viram número
    expect(commentOrdersModel("S100 36", codes)).toBe(false);
    expect(commentOrdersModel("tem no 37?", codes)).toBe(false);
    expect(commentOrdersModel("T280 37", [])).toBe(false);
  });
  it("pedido com item do modelo conta pelo ERP ou pelo produto da Shopify", () => {
    expect(orderHasModel([{ id: "x", erp_master_id: "m1" }], model)).toBe(true);
    expect(orderHasModel([{ id: "gid://shopify/Product/111-gid://shopify/ProductVariant/9" }], model)).toBe(true);
    expect(orderHasModel([{ id: "gid://shopify/Product/1112-gid://shopify/ProductVariant/9" }], model)).toBe(false);
    expect(orderHasModel([{ id: "x", erp_master_id: "m2" }], model)).toBe(false);
    expect(orderHasModel(null, model)).toBe(false);
  });
  it("produto sem numeração (bolsa, acessório): só o código já vale; calçado continua exigindo número", () => {
    expect(commentOrdersModel("B165 7898", ["B165", "B166"], false)).toBe(true);
    expect(commentOrdersModel("quero a b 166", ["B165", "B166"], false)).toBe(true);
    expect(commentOrdersModel("que bolsa linda", ["B165", "B166"], false)).toBe(false);
    expect(commentOrdersModel("B165 7898", ["B165", "B166"])).toBe(false);
  });
  it("comentário + carrinho da mesma cliente contam um pedido; clientes diferentes e sinais sem cliente contam cada um", () => {
    expect(countPaceOrders([{ at: 1, who: "ana" }, { at: 2, who: "ana" }, { at: 3, who: "bia" }, { at: 4, who: "" }, { at: 5 }])).toBe(4);
    expect(status(3, [t0 + MIN, t0 + 2 * MIN]).orders).toBe(2);
    expect(paceStatus({ startedAt: t0, signals: [t0 + MIN, t0 + 2 * MIN], now: t0 + 3 * MIN, config: DEFAULT_PACE_CONFIG, modelName: "x", orders: 1 }).orders).toBe(1);
  });
});

describe("aviso de marcação errada", () => {
  const mm: PaceMismatch = { master_id: "m9", name: "TENIS SAMBA ADIDAS LISO 02", code: "T233", count: 2, last_at: new Date(t0).toISOString(),
    expires_at: new Date(t0 + 3 * MIN).toISOString(), can_mark: true, marked_name: "BG50666 Bolsa Yves Saint Laurent Grande" };
  it("comentário com código que não é do modelo no ar pede conferência; código do modelo ou comentário comum não", () => {
    expect(commentMentionsOtherCode("T233 35 7622", ["B165", "B166"])).toBe(true);
    expect(commentMentionsOtherCode("B165 7898", ["B165", "B166"])).toBe(false);
    expect(commentMentionsOtherCode("mostra samba", ["B165"])).toBe(false);
    expect(commentMentionsOtherCode("T233 35", [])).toBe(true); // nada marcado
  });
  it("vale enquanto os pedidos são recentes e some ao marcar o modelo pedido", () => {
    expect(activeMismatch(mm, t0 + MIN, "m1")).toBe(mm);
    expect(activeMismatch(mm, t0 + 3 * MIN, "m1")).toBeNull();
    expect(activeMismatch(mm, t0 + MIN, "m9")).toBeNull();
    expect(activeMismatch(null, t0, "m1")).toBeNull();
  });
  it("texto diz o que estão pedindo e o que está marcado", () => {
    expect(mismatchMessage(mm)).toBe("Estão pedindo o T233 (TENIS SAMBA ADIDAS LISO 02) e o marcado é Bolsa Yves Saint Laurent Grande. Marque o produto certo.");
    expect(mismatchMessage({ ...mm, marked_name: null })).toBe("Estão pedindo o T233 (TENIS SAMBA ADIDAS LISO 02) e não há produto marcado. Marque o produto certo.");
  });
});

describe("grade e cores por número", () => {
  it("avisa a grade furada sem bloquear", () => {
    expect(fewSizesWarning(model.codes[0], 4)).toBeNull(); // 34 35 36 37
    expect(fewSizesWarning(model.codes[1], 4)).toBe("Poucos números: só 35 e 39. Mostre só se pedirem.");
    expect(fewSizesWarning(model.codes[2], 4)).toBe("Poucos números: só 37. Mostre só se pedirem.");
    expect(fewSizesWarning({ code: "X", color: null, sizes: [{ size: "36", stock: 0 }] }, 4)).toBe("Sem par em nenhum número. Mostre só se pedirem.");
    expect(fewSizesWarning(model.codes[1], 2)).toBeNull(); // limite configurável
  });
  it("mostra só as cores que têm par no número da cliente", () => {
    expect(modelSizes(model)).toEqual(["34", "35", "36", "37", "39"]);
    expect(colorsForSize(model, "37").map((c) => c.code)).toEqual(["T280", "T282"]);
    expect(colorsForSize(model, "39").map((c) => `${c.code} ${c.color}`)).toEqual(["T281 Branco"]);
    expect(colorsForSize(model, "40")).toEqual([]);
  });
  it("tira a referência interna do nome do modelo", () => {
    expect(paceModelName("C30796.0001 Tênis Casual Sandy")).toBe("Tênis Casual Sandy");
    expect(paceModelName("Tênis 530")).toBe("Tênis 530");
    expect(paceModelName(null)).toBe("produto");
  });
});

describe("faixa no painel da apresentadora", () => {
  const pace = (minutesIn: number, signals: number[] = [], current = model.codes[1]): LivePace => ({
    config: DEFAULT_PACE_CONFIG, session: { id: "s1", master_id: "m1", started_at: new Date(t0).toISOString(), codes: ["T280", "T281"] },
    model, modelName: "Tênis 530", currentColor: current, status: status(minutesIn, signals), onCurrentChange: () => undefined,
    mismatch: null, markOnAir: async () => null, reloadKey: 0,
  });
  beforeEach(() => rpc.mockReset());

  it("mostra tempo, cores, pedidos, números da cor marcada e a grade furada, sem alarme antes da hora", () => {
    render(<LivePaceBanner eventId="e1" pace={pace(2, [t0 + MIN])} />);
    const bar = screen.getByRole("status", { name: "Ritmo da apresentação" });
    expect(bar).toHaveTextContent("No ar: Tênis 530");
    expect(bar).toHaveTextContent("há 2 min");
    expect(bar).toHaveTextContent("2 cores");
    expect(bar).toHaveTextContent("1 pedido");
    expect(bar).toHaveTextContent("T281");
    expect(bar).toHaveTextContent("números com par: 35 39");
    expect(bar).toHaveTextContent("Poucos números: só 35 e 39. Mostre só se pedirem.");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
  it("aviso vermelho aparece e some quando chega pedido", () => {
    const view = render(<LivePaceBanner eventId="e1" pace={pace(6.2)} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Há 6 min no Tênis 530 sem pedido. Troque de produto.");
    expect(screen.getByRole("alert")).toHaveTextContent("2 cores · 0 pedidos");
    view.rerender(<LivePaceBanner eventId="e1" pace={pace(6.3, [t0 + 6.25 * MIN])} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
  it("Cores no número: toca no número e vê só as cores com par; busca outro modelo", async () => {
    rpc.mockResolvedValue({ data: { master_id: "m9", name: "Sandália Lia", shopify_product_id: null, codes: [{ code: "S100", color: "Nude", sizes: [{ size: "36", stock: 1 }] }] } });
    render(<LivePaceBanner eventId="e1" pace={pace(1)} />);
    fireEvent.click(screen.getByRole("button", { name: "Cores no número" }));
    expect(screen.getByRole("button", { name: "Número 37: 2 cores" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Número 37: 2 cores" }));
    const list = screen.getByRole("list", { name: "Cores no número 37" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["T280Verde2 pares", "T282Preto4 pares"]);
    expect(rpc).not.toHaveBeenCalled(); // modelo no ar: sem consulta

    fireEvent.change(screen.getByLabelText("Outro modelo ou código"), { target: { value: "s100" } });
    fireEvent.click(screen.getByRole("button", { name: "Buscar modelo" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("live_model_lookup", { p_event_id: "e1", p_query: "s100" }));
    fireEvent.click(await screen.findByRole("button", { name: "Número 36: 1 cor" }));
    expect(screen.getByRole("list", { name: "Cores no número 36" })).toHaveTextContent("S100");
    expect(screen.getByRole("button", { name: /Voltar para o modelo no ar/ })).toBeInTheDocument();
  });
  it("marcação errada: mostra o aviso com botão para marcar o código pedido e esconde o amarelo/vermelho", async () => {
    const markOnAir = vi.fn(async () => null);
    const mismatch: PaceMismatch = { master_id: "m9", name: "Samba Liso", code: "T233", count: 3, last_at: "", expires_at: "", can_mark: true, marked_name: "Tênis 530" };
    const view = render(<LivePaceBanner eventId="e1" pace={{ ...pace(7), status: { ...status(7), level: "none", message: null }, mismatch, markOnAir }} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Estão pedindo o T233 (Samba Liso) e o marcado é Tênis 530. Marque o produto certo.");
    expect(alert).toHaveTextContent("3 pedidos");
    expect(screen.queryByText(/sem pedido/)).not.toBeInTheDocument();
    fireEvent.click(within(alert).getByRole("button", { name: "Marcar T233 no ar" }));
    await waitFor(() => expect(markOnAir).toHaveBeenCalledWith("T233"));
    // produto que a marcação manual não aceita: aviso sem botão
    view.rerender(<LivePaceBanner eventId="e1" pace={{ ...pace(7), mismatch: { ...mismatch, can_mark: false, marked_name: null }, markOnAir }} />);
    expect(screen.getByRole("alert")).toHaveTextContent("não há produto marcado");
    expect(screen.queryByRole("button", { name: /Marcar T233/ })).not.toBeInTheDocument();
  });
  it("sem produto no ar a faixa fica quieta e o botão continua disponível", () => {
    render(<LivePaceBanner eventId="e1" pace={{ ...pace(1), session: null, model: null, status: null, currentColor: null }} />);
    expect(screen.getByRole("status", { name: "Ritmo da apresentação" })).toHaveTextContent("Nenhum produto no ar.");
    expect(screen.getByRole("button", { name: "Cores no número" })).toBeInTheDocument();
  });
});
