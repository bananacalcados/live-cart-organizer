export const SAO_PAULO_TIME_ZONE = 'America/Sao_Paulo';

export interface ScheduleFields {
  date: string;
  time: string;
}

export interface ScheduleShortcut {
  id: string;
  label: string;
  scheduledAt: string;
}

const formatter = new Intl.DateTimeFormat('en-US', {
  timeZone: SAO_PAULO_TIME_ZONE,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function partsInSaoPaulo(date: Date) {
  const parts = Object.fromEntries(
    formatter.formatToParts(date).filter(part => part.type !== 'literal').map(part => [part.type, part.value]),
  );
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour: Number(parts.hour), minute: Number(parts.minute),
  };
}

export function saoPauloFields(date: Date): ScheduleFields {
  const part = partsInSaoPaulo(date);
  return {
    date: `${String(part.year).padStart(4, '0')}-${String(part.month).padStart(2, '0')}-${String(part.day).padStart(2, '0')}`,
    time: `${String(part.hour).padStart(2, '0')}:${String(part.minute).padStart(2, '0')}`,
  };
}

function addDays(dateKey: string, days: number) {
  const [year, month, day] = dateKey.split('-').map(Number);
  const value = new Date(Date.UTC(year, month - 1, day + days, 12));
  return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, '0')}-${String(value.getUTCDate()).padStart(2, '0')}`;
}

function validFields(fields: ScheduleFields) {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fields.date);
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(fields.time);
  if (!dateMatch || !timeMatch) return null;
  const [, yearText, monthText, dayText] = dateMatch;
  const [, hourText, minuteText] = timeMatch;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const hour = Number(hourText), minute = Number(minuteText);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  if (hour > 23 || minute > 59) return null;
  return { year, month, day, hour, minute };
}

/** Converts a wall-clock time in São Paulo to UTC without depending on the device time zone. */
export function scheduledAtFromSaoPaulo(fields: ScheduleFields, now = new Date()) {
  const value = validFields(fields);
  if (!value) throw new Error('Escolha uma data e um horário válidos.');
  const wallClock = Date.UTC(value.year, value.month - 1, value.day, value.hour, value.minute);
  let timestamp = wallClock;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const actual = partsInSaoPaulo(new Date(timestamp));
    const represented = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute);
    timestamp = wallClock - (represented - timestamp);
  }
  const scheduled = new Date(timestamp);
  if (scheduled.getTime() <= now.getTime()) throw new Error('Escolha um horário no futuro.');
  return scheduled.toISOString();
}

export function scheduleShortcuts(now = new Date()): ScheduleShortcut[] {
  const today = saoPauloFields(now).date;
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay();
  const monday = addDays(today, (8 - weekday) % 7);
  const candidates = [
    { id: 'today-9', label: 'Hoje 9h', date: today, time: '09:00' },
    { id: 'today-14', label: 'Hoje 14h', date: today, time: '14:00' },
    { id: 'tomorrow-9', label: 'Amanhã 9h', date: addDays(today, 1), time: '09:00' },
    { id: 'monday-9', label: 'Segunda 9h', date: monday, time: '09:00' },
  ];
  const seen = new Set<string>();
  return candidates.flatMap(candidate => {
    if (seen.has(`${candidate.date} ${candidate.time}`)) return [];
    try {
      const scheduledAt = scheduledAtFromSaoPaulo(candidate, now);
      seen.add(`${candidate.date} ${candidate.time}`);
      return [{ id: candidate.id, label: candidate.label, scheduledAt }];
    } catch {
      return [];
    }
  });
}

export function defaultScheduleFields(now = new Date()): ScheduleFields {
  const first = scheduleShortcuts(now)[0];
  return first ? saoPauloFields(new Date(first.scheduledAt)) : saoPauloFields(new Date(now.getTime() + 60 * 60 * 1000));
}

export function formatScheduledAt(iso: string) {
  const fields = saoPauloFields(new Date(iso));
  const [, month, day] = fields.date.split('-');
  return `${day}/${month} ${fields.time}`;
}
