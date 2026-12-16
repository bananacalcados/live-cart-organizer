export const CAMPAIGN_MESSAGE_PAGE_SIZE = 1000;

type PagedQuery<T> = {
  range: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>;
};

/** Busca todas as linhas em blocos, sem o corte padrão de 1.000 linhas. */
export async function fetchAllCampaignMessageRows<T>(
  buildQuery: () => PagedQuery<T>,
): Promise<{ data: T[] | null; error: unknown }> {
  const rows: T[] = [];

  for (let from = 0; ; from += CAMPAIGN_MESSAGE_PAGE_SIZE) {
    const { data, error } = await buildQuery().range(from, from + CAMPAIGN_MESSAGE_PAGE_SIZE - 1);
    if (error) return { data: null, error };

    rows.push(...(data || []));
    if (!data || data.length < CAMPAIGN_MESSAGE_PAGE_SIZE) {
      return { data: rows, error: null };
    }
  }
}
