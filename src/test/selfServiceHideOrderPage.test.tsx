import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import SelfServiceOrderPage from '@/pages/SelfServiceOrderPage';
import { supabase } from '@/integrations/supabase/client';

vi.mock('@/integrations/supabase/client', () => ({ supabase: { functions: { invoke: vi.fn() }, rpc: vi.fn(() => Promise.resolve({ data: null, error: null })), from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) })) } }));
vi.mock('@/lib/waDeepLink', () => ({ openWhatsAppDeepLink: vi.fn() }));
vi.mock('@/lib/selfServiceAdvertising', () => ({ advertisingSignals: vi.fn(() => ({})), ensureAdvertisingRegion: vi.fn(() => Promise.resolve()), trackSelfservice: vi.fn() }));
vi.mock('@/components/live/SelfServicePrivacy', () => ({ SelfServicePrivacy: () => null }));
vi.mock('@/components/live/OfficialWhatsAppBanner', () => ({ OfficialWhatsAppBanner: () => null, ConfirmStepsCard: () => null }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

const NOTICE = 'Cadastrar não gera cobrança. Seu pedido você confere e paga depois, pelo link que enviamos no WhatsApp.';
const baseEvent = { id: 'event-1', name: 'Live teste', prize_name: null, prize_image_url: null, product_notice: 'Linha Luxo importada', registration_minutes: 5, official_phone: '5533999991111', official_last4: '1111', installment_max: 10, installment_min_value: 299.98, pix_discount_percent: 5 };
const fullOrder = { id: 'order-1', products: [{ title: 'Sandália teste', variant: '37', quantity: 1, price: 100, image: null }], total: 100, pix_total: 95, created_at: '2026-12-06T12:00:00Z', payment_window_expires_at: null, registered_at: null, registration_confirmed: false, shipping_cost: 0, free_shipping: false };
const hiddenOrder = { id: null, created_at: '2026-12-06T12:00:00Z', registered_at: null, registration_confirmed: false };
const form = { full_name: 'Maria Teste', cep: '35000-000', address: 'Rua Teste', address_number: '10', neighborhood: 'Centro', city: 'Governador Valadares', state: 'MG', cpf: '529.982.247-25', email: 'maria@exemplo.com.br' };
const invoke = vi.mocked(supabase.functions.invoke);
let event: Record<string, unknown>; let identify: Record<string, unknown>; let calls: any[];

function setup(hide: boolean, extra: Record<string, unknown> = {}) {
  event = hide ? { ...baseEvent, hide_order_on_registration: true } : baseEvent;
  identify = { ok: true, event, access_id: 'access-1', known: false, details: form, instagram_hint: 'maria', selected_order_id: hide ? null : 'order-1', draft: null, orders: [hide ? hiddenOrder : fullOrder], ...extra };
}
async function open() {
  render(<MemoryRouter initialEntries={['/pedido/teste']}><Routes><Route path="/pedido/:eventSlug" element={<SelfServiceOrderPage />} /></Routes></MemoryRouter>);
  fireEvent.change(await screen.findByPlaceholderText('(33) 9.9999-9999'), { target: { value: '33999998155' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continuar para preencher meus dados' }));
}

describe('tela de cadastro sem produtos', () => {
  beforeEach(() => {
    vi.clearAllMocks(); calls = [];
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ json: () => Promise.resolve({}) })));
    invoke.mockImplementation(async (_name: string, options?: any) => {
      const input = options?.body || {}; calls.push(input);
      if (input.action === 'event') return { data: { ok: true, event }, error: null };
      if (input.action === 'identify') return { data: input.selected_instagram ? { ...identify, needs_order_choice: undefined, candidates: undefined } : identify, error: null };
      if (input.action === 'register') return { data: { ok: true, wa_url: 'https://wa.me/5533999991111?text=%23ABCDE' }, error: null };
      return { data: { ok: true }, error: null };
    });
  });

  it('chave desligada: continua mostrando produto, valores e os textos de hoje', async () => {
    setup(false); await open();
    expect(await screen.findByText('Sandália teste')).toBeInTheDocument();
    expect(screen.getByText(/no Pix/)).toBeInTheDocument();
    expect(screen.getByText(/no cartão/)).toBeInTheDocument();
    expect(screen.getByText('Banana Calçados · pedido da live')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'CONFIRMAR CADASTRO NO WHATSAPP' })).toBeInTheDocument();
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRMAR CADASTRO NO WHATSAPP' }));
    await waitFor(() => expect(calls.find((c) => c.action === 'register')).toMatchObject({ order_ids: ['order-1'], selected_order_id: 'order-1' }));
    expect(await screen.findByText('Assim que ela chegar, a gente te responde com o link do seu carrinho.')).toBeInTheDocument();
  });

  it('chave ligada: só cadastro, sem produto, valor, frete, parcelas ou reserva', async () => {
    setup(true); await open();
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
    expect(screen.getByText('Banana Calçados · cadastro da live')).toBeInTheDocument();
    for (const hidden of [/Sandália/, /R\$/, /no Pix/, /no cartão/, /Frete/, /sem juros/, /Reservado/, /carrinho/i, /Linha Luxo/]) expect(screen.queryByText(hidden)).not.toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
    expect(screen.queryByText(/Pagar meu pedido/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRMAR MEU CADASTRO NO WHATSAPP' }));
    await waitFor(() => expect(calls.find((c) => c.action === 'register')).toMatchObject({ order_ids: [], selected_order_id: null }));
    expect(await screen.findByText('Assim que ela chegar, seu cadastro fica confirmado e a gente te responde por lá.')).toBeInTheDocument();
    expect(screen.queryByText(/carrinho/i)).not.toBeInTheDocument();
  });

  it('chave ligada: cliente conhecida confirma cadastro, não pedido', async () => {
    setup(true, { known: true }); await open();
    expect(await screen.findByText('Só confira se seus dados estão corretos e confirme seu cadastro.')).toBeInTheDocument();
    expect(screen.getByText('Ao confirmar, o WhatsApp abre com a mensagem pronta. Envie para concluir seu cadastro.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'CONFIRMAR MEU CADASTRO NO WHATSAPP' })).toBeInTheDocument();
  });

  it('chave ligada: mesmo final escolhe pelo @, sem produto nem valor', async () => {
    setup(true, { needs_order_choice: true, orders: [], candidates: [{ instagram: 'ana' }, { instagram: 'bia' }] }); await open();
    expect(await screen.findByText('Qual destes é o seu Instagram?')).toBeInTheDocument();
    expect(screen.queryByText(/Total/)).not.toBeInTheDocument();
    expect(screen.queryByText(/pedido é o seu/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '@bia' }));
    await waitFor(() => expect(calls.filter((c) => c.action === 'identify').at(-1)).toMatchObject({ selected_instagram: 'bia', selected_order_id: null }));
  });

  it('chave ligada: botão de pagar continua só depois do cadastro confirmado', async () => {
    setup(true, { orders: [{ ...hiddenOrder, id: 'order-1', registered_at: '2026-12-06T12:03:00Z', registration_confirmed: true }] }); await open();
    expect(await screen.findByText('Cadastro confirmado ✅')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Pagar meu pedido' })).toHaveAttribute('href', '/pedido/teste/carrinho/order-1');
    expect(screen.queryByText(/R\$/)).not.toBeInTheDocument();
  });
});

describe('pergunta opcional do número que calça', () => {
  beforeEach(() => {
    vi.clearAllMocks(); calls = [];
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ json: () => Promise.resolve({}) })));
    invoke.mockImplementation(async (_name: string, options?: any) => {
      const input = options?.body || {}; calls.push(input);
      if (input.action === 'event') return { data: { ok: true, event }, error: null };
      if (input.action === 'identify') return { data: identify, error: null };
      if (input.action === 'register') return { data: { ok: true, wa_url: 'https://wa.me/5533999991111?text=%23ABCDE' }, error: null };
      return { data: { ok: true }, error: null };
    });
  });
  const register = () => calls.find((c) => c.action === 'register');

  it('chave desligada: a pergunta não aparece e o envio é o de hoje', async () => {
    setup(false); await open();
    expect(await screen.findByText('Sandália teste')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Qual número você calça/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRMAR CADASTRO NO WHATSAPP' }));
    await waitFor(() => expect(register()).toBeTruthy());
    expect(register()).not.toHaveProperty('shoe_size');
  });

  it('chave ligada: em branco não impede o cadastro', async () => {
    setup(false); event = { ...baseEvent, ask_shoe_size: true }; identify = { ...identify, event }; await open();
    expect(await screen.findByLabelText(/Qual número você calça/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRMAR CADASTRO NO WHATSAPP' }));
    await waitFor(() => expect(register()).toMatchObject({ order_ids: ['order-1'] }));
    expect(register()).not.toHaveProperty('shoe_size');
  });

  it('chave ligada: número válido segue junto; fora da faixa é ignorado sem travar', async () => {
    setup(false); event = { ...baseEvent, ask_shoe_size: true }; identify = { ...identify, event }; await open();
    const field = await screen.findByLabelText(/Qual número você calça/);
    fireEvent.change(field, { target: { value: '99' } });
    fireEvent.change(field, { target: { value: '3a7' } });
    expect(field).toHaveValue('37');
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRMAR CADASTRO NO WHATSAPP' }));
    await waitFor(() => expect(register()).toMatchObject({ shoe_size: 37, order_ids: ['order-1'] }));
  });

  it('funciona junto com a tela de cadastro sem produtos', async () => {
    setup(true); event = { ...event, ask_shoe_size: true }; identify = { ...identify, event }; await open();
    fireEvent.change(await screen.findByLabelText(/Qual número você calça/), { target: { value: '36' } });
    expect(screen.queryByText(/Sandália/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRMAR MEU CADASTRO NO WHATSAPP' }));
    await waitFor(() => expect(register()).toMatchObject({ shoe_size: 36, order_ids: [] }));
  });
});
