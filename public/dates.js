export const WEEKDAYS = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"];
export const WEEKDAYS_SHORT = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"];
export const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

export function pad(n) {
  return String(n).padStart(2, "0");
}

export function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(d, n) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() + n);
  return x;
}

export function addMonths(d, n) {
  return new Date(d.getFullYear(), d.getMonth() + n, 1);
}

export function daysBetween(a, b) {
  const ua = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const ub = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((ub - ua) / 86400000);
}

export function toDateKey(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function isDateKey(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function parseKey(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function parseLocal(iso) {
  if (!iso) return null;
  const [date, time = "00:00"] = String(iso).split("T");
  if (!isDateKey(date)) return null;
  const [y, m, d] = date.split("-").map(Number);
  const [hh = 0, mm = 0] = time.split(":").map(Number);
  const out = new Date(y, m - 1, d, hh || 0, mm || 0, 0, 0);
  if (out.getFullYear() !== y || out.getMonth() !== m - 1 || out.getDate() !== d) return null;
  return out;
}

export function toLocalISO(d, withTime = true) {
  const key = toDateKey(d);
  if (!withTime) return key;
  return `${key}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function sameDay(a, b) {
  return toDateKey(a) === toDateKey(b);
}

export function mondayOf(d) {
  const x = startOfDay(d);
  const day = (x.getDay() + 6) % 7;
  return addDays(x, -day);
}

export function monthGrid(year, month) {
  const start = mondayOf(new Date(year, month, 1));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

export function cap(s) {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
}

export function formatTime(d) {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function weekdayIndex(d) {
  return (d.getDay() + 6) % 7;
}

export function labelDay(date, now = new Date()) {
  const day = startOfDay(date);
  const today = startOfDay(now);
  const diff = daysBetween(today, day);
  const full = `${cap(WEEKDAYS[weekdayIndex(day)])} ${day.getDate()} ${MONTHS[day.getMonth()]}`;
  if (diff === 0) return { short: "Hoy", full };
  if (diff === 1) return { short: "Mañana", full };
  if (diff === -1) return { short: "Ayer", full };
  return { short: full, full };
}

export function addMinutes(d, minutes) {
  return new Date(d.getTime() + minutes * 60000);
}

export function minutesOf(d) {
  return d.getHours() * 60 + d.getMinutes();
}

export function clampDay(year, month, day) {
  const dt = new Date(year, month, day);
  return dt.getFullYear() === year && dt.getMonth() === month && dt.getDate() === day;
}
