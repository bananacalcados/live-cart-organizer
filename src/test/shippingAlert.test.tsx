import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { alertNotes, alertsOfOrders, buildShippingNotes, isAlertText, withAlertMark } from "@/lib/pos/shippingAlert";
import { ShippingNotesBlock, ShippingNoteEditDialog, useShippingAlertGate } from "@/components/pos/expedition/ShippingNotes";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc, from: () => ({ select: () => ({ in: () => ({ eq: () => ({ order: () => ({ limit: async () => ({ data: [], error: null }) }) }) }) }) }) } }));

const WARN = "⚠️ ATENÇÃO (auditoria 18/12) — NÃO ENVIAR NO AUTOMÁTICO. Consta como postado, mas não foi conferido.";
const sale = (id: string, extra: Record<string, unknown> = {}) => ({ id: `${id}0000000-0000-4000-8000-000000000000`, total: 100, shipping_notes: null as string | null, expedition_stage: "conferencia", expedition_group_id: null as string | null, ...extra });

describe("observação do envio na Expedição", () => {
  it("só o texto que começa com ⚠ é aviso de atenção", () => {
    expect(isAlertText(WARN)).toBe(true);
    expect(isAlertText("  ⚠ sem a variação do emoji")).toBe(true);
    expect(isAlertText("Entregar à tarde ⚠️")).toBe(false);
    expect(isAlertText(null)).toBe(false);
    expect(withAlertMark("Conferir endereço")).toBe("⚠️ Conferir endereço");
    expect(withAlertMark(WARN)).toBe(WARN);
  });
  it("cada etapa aberta mostra o aviso; pedido concluído guarda o texto sem a faixa", () => {
    for (const stage of ["novo", "preparacao", "separacao", "aguardando", "conferencia"]) {
      const o = sale("a", { shipping_notes: WARN, expedition_stage: stage });
      expect(buildShippingNotes([o])(o)[0].alert, stage).toBe(true);
    }
    const done = sale("b", { shipping_notes: WARN, expedition_stage: "concluido" });
    expect(buildShippingNotes([done])(done)).toEqual([expect.objectContaining({ text: WARN, alert: false })]);
  });
  it("envio unificado: aviso em só um dos pedidos aparece no cartão de todos, identificado pelo pedido", () => {
    const a = sale("a", { expedition_group_id: "g1", shipping_notes: "Entregar à tarde" });
    const b = sale("b", { expedition_group_id: "g1", shipping_notes: WARN, total: 359.99 });
    const c = sale("c", { expedition_group_id: "g1" });
    const other = sale("d", { shipping_notes: WARN });
    const notesFor = buildShippingNotes([a, b, c, other]);
    expect(alertNotes(notesFor(c)).map((n) => n.label)).toEqual(["Pedido #B0000000 · R$\u00a0359,99"]);
    expect(notesFor(a).map((n) => n.saleId)).toEqual([a.id, b.id]);
    expect(notesFor(c).every((n) => n.grouped)).toBe(true);
    expect(notesFor(other)[0].grouped).toBeUndefined();
    // Cartão único da conferência (pedidos juntados)
    expect(alertNotes(notesFor({ ...a, group_order_ids: [a.id, b.id, c.id] })).map((n) => n.saleId)).toEqual([b.id]);
    // Ação em lote com dois pedidos do mesmo envio não repete o aviso
    expect(alertsOfOrders([a, b, c, other], notesFor).map((n) => n.saleId)).toEqual([b.id, other.id]);
  });
  it("faixa de alerta mostra o texto inteiro; observação comum fica em faixa amarela grande", () => {
    const long = `${WARN} ${"Detalhe importante. ".repeat(30)}FIM`;
    render(<ShippingNotesBlock notes={[{ saleId: "1", label: "Pedido #1", text: long, alert: true }, { saleId: "2", label: "Pedido #2", text: "Entregar à tarde", alert: false }]} />);
    expect(screen.getByRole("alert").textContent).toContain("FIM");
    expect(screen.getByRole("alert").textContent).toContain("Pedido #1");
    expect(screen.getByLabelText("Observações do envio").textContent).toContain("Entregar à tarde");
    // observação comum também tem destaque: faixa amarela com letra grande
    expect(screen.getByLabelText("Observações do envio").className).toContain("bg-note-highlight");
    expect(screen.getByText(/Entregar à tarde/).className).toContain("text-lg");
  });
});

function Gate({ notes, onResult }: { notes: Parameters<ReturnType<typeof useShippingAlertGate>["ask"]>[0]; onResult: (ok: boolean) => void }) {
  const gate = useShippingAlertGate();
  return <><button onClick={() => void gate.ask(notes, "concluir este envio").then(onResult)}>agir</button>{gate.dialog}</>;
}
describe("confirmação antes de avançar pedido com aviso", () => {
  const note = { saleId: "1", label: "Pedido #1", text: WARN, alert: true };
  it("mostra o aviso e só libera depois de marcar que leu", async () => {
    const onResult = vi.fn();
    render(<Gate notes={[note]} onResult={onResult} />);
    fireEvent.click(screen.getByText("agir"));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain(WARN);
    expect(dialog.textContent).toContain("Leia antes de concluir este envio");
    expect(screen.getByRole("button", { name: "Continuar" })).toBeDisabled();
    expect(onResult).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Li o aviso e conferi a situação" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Continuar" })); });
    expect(onResult).toHaveBeenCalledWith(true);
  });
  it("Voltar não deixa a ação seguir, e a próxima vez pede a marcação de novo", async () => {
    const onResult = vi.fn();
    render(<Gate notes={[note]} onResult={onResult} />);
    fireEvent.click(screen.getByText("agir"));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Li o aviso e conferi a situação" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Voltar" })); });
    expect(onResult).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByText("agir"));
    await screen.findByRole("alertdialog");
    expect(screen.getByRole("button", { name: "Continuar" })).toBeDisabled();
  });
  it("pedido sem aviso (ou só com observação comum) segue direto, sem janela", async () => {
    const onResult = vi.fn();
    render(<Gate notes={[{ ...note, text: "Entregar à tarde", alert: false }]} onResult={onResult} />);
    await act(async () => { fireEvent.click(screen.getByText("agir")); });
    expect(onResult).toHaveBeenCalledWith(true);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("administrador limpa o aviso pelo cartão", () => {
  it("Limpar aviso + Salvar grava texto vazio só no pedido alterado", async () => {
    rpc.mockReset(); rpc.mockResolvedValue({ error: null });
    const onSaved = vi.fn();
    render(<ShippingNoteEditDialog open targets={[{ saleId: "s1", label: "Pedido #1", text: WARN }, { saleId: "s2", label: "Pedido #2", text: "" }]} onOpenChange={() => {}} onSaved={onSaved} />);
    expect(screen.getByRole("button", { name: "Salvar" })).toBeDisabled();
    fireEvent.click(screen.getAllByRole("button", { name: "Limpar aviso" })[0]);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Salvar" })); });
    expect(rpc.mock.calls).toEqual([["expedition_set_shipping_note", { p_sale_id: "s1", p_note: "" }]]);
    expect(onSaved).toHaveBeenCalled();
  });
});
