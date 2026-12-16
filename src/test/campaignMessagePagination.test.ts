import { describe, expect, it } from "vitest";
import { fetchAllCampaignMessageRows } from "@/lib/marketing/campaignMessagePagination";

type Row = { id: number };

function pagedQuery(pages: Row[][], ranges: number[][]) {
  return () => ({
    range: async (from: number, to: number) => {
      ranges.push([from, to]);
      return { data: pages[from / 1000] || [], error: null };
    },
  });
}

describe("paginação das mensagens da campanha", () => {
  it("junta os blocos de 1000 e mantém as 1070 mensagens na ordem recebida", async () => {
    const firstPage = Array.from({ length: 1000 }, (_, id) => ({ id }));
    const secondPage = Array.from({ length: 70 }, (_, id) => ({ id: id + 1000 }));
    const ranges: number[][] = [];

    const result = await fetchAllCampaignMessageRows(pagedQuery([firstPage, secondPage], ranges));

    expect(result.error).toBeNull();
    expect(result.data).toHaveLength(1070);
    expect(result.data?.[0].id).toBe(0);
    expect(result.data?.[1069].id).toBe(1069);
    expect(ranges).toEqual([[0, 999], [1000, 1999]]);
  });

  it("faz uma nova busca quando a página tem exatamente 1000 linhas", async () => {
    const ranges: number[][] = [];
    const result = await fetchAllCampaignMessageRows(
      pagedQuery([Array.from({ length: 1000 }, (_, id) => ({ id }))], ranges),
    );

    expect(result.data).toHaveLength(1000);
    expect(ranges).toEqual([[0, 999], [1000, 1999]]);
  });
});
