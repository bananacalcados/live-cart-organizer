import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import SelfServiceOrderPage from '@/pages/SelfServiceOrderPage';
import { supabase } from '@/integrations/supabase/client';
import { openWhatsAppDeepLink } from '@/lib/waDeepLink';

vi.mock('@/integrations/supabase/client', () => ({ supabase: { functions: { invoke: vi.fn() }, rpc: vi.fn(() => Promise.resolve({ data: null, error: null })), from: vi.fn(() => ({ select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) })) } }));
vi.mock('@/lib/waDeepLink', () => ({ openWhatsAppDeepLink: vi.fn() }));
vi.mock('@/lib/selfServiceAdvertising', () => ({ advertisingSignals: vi.fn(() => ({})), ensureAdvertisingRegion: vi.fn(() => Promise.resolve()), trackSelfservice: vi.fn() }));
vi.mock('@/components/live/SelfServicePrivacy', () => ({ SelfServicePrivacy: () => null }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }) }));

const event = { id: 'event-1', name: 'Live teste', prize_name: null, prize_image_url: null, product_notice: 'Confira o endereço antes de pagar.', registration_minutes: 5, official_phone: '5533999991111', official_last4: '1111', installment_max: 10, installment_min_value: 299.98, pix_discount_percent: 5 };
const identify = { ok: true, event, access_id: 'access-1', known: true, details: null, lifetime_registration: true, first_name: 'Maria', delivery_address: 'Rua das Flores, nº ***, Centro, Governador Valadares/MG', auto_send_at: '2026-12-06T12:01:00Z', auto_seconds: 60, instagram_hint: 'maria', selected_order_id: 'order-1', orders: [{ id: 'order-1', products: [{ title: 'Sandália teste', quantity: 1, price: 100, image: null }], total: 100, pix_total: 95, created_at: '2026-12-06T12:00:00Z', payment_window_expires_at: null, registered_at: null, registration_confirmed: false, shipping_cost: 0, free_shipping: false }] };
const invoke = vi.mocked(supabase.functions.invoke);

function renderPage() {
  return render(<MemoryRouter initialEntries={['/pedido/teste']}><Routes><Route path="/pedido/:eventSlug" element={<SelfServiceOrderPage />} /></Routes></MemoryRouter>);
}

describe('página do cadastro vitalício', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invoke.mockImplementation(async (_name: string, options?: any) => {
      const input = options?.body || {};
      if (input.action === 'event') return { data: { ok: true, event }, error: null };
      if (input.action === 'identify') return { data: identify, error: null };
      if (input.action === 'viewed') return { data: { ok: true }, error: null };
      if (input.action === 'lifetime_cancel') return { data: { ok: true }, error: null };
      if (input.action === 'lifetime_confirm') return { data: { ok: true, wa_url: 'https://wa.me/5533999991111?text=%23ABC123' }, error: null };
      throw new Error(`Ação inesperada: ${input.action}`);
    });
  });

  async function openLifetimeCard() {
    renderPage();
    expect(await screen.findByPlaceholderText('(33) 9.9999-9999')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('(33) 9.9999-9999'), { target: { value: '33999998155' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continuar para preencher meus dados' }));
    expect(await screen.findByText('Você já tem cadastro ✅')).toBeInTheDocument();
  }

  it('mostra só o resumo e confirma pelo fluxo atual', async () => {
    await openLifetimeCard();
    expect(screen.getByText(/Rua das Flores, nº \*\*\*/)).toBeInTheDocument();
    expect(document.getElementById('registration-cpf')).not.toBeInTheDocument();
    expect(document.getElementById('registration-email')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRMAR PEDIDO NO WHATSAPP' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('live-selfservice', { body: expect.objectContaining({ action: 'lifetime_confirm', access_id: 'access-1', alt_address: null }) }));
    expect(openWhatsAppDeepLink).toHaveBeenCalledWith('https://wa.me/5533999991111?text=%23ABC123');
  });

  it('outro endereço pausa o automático e abre somente os campos de entrega', async () => {
    await openLifetimeCard();
    fireEvent.click(screen.getByRole('button', { name: 'Enviar para outro endereço' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('live-selfservice', { body: expect.objectContaining({ action: 'lifetime_cancel' }) }));
    await waitFor(() => expect(document.getElementById('registration-alt_cep')).toHaveValue(''));
    expect(document.getElementById('registration-cpf')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'CONFIRMAR PEDIDO NO WHATSAPP' })).toBeInTheDocument();
  });

  it('dados mudaram abre formulário vazio e mantém confirmação explícita', async () => {
    await openLifetimeCard();
    fireEvent.click(screen.getByRole('button', { name: 'Meus dados mudaram' }));
    await waitFor(() => expect(document.getElementById('registration-full_name')).toHaveValue(''));
    expect(document.getElementById('registration-cpf')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'CONFIRMAR CADASTRO NO WHATSAPP' })).toBeInTheDocument();
    expect(invoke).not.toHaveBeenCalledWith('live-selfservice', { body: expect.objectContaining({ action: 'register' }) });
  });
});
