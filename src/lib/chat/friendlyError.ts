/** Raw database/provider errors must never reach staff: log them and show a plain fallback. */
const TECHNICAL = /(column|relation|does not exist|violates|permission denied|PGRST|syntax|function |JWT|schema|constraint|null value|duplicate key|Failed to fetch|NetworkError|undefined|TypeError|\bsql\b|42\d{3}|23\d{3})/i;
export function friendlyError(error: unknown, fallback: string): string {
  const raw = (error as { message?: string } | null)?.message;
  if (!raw || TECHNICAL.test(raw)) { if (error) console.error('[mobile-whatsapp]', error); return fallback; }
  return raw;
}
