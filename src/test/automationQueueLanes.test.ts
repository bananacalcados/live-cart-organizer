import { describe, it, expect } from "vitest";
import { isOfficialProvider, splitLanes, runPool } from "../../supabase/functions/_shared/automation-queue-lanes";

describe("Fila das automações: faixas de envio", () => {
  it("só a instância oficial anda em paralelo; não oficiais ficam na faixa sequencial", () => {
    expect(isOfficialProvider("meta")).toBe(true);
    expect(isOfficialProvider(null)).toBe(true);
    for (const p of ["uazapi", "wasender", "zapi", "UAZAPI"]) expect(isOfficialProvider(p)).toBe(false);
    const lanes = splitLanes([{ p: "meta" }, { p: "uazapi" }, { p: "meta" }], (j) => isOfficialProvider(j.p));
    expect(lanes.official).toHaveLength(2);
    expect(lanes.unofficial).toHaveLength(1);
  });
  it("processa todos, nunca mais que o limite ao mesmo tempo", async () => {
    let running = 0, peak = 0;
    const done: number[] = [];
    await runPool(Array.from({ length: 35 }, (_, i) => i), 10, async (i) => {
      running++; peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 2));
      running--; done.push(i);
    });
    expect(done.sort((a, b) => a - b)).toEqual(Array.from({ length: 35 }, (_, i) => i));
    expect(peak).toBe(10);
  });
  it("lista vazia não trava", async () => {
    await runPool([], 10, async () => { throw new Error("não deveria rodar"); });
  });
});

import { metaDirectKind, isTerminalSendError } from "../../supabase/functions/_shared/automation-send";

describe("Fila das automações: envio direto e erros", () => {
  it("texto e documento vão direto; imagem, vídeo, áudio e texto vazio seguem o caminho antigo", () => {
    expect(metaDirectKind({ message: "oi" })).toBe("text");
    expect(metaDirectKind({ message: "", mediaUrl: "https://x/a.pdf", mediaType: "document", type: "document" })).toBe("document");
    expect(metaDirectKind({ mediaUrl: "https://x/a.pdf" })).toBe("document");
    expect(metaDirectKind({ mediaUrl: "https://x/a.jpg", mediaType: "image" })).toBeNull();
    expect(metaDirectKind({ mediaUrl: "https://x/a.ogg", type: "audio" })).toBeNull();
    expect(metaDirectKind({ message: "  " })).toBeNull();
  });
  it("limite temporário não é erro definitivo, mesmo com '470' no meio do número", () => {
    expect(isTerminalSendError("RateLimitError: Rate limit exceeded. Retry after 47043ms.")).toBe(false);
    expect(isTerminalSendError("text send failed (546): WORKER_RESOURCE_LIMIT")).toBe(false);
    expect(isTerminalSendError("text send failed (400): {\"code\":131047}")).toBe(true);
    expect(isTerminalSendError("template send failed (404): x")).toBe(true);
    expect(isTerminalSendError("erro 470 janela")).toBe(true);
  });
});
