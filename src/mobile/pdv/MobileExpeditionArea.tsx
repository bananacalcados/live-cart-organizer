import { NavLink, Route, Routes } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useCanRefund } from "@/hooks/useCanRefund";
import { lazyNamed } from "@/lib/lazyTab";
import { MobileExpedition } from "./MobileExpedition";

const MobileRefunds = lazyNamed(() => import("./MobileRefunds"), "MobileRefunds");

export function MobileExpeditionArea({ storeId }: { storeId: string }) {
  const canRefund = useCanRefund();
  return <>
    {canRefund && <nav aria-label="Áreas da Expedição" className="flex gap-2">
      <Button asChild variant="outline" className="h-12 flex-1"><NavLink end to="/m/pdv/expedicao" className="[&.active]:border-primary [&.active]:text-primary">Pedidos</NavLink></Button>
      <Button asChild variant="outline" className="h-12 flex-1"><NavLink to="/m/pdv/expedicao/estornos" className="[&.active]:border-primary [&.active]:text-primary">Estornos</NavLink></Button>
    </nav>}
    <Routes>
      <Route index element={<MobileExpedition storeId={storeId} />} />
      <Route path="estornos" element={canRefund ? <MobileRefunds storeId={storeId} /> : <p role="status" className="text-sm text-muted-foreground">Acesso a estornos indisponível. É necessário ter a mesma permissão do PDV completo.</p>} />
    </Routes>
  </>;
}