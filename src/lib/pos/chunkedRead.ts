/**
 * Leitura por lista de ids em blocos, um de cada vez (sem rajada).
 * Uma lista longa de ids não cabe no endereço da consulta: o servidor recusa a consulta inteira ("Bad Request")
 * e a tela mostraria zero. Aqui cada bloco vai separado e os ids do bloco que falhou voltam em `failedIds`,
 * para a tela dizer "não carregado" em vez de mostrar zero.
 */
export const ITEM_CHUNK = 100;
export const RPC_CHUNK = 200;

export interface ChunkResult<T> { rows: T[]; failedIds: string[] }

export async function readInChunks<T>(
  ids: string[],
  size: number,
  read: (chunk: string[]) => PromiseLike<{ data: unknown; error: unknown }>,
): Promise<ChunkResult<T>> {
  const unique = [...new Set(ids.filter(Boolean))];
  const rows: T[] = [];
  const failedIds: string[] = [];
  for (let i = 0; i < unique.length; i += size) {
    const chunk = unique.slice(i, i + size);
    try {
      const { data, error } = await read(chunk);
      if (error) failedIds.push(...chunk);
      else rows.push(...(((data as T[] | null) || [])));
    } catch {
      failedIds.push(...chunk);
    }
  }
  return { rows, failedIds };
}
