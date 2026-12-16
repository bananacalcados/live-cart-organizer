import {render,screen,fireEvent,waitFor} from '@testing-library/react';
import {describe,it,expect,vi,beforeEach} from 'vitest';
import {SizeOfferPanel} from '@/components/events/SizeOfferPanel';
const h=vi.hoisted(()=>({enabled:false,update:vi.fn(),insert:vi.fn(),rpc:vi.fn()}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{from:(table:string)=>{
 const q:any={select:()=>q,eq:()=>q,maybeSingle:()=>Promise.resolve({data:table==='events'?{self_service_slug:'ofertas',size_offer_enabled:h.enabled,size_offer_price_mode:'acompanha_oferta',size_offer_buttons_enabled:false,size_offer_control_pct:0}:{event_id:'ev',product_id:'p'}}),update:(p:any)=>{h.update(p);return q},insert:(p:any)=>{h.insert(p);return Promise.resolve({error:null})},then:(f:any)=>Promise.resolve({error:null}).then(f)};
 return q;
},rpc:(...args:any[])=>h.rpc(...args)}}));
vi.mock('sonner',()=>({toast:{success:vi.fn(),error:vi.fn(),info:vi.fn()}}));
beforeEach(()=>{vi.clearAllMocks();h.enabled=false;h.rpc.mockResolvedValue({data:[{product_id:'p',produto:'Sandália',preco_cheio:100,preco_oferta:90,desconto_pct:10,pares_restantes:1,manual:true,hidden:false,posicao:3}]});});
describe('painel das ofertas',()=>{
 it('desligado não busca itens nem prepara teste',async()=>{
 render(<SizeOfferPanel eventId='ev'/>);
 await screen.findByText('Ofertas por tamanho: vitrine automática pelo número da cliente');
 expect(h.rpc).not.toHaveBeenCalled();
 expect(screen.queryByLabelText('Telefone do teste')).toBeNull();
 });
 it('esconder atualiza somente esse campo, preservando preço e item manual',async()=>{
 h.enabled=true;render(<SizeOfferPanel eventId='ev'/>);
 fireEvent.click(await screen.findByRole('button',{name:'Esconder'}));
 await waitFor(()=>expect(h.update).toHaveBeenCalledWith({hidden:true}));
 expect(h.insert).not.toHaveBeenCalled();
 });
 it('não oferece mais "fica o preço que ela viu" e as chaves de pagamento nascem desligadas',async()=>{
 h.enabled=true;render(<SizeOfferPanel eventId='ev'/>);
 await screen.findByText(/Sempre acompanha a oferta do dia/);
 expect(screen.queryByText('Fica o preço que ela viu')).toBeNull();
 for(const name of [/Pix por item/,/Conferir o lote na hora/,/cancelar o Pix pendente/]) expect(screen.getByRole('switch',{name}).getAttribute('aria-checked')).toBe('false');
 fireEvent.click(screen.getByRole('switch',{name:/Pix por item/}));
 await waitFor(()=>expect(h.update).toHaveBeenCalledWith({size_offer_pix_rule_enabled:true}));
 });
 it('aceita preço digitado com ponto sem multiplicar por cem',async()=>{
 h.enabled=true;render(<SizeOfferPanel eventId='ev'/>);
 const input=await screen.findByLabelText('Preço da oferta');
 fireEvent.change(input,{target:{value:'89.99'}});fireEvent.blur(input);
 await waitFor(()=>expect(h.update).toHaveBeenCalledWith({offer_price:89.99}));
 });
});
