import { describe, expect, it } from "vitest";
import { allocateQueue, planQueuePrint, queueFill } from "@/lib/labels/printQueue";

describe("fila de etiquetas", () => {
  it("23 na fila começando na posição 8 fecha 1 folha e a próxima começa na 1", () => {
    expect(queueFill(23, 8, 30)).toMatchObject({ fullSheets: 1, complete: true });
    expect(planQueuePrint(23, 8, 30, false)).toEqual({ count: 23, sheets: 1, nextPos: 1, remaining: 0 });
  });
  it("tudo com folha parcial guarda a próxima posição", () => {
    expect(planQueuePrint(11, 1, 30, false)).toEqual({ count: 11, sheets: 1, nextPos: 12, remaining: 0 });
    expect(planQueuePrint(40, 25, 30, false)).toEqual({ count: 40, sheets: 3, nextPos: 5, remaining: 0 });
  });
  it("só folhas completas deixa o resto na fila", () => {
    expect(planQueuePrint(40, 1, 30, true)).toEqual({ count: 30, sheets: 1, nextPos: 1, remaining: 10 });
    expect(planQueuePrint(40, 8, 30, true)).toEqual({ count: 23, sheets: 1, nextPos: 1, remaining: 17 });
    expect(planQueuePrint(10, 1, 30, true).count).toBe(0);
    expect(queueFill(10, 1, 30).complete).toBe(false);
  });
  it("marca impressos na ordem e divide o último item", () => {
    expect(allocateQueue([{ id: "a", qty: 20 }, { id: "b", qty: 15 }, { id: "c", qty: 5 }], 30))
      .toEqual([{ id: "a", qty: 20 }, { id: "b", qty: 10 }]);
  });
});
