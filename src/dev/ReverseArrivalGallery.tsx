import { useSearchParams } from "react-router-dom";
import { ExchangeArrivedQueue } from "@/components/pos/ExchangeArrivedQueue";
import { FinalizeExchangePicker } from "@/components/pos/FinalizeExchangePicker";
import { MobileArrivedReverses } from "@/mobile/pdv/MobileArrivedReverses";

/**
 * Só existe no ambiente de desenvolvimento (a rota não entra na versão publicada): monta as telas reais da fila
 * "Chegaram e não foram finalizadas" e da lista de finalização para conferir o visual com dados de teste.
 * Os dados vêm das respostas simuladas pelo roteiro de capturas; nada é lido nem gravado no sistema de verdade.
 */
export default function ReverseArrivalGallery() {
  const [params] = useSearchParams();
  const tela = params.get("tela");
  if (tela === "celular") return <div className="min-h-screen bg-background"><main className="mx-auto w-full max-w-md space-y-4 p-4 pb-28"><MobileArrivedReverses /></main></div>;
  return (
    <div className="min-h-screen bg-pos-black p-4">
      {tela === "finalizar"
        ? <FinalizeExchangePicker open onCancel={() => {}} onDone={() => {}} />
        : <ExchangeArrivedQueue open onClose={() => {}} onFinalize={() => {}} />}
    </div>
  );
}
