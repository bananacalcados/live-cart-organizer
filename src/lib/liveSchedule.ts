export interface LiveScheduleEvent {
  id: string;
  name: string;
  created_at: string;
  start_date?: string | null;
  end_date?: string | null;
  is_active?: boolean;
  is_live_broadcasting?: boolean | null;
}

export interface LiveScheduleGroups<T extends LiveScheduleEvent> {
  today: T[];
  upcoming: T[];
  unscheduled: T[];
  past: T[];
}

export interface LiveDateParts {
  day: string;
  month: string;
  weekday: string;
}

const DATE_TEXT = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

function isDateText(value: string | null | undefined): value is string {
  if (!value || !DATE_TEXT.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function dayNumber(value: string): number {
  const [year, month, day] = value.split("-").map(Number);
  return Date.UTC(year, month - 1, day) / DAY_MS;
}

function createdTime(event: LiveScheduleEvent): number {
  const value = Date.parse(event.created_at);
  return Number.isFinite(value) ? value : 0;
}

function newestCreatedFirst<T extends LiveScheduleEvent>(a: T, b: T): number {
  return createdTime(b) - createdTime(a) || a.id.localeCompare(b.id);
}

function dateFromTimestampInSaoPaulo(value: string): string | null {
  const timestamp = new Date(value);
  if (Number.isNaN(timestamp.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(timestamp);
  const get = (type: string) => parts.find((part) => part.type === type)?.value || "";
  const result = `${get("year")}-${get("month")}-${get("day")}`;
  return isDateText(result) ? result : null;
}

export function getSaoPauloToday(now = new Date()): string {
  return dateFromTimestampInSaoPaulo(now.toISOString()) || "";
}

function isHappeningToday(event: LiveScheduleEvent, today: string): boolean {
  const start = isDateText(event.start_date) ? event.start_date : null;
  if (!start) return false;
  if (start === today) return true;
  const end = isDateText(event.end_date) ? event.end_date : null;
  return start < today && Boolean(end && today <= end);
}

function isRecentUnscheduled(event: LiveScheduleEvent, today: string): boolean {
  if (isDateText(event.start_date)) return false;
  const createdDate = dateFromTimestampInSaoPaulo(event.created_at);
  if (!createdDate || !isDateText(today)) return false;
  const age = dayNumber(today) - dayNumber(createdDate);
  return age >= 0 && age <= 7;
}

export function groupLiveEvents<T extends LiveScheduleEvent>(
  events: T[],
  today: string,
): LiveScheduleGroups<T> {
  const groups: LiveScheduleGroups<T> = { today: [], upcoming: [], unscheduled: [], past: [] };

  for (const event of events) {
    const start = isDateText(event.start_date) ? event.start_date : null;
    if (event.is_live_broadcasting === true || isHappeningToday(event, today)) {
      groups.today.push(event);
    } else if (start && start > today) {
      groups.upcoming.push(event);
    } else if (!start && isRecentUnscheduled(event, today)) {
      groups.unscheduled.push(event);
    } else {
      groups.past.push(event);
    }
  }

  groups.today.sort((a, b) =>
    Number(b.is_live_broadcasting === true) - Number(a.is_live_broadcasting === true) || newestCreatedFirst(a, b),
  );
  groups.upcoming.sort((a, b) =>
    (a.start_date || "").localeCompare(b.start_date || "") || newestCreatedFirst(a, b),
  );
  groups.unscheduled.sort(newestCreatedFirst);
  groups.past.sort((a, b) => {
    const aKey = a.start_date || a.created_at;
    const bKey = b.start_date || b.created_at;
    return bKey.localeCompare(aKey) || newestCreatedFirst(a, b);
  });

  return groups;
}

export function getLiveDateParts(startDate: string | null | undefined): LiveDateParts {
  if (!isDateText(startDate)) return { day: "—", month: "SEM", weekday: "DATA" };
  const date = new Date(`${startDate}T12:00:00Z`);
  const parts = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "UTC",
    day: "2-digit",
    month: "short",
    weekday: "short",
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value || "";
  const short = (value: string) => value.replace(/[.\s]/g, "").toUpperCase();
  return { day: get("day"), month: short(get("month")), weekday: short(get("weekday")) };
}

export function getLiveStatusLabel(event: LiveScheduleEvent, today: string): string | null {
  if (event.is_live_broadcasting === true) return "AO VIVO";
  const start = isDateText(event.start_date) ? event.start_date : null;
  if (!start) return "SEM DATA";
  if (isHappeningToday(event, today)) return "HOJE";
  const days = dayNumber(start) - dayNumber(today);
  if (days === 1) return "AMANHÃ";
  if (days > 1) return `FALTAM ${days} DIAS`;
  return null;
}

export function hasLiveDatePassed(event: LiveScheduleEvent, today: string): boolean {
  const end = isDateText(event.end_date) ? event.end_date : isDateText(event.start_date) ? event.start_date : null;
  return Boolean(end && end < today);
}

export function getLiveDayDuplicateCount<T extends LiveScheduleEvent>(
  events: T[],
  event: T,
  today: string,
): number {
  if (!isDateText(event.start_date) || event.start_date < today || event.is_active !== true) return 0;
  return events.filter((candidate) =>
    candidate.is_active === true && candidate.start_date === event.start_date,
  ).length;
}

export function findDuplicateLiveEvent<T extends LiveScheduleEvent>(
  events: T[],
  currentEventId: string,
  startDate: string | null | undefined,
): T | null {
  if (!isDateText(startDate)) return null;
  return events
    .filter((event) => event.id !== currentEventId && event.is_active === true && event.start_date === startDate)
    .sort(newestCreatedFirst)[0] || null;
}
