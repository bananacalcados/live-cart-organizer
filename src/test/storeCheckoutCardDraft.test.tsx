import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CardPaymentForm, type CardPaymentDraft } from "@/pages/StoreCheckout";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { functions: { invoke: vi.fn() } },
}));
vi.mock("@/lib/mercadopago", () => ({ initMercadoPago: vi.fn(), tokenizeCardMP: vi.fn() }));
vi.mock("@/lib/checkoutPublic", () => ({
  cpGetSale: vi.fn(),
  cpGetSaleStatus: vi.fn(),
  cpUpdateSale: vi.fn(),
  cpLogAttempt: vi.fn(),
  cpGetAttemptStatus: vi.fn(),
  cpCompleteSale: vi.fn(),
}));
vi.mock("@/components/checkout/SplitPaymentPanel", () => ({ SplitPaymentPanel: () => null }));

const form = {
  fullName: "Cliente Teste",
  email: "cliente@example.com",
  cpf: "000.000.000-00",
  whatsapp: "(67) 99999-9999",
  cep: "79000-000",
  address: "Rua Teste",
  addressNumber: "100",
  complement: "",
  neighborhood: "Centro",
  city: "Campo Grande",
  state: "MS",
};

const installmentConfig = { max_installments: 12, interest_free_installments: 6, monthly_interest_rate: 2.49 };
const emptyDraft = (): CardPaymentDraft => ({ cardNumber: "", cardName: "", expiry: "", cvv: "", installments: "" });

function formProps(draft: CardPaymentDraft, onDraftChange: (patch: Partial<CardPaymentDraft>) => void) {
  return {
    saleId: "sale-test",
    storeId: "store-test",
    amount: 194.99,
    form,
    installmentConfig,
    onPaid: vi.fn(),
    draft,
    onDraftChange,
  };
}

function DraftHarness() {
  const [draft, setDraft] = useState<CardPaymentDraft>(emptyDraft);
  const [visible, setVisible] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setVisible(value => !value)}>Alternar etapa</button>
      {visible && <CardPaymentForm {...formProps(draft, patch => setDraft(current => ({ ...current, ...patch })))} />}
    </>
  );
}

describe("cartão no checkout da loja", () => {
  beforeEach(() => sessionStorage.clear());

  it("mantém os dados preenchidos ao sair e voltar para o pagamento", () => {
    render(<DraftHarness />);

    fireEvent.change(screen.getByPlaceholderText("0000 0000 0000 0000"), { target: { value: "4111111111111111" } });
    fireEvent.change(screen.getByPlaceholderText("NOME COMO NO CARTÃO"), { target: { value: "Cliente Teste" } });
    fireEvent.change(screen.getByPlaceholderText("MM/AA"), { target: { value: "1230" } });
    fireEvent.change(screen.getByPlaceholderText("123"), { target: { value: "123" } });

    fireEvent.click(screen.getByRole("button", { name: "Alternar etapa" }));
    expect(screen.queryByPlaceholderText("0000 0000 0000 0000")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Alternar etapa" }));

    expect(screen.getByPlaceholderText("0000 0000 0000 0000")).toHaveValue("4111 1111 1111 1111");
    expect(screen.getByPlaceholderText("NOME COMO NO CARTÃO")).toHaveValue("CLIENTE TESTE");
    expect(screen.getByPlaceholderText("MM/AA")).toHaveValue("12/30");
    expect(screen.getByPlaceholderText("123")).toHaveValue("123");
  });

  it("mostra o campo faltante junto do botão sem iniciar cobrança", () => {
    const draft = { ...emptyDraft(), installments: "1" };
    render(<CardPaymentForm {...formProps(draft, vi.fn())} />);

    fireEvent.click(screen.getByRole("button", { name: /Pagar à vista/ }));

    expect(screen.getByRole("alert")).toHaveTextContent("Preencha todos os dados do cartão");
    expect(screen.getByRole("button", { name: /Pagar à vista/ })).toHaveAttribute("aria-describedby", "card-payment-form-error");
  });
});
