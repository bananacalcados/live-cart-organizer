import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { POSExpedition } from "@/components/pos/expedition/POSExpedition";
import { MobileExpedition } from "@/mobile/pdv/MobileExpedition";
import { useConfirmDialog } from "@/hooks/useConfirmDialog";
import { PARTIAL_CONFIRM_MESSAGE } from "@/lib/pos/expeditionActions";

const STORE = "00000000-0000-4000-8000-0000000000b1";

/** Confirmação real de "Enviar parcial" (mesmo texto e mesmo diálogo da conferência), aberta por cima da tela em que o roteiro está. */
function PartialConfirm({ onDone }: { onDone: () => void }) {
  const { confirm, dialog } = useConfirmDialog();
  useEffect(() => { void confirm(PARTIAL_CONFIRM_MESSAGE(1), "Enviar parcial").then(onDone); }, [confirm, onDone]);
  return dialog;
}

/**
 * Só existe no ambiente de desenvolvimento (a rota não entra na versão publicada): monta as telas reais da
 * Expedição, do computador e do celular, para conferir o visual com dados de teste. Os dados vêm das respostas
 * simuladas pelo roteiro de capturas; nada é lido nem gravado no sistema de verdade.
 */
export default function ExpeditionPackagesGallery() {
  const [params] = useSearchParams();
  const mobile = params.get("tela") === "celular";
  const [confirming, setConfirming] = useState(false);
  const closeConfirm = useCallback(() => setConfirming(false), []);
  useEffect(() => {
    const open = () => setConfirming(true);
    window.addEventListener("galeria:enviar-parcial", open);
    return () => window.removeEventListener("galeria:enviar-parcial", open);
  }, []);
  return (
    <div className={mobile ? "min-h-screen bg-background p-3" : "min-h-screen bg-pos-black p-4"}>
      {mobile ? <MobileExpedition storeId={STORE} /> : <POSExpedition storeId={STORE} storeName="Loja Pérola" />}
      {confirming && <PartialConfirm onDone={closeConfirm} />}
    </div>
  );
}
