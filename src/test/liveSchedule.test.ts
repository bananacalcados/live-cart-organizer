import { describe, expect, it } from "vitest";
import {
  findDuplicateLiveEvent,
  getLiveDateParts,
  getLiveDayDuplicateCount,
  getLiveStatusLabel,
  getSaoPauloToday,
  groupLiveEvents,
  hasLiveDatePassed,
  type LiveScheduleEvent,
} from "@/lib/liveSchedule";

const TODAY = "2026-12-27";
const event = (id: string, overrides: Partial<LiveScheduleEvent> = {}): LiveScheduleEvent => ({
  id,
  name: `Live ${id}`,
  created_at: "2026-12-26T20:00:00.000Z",
  is_active: true,
  ...overrides,
});

describe("groupLiveEvents", () => {
  it("agrupa pela data da live no fuso, sem alterar a lista original", () => {
    const events = [
      event("past", { start_date: "2026-12-20" }),
      event("upcoming-far", { start_date: "2026-12-30" }),
      event("draft", { start_date: null, created_at: "2026-12-26T23:00:00.000Z" }),
      event("today", { start_date: TODAY }),
      event("broadcast-past", { start_date: "2026-12-19", is_live_broadcasting: true }),
      event("range", { start_date: "2026-12-26", end_date: "2026-12-28" }),
      event("upcoming-near", { start_date: "2026-12-28" }),
      event("old-draft", { start_date: null, created_at: "2026-12-19T12:00:00.000Z" }),
    ];
    const original = [...events];
    const groups = groupLiveEvents(events, TODAY);

    expect(groups.today.map((item) => item.id)).toEqual(["broadcast-past", "range", "today"]);
    expect(groups.upcoming.map((item) => item.id)).toEqual(["upcoming-near", "upcoming-far"]);
    expect(groups.unscheduled.map((item) => item.id)).toEqual(["draft"]);
    expect(groups.past.map((item) => item.id)).toEqual(["past", "old-draft"]);
    expect(events).toEqual(original);
  });

  it("usa o desempate de criação mais nova e o limite de sete dias dos rascunhos", () => {
    const groups = groupLiveEvents([
      event("older", { start_date: "2026-12-30", created_at: "2026-12-25T12:00:00.000Z" }),
      event("newer", { start_date: "2026-12-30", created_at: "2026-12-26T12:00:00.000Z" }),
      event("seven-days", { start_date: null, created_at: "2026-12-20T23:59:00.000Z" }),
      event("eight-days", { start_date: null, created_at: "2026-12-19T23:59:00.000Z" }),
    ], TODAY);
    expect(groups.upcoming.map((item) => item.id)).toEqual(["newer", "older"]);
    expect(groups.unscheduled.map((item) => item.id)).toEqual(["seven-days"]);
    expect(groups.past.map((item) => item.id)).toEqual(["eight-days"]);
  });

  it("ordena passados pela data da live e, sem data, pela criação", () => {
    const groups = groupLiveEvents([
      event("old", { start_date: "2026-12-10" }),
      event("recent", { start_date: "2026-12-25" }),
      event("no-date", { start_date: null, created_at: "2026-12-18T12:00:00.000Z" }),
    ], TODAY);
    expect(groups.past.map((item) => item.id)).toEqual(["recent", "no-date", "old"]);
  });
});

describe("resumo visual da data", () => {
  it("formata o calendário sem voltar um dia no Brasil", () => {
    expect(getLiveDateParts("2026-12-30")).toEqual({ day: "30", month: "DEZ", weekday: "QUA" });
    expect(getLiveDateParts(null)).toEqual({ day: "—", month: "SEM", weekday: "DATA" });
    expect(getSaoPauloToday(new Date("2026-12-28T02:30:00.000Z"))).toBe(TODAY);
  });

  it("informa ao vivo, hoje, amanhã, distância e ausência de data", () => {
    expect(getLiveStatusLabel(event("live", { is_live_broadcasting: true, start_date: "2026-12-20" }), TODAY)).toBe("AO VIVO");
    expect(getLiveStatusLabel(event("today", { start_date: TODAY }), TODAY)).toBe("HOJE");
    expect(getLiveStatusLabel(event("tomorrow", { start_date: "2026-12-28" }), TODAY)).toBe("AMANHÃ");
    expect(getLiveStatusLabel(event("later", { start_date: "2026-12-31" }), TODAY)).toBe("FALTAM 4 DIAS");
    expect(getLiveStatusLabel(event("none", { start_date: null }), TODAY)).toBe("SEM DATA");
    expect(getLiveStatusLabel(event("past", { start_date: "2026-12-20" }), TODAY)).toBeNull();
  });

  it("avisa transmissão aberta só quando a data já terminou", () => {
    expect(hasLiveDatePassed(event("past", { start_date: "2026-12-20" }), TODAY)).toBe(true);
    expect(hasLiveDatePassed(event("range", { start_date: "2026-12-20", end_date: TODAY }), TODAY)).toBe(false);
    expect(hasLiveDatePassed(event("none", { start_date: null }), TODAY)).toBe(false);
  });
});

describe("duplicidade por dia", () => {
  it("conta somente eventos ativos de hoje ou do futuro", () => {
    const current = event("current", { start_date: "2026-12-30" });
    const sameDay = event("same", { start_date: "2026-12-30" });
    const inactive = event("inactive", { start_date: "2026-12-30", is_active: false });
    const past = event("past", { start_date: "2026-12-20" });
    expect(getLiveDayDuplicateCount([current, sameDay, inactive], current, TODAY)).toBe(2);
    expect(getLiveDayDuplicateCount([past, event("other-past", { start_date: "2026-12-20" })], past, TODAY)).toBe(0);
  });

  it("encontra outra live ativa no dia, sem apagar ou bloquear a atual", () => {
    const current = event("current", { start_date: "2026-12-30" });
    const existing = event("existing", { start_date: "2026-12-30", name: "Live já criada" });
    expect(findDuplicateLiveEvent([current, existing], current.id, "2026-12-30")).toBe(existing);
    expect(findDuplicateLiveEvent([current, existing], current.id, "2026-12-31")).toBeNull();
    expect(findDuplicateLiveEvent([current, { ...existing, is_active: false }], current.id, "2026-12-30")).toBeNull();
  });
});
