import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FileText, Inbox } from "lucide-react";
import { NfeImporter } from "./NfeImporter";
import { SefazNotesPanel, SEFAZ_NOTES_KEY } from "./SefazNotesPanel";

/** Nota fiscal de entrada: o importador de sempre + as notas que a SEFAZ já tem contra os CNPJs do grupo. */
export function NfeEntryTabs() {
  const [params, setParams] = useSearchParams();
  const queryClient = useQueryClient();
  const tab = params.get("nfe") === "sefaz" ? "sefaz" : "importar";
  const [externalXml, setExternalXml] = useState<{ xml: string; nonce: number } | null>(null);

  const setTab = (next: string) => {
    setParams((prev) => {
      const p = new URLSearchParams(prev);
      if (next === "sefaz") p.set("nfe", "sefaz"); else p.delete("nfe");
      return p;
    }, { replace: true });
    // Uma importação feita na outra aba muda a situação das notas: relê só ao voltar para cá.
    if (next === "sefaz") queryClient.invalidateQueries({ queryKey: [SEFAZ_NOTES_KEY] });
  };

  return (
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList>
        <TabsTrigger value="importar" className="gap-1"><FileText className="h-3 w-3" /> Importar XML</TabsTrigger>
        <TabsTrigger value="sefaz" className="gap-1"><Inbox className="h-3 w-3" /> Notas da SEFAZ</TabsTrigger>
      </TabsList>
      <TabsContent value="importar" className="mt-4">
        <NfeImporter externalXml={externalXml} onExternalHandled={() => setExternalXml(null)} />
      </TabsContent>
      <TabsContent value="sefaz" className="mt-4">
        <SefazNotesPanel onLaunch={(xml) => { setExternalXml({ xml, nonce: Date.now() }); setTab("importar"); }} />
      </TabsContent>
    </Tabs>
  );
}
