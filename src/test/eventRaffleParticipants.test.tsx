import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EventRaffleParticipants } from "@/components/events/EventRaffleParticipants";
vi.mock("@/components/ui/select", () => ({
 Select: ({value,onValueChange,children,disabled}: any) => <select aria-label="Escolha do ganhador" value={value} disabled={disabled} onChange={e=>onValueChange(e.target.value)}>{children}</select>,
 SelectTrigger: () => null, SelectValue: () => null, SelectContent: ({children}:any) => <>{children}</>, SelectItem: ({value,children}:any) => <option value={value}>{children}</option>
}));
const participants=[{phone:"ig:ana",display_name:"@ana",eligible:true},{phone:"ig:bia",display_name:"@bia",eligible:false}];
describe("participantes do sorteio",()=>{
 it("normaliza @ e não duplica manual",async()=>{
  const save=vi.fn().mockResolvedValue(undefined);
  render(<EventRaffleParticipants handles={["ana"]} selected={null} participants={participants} onSave={save}/>);
  fireEvent.change(screen.getByLabelText("Instagram para adicionar"),{target:{value:"@ANA, @CARLA"}});
  fireEvent.click(screen.getByRole("button",{name:"Adicionar @"}));
  await waitFor(()=>expect(save).toHaveBeenCalledWith(["ana","carla"],null));
 });
 it("recusa entrada inválida sem salvar",()=>{
  const save=vi.fn();render(<EventRaffleParticipants handles={[]} selected={null} participants={[]} onSave={save}/>);
  fireEvent.change(screen.getByLabelText("Instagram para adicionar"),{target:{value:"@a/b"}});fireEvent.click(screen.getByRole("button",{name:"Adicionar @"}));expect(save).not.toHaveBeenCalled();
 });
 it("escolhe apenas elegíveis e permite voltar ao aleatório",async()=>{
  const save=vi.fn().mockResolvedValue(undefined);render(<EventRaffleParticipants handles={["ana"]} selected={null} participants={participants} onSave={save}/>);
  expect(screen.queryByRole("option",{name:"@bia"})).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Escolha do ganhador"),{target:{value:"ig:ana"}});await waitFor(()=>expect(save).toHaveBeenCalledWith(["ana"],"ig:ana"));
 });
 it("volta ao aleatório sem perder os participantes",async()=>{
  const save=vi.fn().mockResolvedValue(undefined);render(<EventRaffleParticipants handles={["ana"]} selected="ig:ana" participants={participants} onSave={save}/>);
  fireEvent.change(screen.getByLabelText("Escolha do ganhador"),{target:{value:"random"}});await waitFor(()=>expect(save).toHaveBeenCalledWith(["ana"],null));
 });
 it("remover @ limpa a escolha anterior",async()=>{
  const save=vi.fn().mockResolvedValue(undefined);render(<EventRaffleParticipants handles={["ana"]} selected="ig:ana" participants={participants} onSave={save}/>);
  expect(screen.getByText(/A escolha aparece identificada também no overlay/)).toBeVisible();
  fireEvent.click(screen.getByRole("button",{name:"Remover @ana"}));await waitFor(()=>expect(save).toHaveBeenCalledWith([],null));
 });
});
