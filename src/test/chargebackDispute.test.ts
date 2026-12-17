import { describe, expect, it } from "vitest";
import { disputeRoom, planUpload, CB_LETTER_RESERVE } from "@/lib/chargebackDispute";

const limits = { max_files: 10, max_bytes: 10 * 1024 * 1024 };
describe("Contestação: limites do Mercado Pago na tela", () => {
  it("a carta ocupa uma das 10 vagas e parte dos 10 MB", () => {
    expect(disputeRoom([], limits)).toEqual({ files: 9, bytes: limits.max_bytes - CB_LETTER_RESERVE });
    expect(disputeRoom(Array(9).fill({ size: 1000 }), limits).files).toBe(0);
    expect(disputeRoom([{ size: 4 * 1024 * 1024 }], limits).bytes).toBe(limits.max_bytes - CB_LETTER_RESERVE - 4 * 1024 * 1024);
  });
  it("aceita JPG/PNG/PDF, converte outras imagens, oferece reduzir imagem grande e recusa o resto", () => {
    const room = disputeRoom([], limits);
    expect(planUpload({ name: "nota.pdf", type: "application/pdf", size: 1000 }, room).kind).toBe("ok");
    expect(planUpload({ name: "print.png", type: "image/png", size: 1000 }, room).kind).toBe("ok");
    expect(planUpload({ name: "print.webp", type: "image/webp", size: 1000 }, room).kind).toBe("convert");
    expect(planUpload({ name: "foto.jpg", type: "image/jpeg", size: 11 * 1024 * 1024 }, room).kind).toBe("compress");
    expect(planUpload({ name: "grande.pdf", type: "application/pdf", size: 11 * 1024 * 1024 }, room).kind).toBe("reject");
    expect(planUpload({ name: "conversa.docx", type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", size: 10 }, room).kind).toBe("reject");
    expect(planUpload({ name: "a.pdf", type: "application/pdf", size: 10 }, { files: 0, bytes: 1e6 }).kind).toBe("reject");
  });
});
