import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ExpGeneralPickingScan } from '@/components/pos/expedition/ExpGeneralPickingScan';
const { rpc } = vi.hoisted(()=>({rpc:vi.fn()}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{rpc}}));
vi.mock('sonner',()=>({toast:{error:vi.fn(),success:vi.fn()}}));
const orders=[{id:'sale-1',created_at:'2026-12-23',items:[],payment_details:{},customer_name:'Cliente'}] as any;
const result=(remaining:number,moved=1)=>({data:{status:'ok',remaining,moved,product_name:'New Balance 37'},error:null});
const scan=()=>{fireEvent.change(screen.getByLabelText('Bipagem geral da Separação'),{target:{value:'789'}});fireEvent.keyDown(screen.getByLabelText('Bipagem geral da Separação'),{key:'Enter'});};
describe('Barra geral de Separação',()=>{
 beforeEach(()=>rpc.mockReset());
 it('não consulta ao abrir; um bipe abre a janela de dois pares faltantes',async()=>{
  rpc.mockResolvedValue(result(2)); render(<ExpGeneralPickingScan orders={orders} onRefresh={vi.fn()}/>);
  expect(rpc).not.toHaveBeenCalled();scan();
  expect(await screen.findByRole('heading',{name:'Faltam 2 pares'})).toBeVisible();
  expect(rpc).toHaveBeenCalledTimes(1);
 });
 it('só tenho os bipados confirma a falta, sem mais um bipe, e atualiza a lista',async()=>{
  const refresh=vi.fn();rpc.mockResolvedValueOnce(result(2)).mockResolvedValueOnce(result(0,2));
  render(<ExpGeneralPickingScan orders={orders} onRefresh={refresh}/>);scan();
  await screen.findByRole('heading',{name:'Faltam 2 pares'});
  fireEvent.click(screen.getByRole('button',{name:'Só tenho os pares bipados'}));
  await waitFor(()=>expect(refresh).toHaveBeenCalledTimes(1));
  expect(rpc.mock.calls[1][1].p_action).toBe('missing');
 });
 it('erro não avança e tentar de novo conserva a chave de tentativa',async()=>{
  const refresh=vi.fn();rpc.mockResolvedValueOnce({data:null,error:{message:'falha simulada'}}).mockResolvedValueOnce(result(0));
  render(<ExpGeneralPickingScan orders={orders} onRefresh={refresh}/>);scan();
  await screen.findByRole('button',{name:'Tentar de novo o mesmo bipe'});
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Tentar de novo o mesmo bipe'}));
  await waitFor(()=>expect(refresh).toHaveBeenCalledTimes(1));
  expect(rpc.mock.calls[0][1].p_request_id).toBe(rpc.mock.calls[1][1].p_request_id);
 });
 it('dois Enter rápidos são duas chamadas sequenciais com chaves diferentes',async()=>{
  let release:(v:any)=>void;rpc.mockImplementationOnce(()=>new Promise(r=>release=r)).mockResolvedValueOnce(result(1));
  render(<ExpGeneralPickingScan orders={orders} onRefresh={vi.fn()}/>);scan();scan();
  expect(rpc).toHaveBeenCalledTimes(1);release!(result(2));
  expect(await screen.findByRole('heading',{name:'Falta 1 par'})).toBeVisible();
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(rpc.mock.calls[0][1].p_request_id).not.toBe(rpc.mock.calls[1][1].p_request_id);
 });
 it('a bipagem segue pedidos, trocas recebidas e trocas aguardando',async()=>{
  rpc.mockResolvedValue(result(0));
  const list=[
   {id:'troca-aguardando',created_at:'2026-12-20',items:[],payment_details:{},customer_name:'Troca'},
   {id:'troca-chegou',created_at:'2026-12-21',items:[],payment_details:{},customer_name:'Chegou'},
   {id:'pedido',created_at:'2026-12-22',items:[],payment_details:{},customer_name:'Pedido'},
  ] as any;
  render(<ExpGeneralPickingScan orders={list} exchangeLocks={{
   'troca-aguardando':{arrived:false},
   'troca-chegou':{arrived:true},
  } as any} onRefresh={vi.fn()}/>);
  scan();
  await waitFor(()=>expect(rpc).toHaveBeenCalledTimes(1));
  expect(rpc.mock.calls[0][1].p_sale_ids).toEqual(['pedido','troca-chegou','troca-aguardando']);
 });
});
