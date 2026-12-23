import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
const mocks = vi.hoisted(() => ({ send: vi.fn(async () => 'message-id'), source: 'erp', search: vi.fn() }));
vi.mock('@/lib/pos/posWhatsappSend', () => ({ posSendMedia: mocks.send, posSendText: mocks.send }));
vi.mock('@/integrations/supabase/client', () => {
  const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: null }), insert: async () => ({ error: null }) };
  return { supabase: { from: () => q } };
});
vi.mock('@/lib/liveProductSource', () => ({ getProductSource: async () => mocks.source, searchErpCatalog: async (opts: any) => { mocks.search(opts); return ({ items: [{ master_id: 'p', name: 'Samba', sale_price: 100, variants: [
  { variant_id: '1', color: 'Preto', size: '36', price: 100, stock_perola: 1 },
  { variant_id: '2', color: 'Preto', size: '37', price: 100, stock_perola: 2 },
  { variant_id: '3', color: 'Branco', size: '35', price: 100, stock_perola: 3 },
  { variant_id: '4', color: 'Branco', size: '36', price: 100, stock_perola: 0 },
] }] }); } }));
vi.mock('@/lib/whatsapp/erpProductPhotos', async importOriginal => ({ ...(await importOriginal<any>()), erpStoreStock: async () => new Map(), resolveSendableImage: async () => null }));
vi.mock('@/lib/shopify', () => ({ fetchProducts: async () => [{ node: { id: 'p', title: 'Samba Shopify', images: { edges: [] }, variants: { edges: ['35','36'].map(size => ({ node: { id: size, price: { amount: '100' }, availableForSale: true, selectedOptions: [{ name: 'Tamanho', value: size }] } })) } } }] }));
vi.mock('@/components/chat/EmbeddedDialog', () => ({ EmbeddedDialog: ({ children }: any) => <div>{children}</div>, EmbeddedDialogContent: ({ children }: any) => <div>{children}</div> }));
vi.mock('@/components/ui/dialog', () => ({ DialogHeader: ({ children }: any) => <div>{children}</div>, DialogTitle: ({ children }: any) => <div>{children}</div> }));
vi.mock('@/components/ui/select', () => ({
  Select: ({ children, value, onValueChange }: any) => <select aria-label="Filtrar por tamanho" value={value} onChange={e => onValueChange(e.target.value)}>{children}</select>,
  SelectTrigger: () => null, SelectValue: () => null, SelectContent: ({ children }: any) => <>{children}</>, SelectItem: ({ children, value }: any) => <option value={value}>{children}</option>,
}));
import { POSProductCatalogSender } from '@/components/pos/POSProductCatalogSender';
const openCatalog = (storeId: string) => render(<POSProductCatalogSender embedded open storeId={storeId} phone="5533000000000" sendVia="uazapi" selectedNumberId="test" onOpenChange={() => {}} />);
beforeEach(() => { mocks.send.mockClear(); mocks.search.mockClear(); mocks.source = 'erp'; });
describe('tamanhos no catálogo compartilhado do PDV e eventos', () => {
  it.each(['loja', ''])('filtra a cor que contém o tamanho e não envia seleção oculta (loja=%s)', async store => {
    openCatalog(store);
    await waitFor(() => expect(screen.getAllByText('Samba')).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: 'Selecionar todos' }));
    fireEvent.change(screen.getByLabelText('Filtrar por tamanho'), { target: { value: '36' } });
    await waitFor(() => expect(screen.getAllByText('Samba')).toHaveLength(1));
    expect(screen.getByText('Preto')).toBeTruthy();
    expect(screen.queryByText('Branco')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Enviar (1)' }));
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('Cor: Preto') }));
  });
  it('mantém o filtro de variantes Shopify', async () => {
    mocks.source = 'shopify'; openCatalog('loja');
    await waitFor(() => expect(screen.getAllByText('Samba Shopify')).toHaveLength(2));
    fireEvent.change(screen.getByLabelText('Filtrar por tamanho'), { target: { value: '36' } });
    expect(screen.getAllByText('Samba Shopify')).toHaveLength(1);
    expect(screen.queryByText('35')).toBeNull();
    fireEvent.change(screen.getByLabelText('Filtrar por tamanho'), { target: { value: 'all' } });
    expect(screen.getAllByText('Samba Shopify')).toHaveLength(2);
  });
  it.each(['loja', ''])('mantém tamanho com estoque ao pesquisar e limpar o nome (loja=%s)', async store => {
    openCatalog(store);
    await waitFor(() => expect(screen.getAllByText('Samba')).toHaveLength(2));
    fireEvent.change(screen.getByLabelText('Filtrar por tamanho'), { target: { value: '36' } });
    fireEvent.change(screen.getByPlaceholderText('Buscar produto...'), { target: { value: 'samba' } });
    await waitFor(() => expect(mocks.search).toHaveBeenLastCalledWith(expect.objectContaining({ term: 'samba' })));
    await waitFor(() => expect(screen.getAllByText('Samba')).toHaveLength(1));
    expect(screen.getByLabelText('Filtrar por tamanho')).toHaveValue('36');
    expect(screen.queryByText('Branco')).toBeNull();
    expect(screen.getByText('Tam.: 36')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Selecionar todos' }));
    fireEvent.click(screen.getByRole('button', { name: 'Enviar (1)' }));
    await waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('Tamanhos: 36\n') }));
    fireEvent.change(screen.getByPlaceholderText('Buscar produto...'), { target: { value: '' } });
    await waitFor(() => expect(mocks.search).toHaveBeenLastCalledWith(expect.objectContaining({ term: null })));
    expect(screen.getAllByText('Samba')).toHaveLength(1);
  });
});
