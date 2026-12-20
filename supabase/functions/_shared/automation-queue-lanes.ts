// Faixas de envio da fila de automações (sem dependência de Deno; usado nos testes).
// Instância oficial (Meta Cloud API): várias conversas em paralelo, porque são
// respostas a quem acabou de clicar e a API oficial não tem risco de banimento.
// Instâncias não oficiais (uazapi/wasender/zapi): continuam uma a uma, com intervalo.

const UNOFFICIAL = ["uazapi", "wasender", "zapi"];

export function isOfficialProvider(provider: string | null | undefined): boolean {
  return !UNOFFICIAL.includes(String(provider || "meta").toLowerCase());
}

export function splitLanes<T>(jobs: T[], official: (job: T) => boolean): { official: T[]; unofficial: T[] } {
  const out = { official: [] as T[], unofficial: [] as T[] };
  for (const j of jobs) (official(j) ? out.official : out.unofficial).push(j);
  return out;
}

/** Processa em paralelo com no máximo `limit` ao mesmo tempo, na ordem recebida. */
export async function runPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  const queue = items.slice();
  const lanes = Array.from({ length: Math.max(1, Math.min(limit, queue.length)) }, async () => {
    while (queue.length) await fn(queue.shift() as T);
  });
  await Promise.all(lanes);
}
