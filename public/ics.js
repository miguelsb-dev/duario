import { isDateKey, pad, parseLocal, toDateKey, weekdayIndex } from "./dates.js";

const DAY = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

function esc(s) {
  return String(s || "")
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

function stamp(d) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
}

function dateStamp(key) {
  return key.replace(/-/g, "");
}

export function eventsToIcs(events, calendarName = "Agenda") {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Agenda//ES",
    `X-WR-CALNAME:${esc(calendarName)}`,
    "CALSCALE:GREGORIAN",
  ];
  for (const event of events) {
    if (event.masked || event.locked) continue;
    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${event.id}@agenda`);
    lines.push(`SUMMARY:${esc(event.title)}`);
    if (event.location) lines.push(`LOCATION:${esc(event.location)}`);
    if (event.notes) lines.push(`DESCRIPTION:${esc(event.notes)}`);
    if (event.allDay) {
      lines.push(`DTSTART;VALUE=DATE:${dateStamp(event.start.slice(0, 10))}`);
      const end = parseLocal(event.end || event.start);
      const next = new Date(end.getFullYear(), end.getMonth(), end.getDate() + 1);
      lines.push(`DTEND;VALUE=DATE:${dateStamp(toDateKey(next))}`);
    } else {
      lines.push(`DTSTART:${stamp(parseLocal(event.start))}`);
      lines.push(`DTEND:${stamp(parseLocal(event.end))}`);
    }
    if (event.recurrence?.freq) {
      const freq = event.recurrence.freq.toUpperCase();
      const bits = [`FREQ=${freq}`, `INTERVAL=${event.recurrence.interval || 1}`];
      if (event.recurrence.byWeekday?.length) {
        bits.push(`BYDAY=${event.recurrence.byWeekday.map((n) => DAY[n]).join(",")}`);
      }
      if (event.recurrence.until) bits.push(`UNTIL=${dateStamp(event.recurrence.until)}`);
      lines.push(`RRULE:${bits.join(";")}`);
    }
    for (const ex of event.exdates || []) lines.push(`EXDATE;VALUE=DATE:${dateStamp(ex)}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return `${lines.join("\r\n")}\r\n`;
}

function unfold(text) {
  return text.replace(/\r\n/g, "\n").replace(/\n[ \t]/g, "");
}

function unesc(s) {
  return String(s || "")
    .replace(/\\n/gi, "\n")
    .replace(/\\,/g, ",")
    .replace(/\\;/g, ";")
    .replace(/\\\\/g, "\\");
}

function parseWhen(value, params) {
  const raw = value.trim();
  if ((params || "").includes("VALUE=DATE") || /^\d{8}$/.test(raw)) {
    const key = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
    return { allDay: true, value: key };
  }
  const m = raw.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/);
  if (!m) return null;
  return { allDay: false, value: `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}` };
}

export function icsToEvents(text) {
  const src = unfold(String(text || ""));
  const chunks = src.split("BEGIN:VEVENT").slice(1).map((part) => part.split("END:VEVENT")[0]);
  const events = [];
  for (const chunk of chunks) {
    const fields = {};
    for (const line of chunk.split("\n")) {
      if (!line.includes(":")) continue;
      const idx = line.indexOf(":");
      const left = line.slice(0, idx);
      const value = line.slice(idx + 1).trim();
      const [name, ...params] = left.split(";");
      fields[name.toUpperCase()] = { value, params: params.join(";") };
    }
    if (!fields.SUMMARY || !fields.DTSTART) continue;
    const start = parseWhen(fields.DTSTART.value, fields.DTSTART.params);
    if (!start || (start.allDay && !isDateKey(start.value))) continue;
    let end = fields.DTEND ? parseWhen(fields.DTEND.value, fields.DTEND.params) : null;
    const allDay = start.allDay;
    let endValue = end?.value;
    if (allDay && endValue) {
      const d = parseLocal(endValue);
      d.setDate(d.getDate() - 1);
      endValue = toDateKey(d);
    }
    let recurrence = null;
    if (fields.RRULE) {
      const map = Object.fromEntries(fields.RRULE.value.split(";").map((bit) => bit.split("=")));
      const freq = String(map.FREQ || "").toLowerCase();
      if (["daily", "weekly", "monthly", "yearly"].includes(freq)) {
        recurrence = { freq, interval: Number(map.INTERVAL || 1) || 1 };
        if (map.BYDAY) {
          recurrence.byWeekday = map.BYDAY.split(",").map((d) => DAY.indexOf(d)).filter((n) => n >= 0);
        }
        if (map.UNTIL && /^\d{8}/.test(map.UNTIL)) {
          recurrence.until = `${map.UNTIL.slice(0, 4)}-${map.UNTIL.slice(4, 6)}-${map.UNTIL.slice(6, 8)}`;
        }
      }
    }
    events.push({
      id: (fields.UID?.value || "").replace(/@agenda$/, "") || undefined,
      title: unesc(fields.SUMMARY.value).slice(0, 140),
      notes: unesc(fields.DESCRIPTION?.value || "").slice(0, 4000),
      location: unesc(fields.LOCATION?.value || "").slice(0, 160),
      allDay,
      start: start.value,
      end: endValue || start.value,
      recurrence,
      visibility: "shared",
    });
  }
  return events;
}

export function weekdayFromDateKey(key) {
  return weekdayIndex(parseLocal(key));
}
