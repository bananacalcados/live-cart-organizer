import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RegistrationGateDialog } from '@/components/events/RegistrationGateDialog';
const {rpc}=vi.hoisted(()=>({rpc:vi.fn()}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{rpc}}));
vi.mock('sonner',()=>({toast:{error:vi.fn()}}));
const base={blocked:true,past_count:0,current_incomplete:true,pending_orders:[]};
describe('reaproveitamento pelo aviso da equipe',()=>{
 beforeEach(()=>rpc.mockReset());
 it('usa o pedido indicado pelo servidor e retoma sem exceção manual',async()=>{
  rpc.mockResolvedValue({data:{ok:true},error:null});const onReused=vi.fn(),onOverride=vi.fn();
  render(<RegistrationGateDialog gate={{...base,reusable_registration:{available:true,order_id:'order-a'}}} onOpenChange={()=>{}} onOverride={onOverride} onReused={onReused} onOpenPendingOrder={()=>{}}/>);
  fireEvent.click(screen.getByRole('button',{name:'Usar o cadastro que ela já fez'}));
  await waitFor(()=>expect(onReused).toHaveBeenCalledOnce());
  expect(rpc).toHaveBeenCalledWith('live_registration_reuse_for_order',{p_order_id:'order-a'});expect(onOverride).not.toHaveBeenCalled();
 });
 it('não retoma a ação quando o servidor recusa a identidade',async()=>{
  rpc.mockResolvedValue({data:null,error:new Error('confira com a cliente')});const onReused=vi.fn();
  render(<RegistrationGateDialog gate={{...base,reusable_registration:{available:true,order_id:'order-a'}}} onOpenChange={()=>{}} onOverride={async()=>{}} onReused={onReused} onOpenPendingOrder={()=>{}}/>);
  fireEvent.click(screen.getByRole('button',{name:'Usar o cadastro que ela já fez'}));await waitFor(()=>expect(rpc).toHaveBeenCalledOnce());
  expect(onReused).not.toHaveBeenCalled();
 });
});
