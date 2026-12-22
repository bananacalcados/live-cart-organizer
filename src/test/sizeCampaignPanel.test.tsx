import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { SizeCampaignPanel } from "@/components/marketing/SizeCampaignPanel";

const h = vi.hoisted(() => ({ rpc: vi.fn(), toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {
  rpc: (...a: any[]) => h.rpc(...a),
  from: () => { const q: any = { select: () => q, eq: () => q, order: () => Promise.resolve({ data: [{ id: "n1", label: "Meta Pérola" }] }), maybeSingle: () => Promise.resolve({ data: null }) }; return q; },
  auth: { getSession: () => Promise.resolve({ data: { session: null } }) },
} }));
vi.mock("sonner", () => ({ toast: h.toast }));

const campaign = {
  id: "c1", nome: "Ofertas 36", event_id: "e1", slug: "ofertas-abc123", tamanhos: ["36"], whatsapp_number_id: "n1", template_name: "ofertas", template_language: "pt_BR",
  template_category: "MARKETING", template_components: [], variables_config: {}, header_media_url: null, intervalo_dias: 7, hora: 10, minuto: 0, dias_semana: [1, 2, 3, 4, 5],
  max_clientes: 200, acumula: "ate_10", controle: false, ativa: false, proxima_execucao: null,
  historico: [{ dia: "2026-12-10", status: "completed", motivo: null, publico: 120, controle: 0, enviadas: 118, cliques: 30, pedidos: 6, pagos: 4, valor: 559.6 }],
};
beforeEach(() => {
  vi.clearAllMocks();
  h.rpc.mockImplementation((name: string) => Promise.resolve(
    name === "campanha_tamanho_painel" ? { data: [campaign], error: null }
      : name === "campanha_tamanho_resumo" ? { data: { foto: "2026-12-17", foto_de_hoje: true, tamanhos: [{ tamanho: "36", clientes: 1132, produtos: 14, pares: 20 }, { tamanho: "37", clientes: 1141, produtos: 0, pares: 0 }] }, error: null }
      : { data: {}, error: null }));
});

describe("tela Campanha por tamanho", () => {
  it("mostra a campanha desligada com o funil do histórico e só liga depois da confirmação", async () => {
    render(<SizeCampaignPanel />);
    expect(await screen.findByText("Desligada: não envia nada.")).toBeTruthy();
    expect(screen.getByText("118 de 120")).toBeTruthy();
    expect(screen.getByText(/559,60/)).toBeTruthy();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(screen.getByRole("switch", { name: "Ligar Ofertas 36" }));
    expect(confirm).toHaveBeenCalled();
    expect(h.rpc).not.toHaveBeenCalledWith("campanha_tamanho_ligar", expect.anything());
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("switch", { name: "Ligar Ofertas 36" }));
    await waitFor(() => expect(h.rpc).toHaveBeenCalledWith("campanha_tamanho_ligar", { p_id: "c1", p_on: true }));
  });

  it("nova campanha mostra clientes e produtos por número e não salva sem nome, número e mensagem", async () => {
    render(<SizeCampaignPanel />);
    fireEvent.click(await screen.findByRole("button", { name: /Nova campanha/ }));
    expect(screen.getByText("1132 clientes")).toBeTruthy();
    expect(screen.getByText("14 produtos · 20 pares")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(h.toast.error).toHaveBeenCalledWith("Dê um nome para a campanha.");
    fireEvent.change(screen.getByLabelText("Nome da campanha"), { target: { value: "Teste" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(h.toast.error).toHaveBeenCalledWith("Marque pelo menos um número.");
    fireEvent.click(screen.getByText("1132 clientes"));
    fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    expect(h.toast.error).toHaveBeenCalledWith("Escolha o WhatsApp e a mensagem aprovada.");
    expect(h.rpc).not.toHaveBeenCalledWith("campanha_tamanho_salvar", expect.anything());
    expect(screen.getByText(/Salvar não envia nada/)).toBeTruthy();
  });

  it("rascunho do 34 só preenche o formulário (número 34, fotos no WhatsApp) e não salva nem envia nada", async () => {
    h.rpc.mockImplementation((name: string) => Promise.resolve(name === "campanha_tamanho_painel" ? { data: [], error: null } : { data: { tamanhos: [{ tamanho: "34", clientes: 313, produtos: 61, pares: 109 }] }, error: null }));
    render(<SizeCampaignPanel />);
    fireEvent.click(await screen.findByRole("button", { name: /Usar rascunho/ }));
    expect((screen.getByLabelText("Nome da campanha") as HTMLInputElement).value).toBe("Ofertas número 34");
    expect(screen.getAllByRole("button", { pressed: true }).some((b) => b.textContent?.includes("313 clientes"))).toBe(true);
    expect((screen.getByLabelText("Fotos por cliente (até 10)") as HTMLInputElement).value).toBe("6");
    expect(h.rpc).not.toHaveBeenCalledWith("campanha_tamanho_salvar", expect.anything());
    expect(h.rpc).not.toHaveBeenCalledWith("campanha_tamanho_aceite", expect.anything());
  });

  it("prévia mostra a mensagem preenchida e as fotos com de/por, sem salvar nem enviar nada", async () => {
    const c = { ...campaign, tamanhos: ["34"], ao_aceitar: "fotos", fotos_qtd: 6,
      template_components: [{ type: "BODY", text: "Oii {{1}} seu cadastro foi confirmado {{2}}" }, { type: "BUTTONS", buttons: [{ type: "QUICK_REPLY", text: "Sim, quero" }] }],
      variables_config: { body_1: { mode: "__first_name__", staticValue: "" }, body_2: { mode: "__static__", staticValue: "com o número 34." } } };
    h.rpc.mockImplementation((name: string) => Promise.resolve(
      name === "campanha_tamanho_painel" ? { data: [c], error: null }
        : name === "campanha_tamanho_resumo" ? { data: { tamanhos: [{ tamanho: "34", clientes: 313, produtos: 61, pares: 109 }] }, error: null }
        : name === "campanha_tamanho_previa" ? { data: { tamanho: "34", slug: "ofertas-abc123", ao_aceitar: "fotos", fotos_qtd: 6, produtos_com_foto: 61,
            fotos: [{ product_id: "11111111-1111-1111-1111-111111111111", produto: "Sandália Lia", cor: "Preto", tamanho: "34", preco_cheio: 199.9, preco_oferta: 99.95, desconto_pct: 50, imagem: "https://x/y.jpg" }] }, error: null }
        : { data: {}, error: null }));
    render(<SizeCampaignPanel />);
    fireEvent.click(await screen.findByRole("button", { name: /Ver prévia/ }));
    expect(h.rpc).toHaveBeenCalledWith("campanha_tamanho_previa", { p_id: "c1", p_size: "34" });
    expect(await screen.findByText("Oii Maria seu cadastro foi confirmado com o número 34.")).toBeTruthy();
    expect(await screen.findByText("R$ 199,90")).toBeTruthy();
    expect(screen.getByText("R$ 99,95")).toBeTruthy();
    // legenda nova: sem link do par, com a chamada para responder na foto
    expect(document.body.textContent).toContain("Sandália Lia");
    expect(document.body.textContent).toMatch(/Gostou\? Responde \*?EU QUERO\*? nessa foto/);
    expect(document.body.textContent).not.toContain("&p=11111111");
    expect(screen.getByText(/Ver todos: https:\/\/checkout\.bananacalcados\.com\.br\/pedido\/ofertas-abc123\/vitrine\?n=34/)).toBeTruthy();
    for (const name of ["campanha_tamanho_salvar", "campanha_tamanho_ligar", "campanha_tamanho_teste"]) expect(h.rpc).not.toHaveBeenCalledWith(name, expect.anything());
  });
});
