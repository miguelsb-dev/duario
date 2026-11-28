import { addDays, addMinutes, clampDay, parseLocal, startOfDay, toLocalISO, weekdayIndex } from "./dates.js";

const WEEKDAY = {
  lunes: 0,
  martes: 1,
  miercoles: 2,
  miércoles: 2,
  jueves: 3,
  viernes: 4,
  sabado: 5,
  sábado: 5,
  domingo: 6,
};

const MONTH = {
  enero: 0,
  febrero: 1,
  marzo: 2,
  abril: 3,
  mayo: 4,
  junio: 5,
  julio: 6,
  agosto: 7,
  septiembre: 8,
  setiembre: 8,
  octubre: 9,
  noviembre: 10,
  diciembre: 11,
};

const WORDNUM = {
  una: 1, un: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6,
  siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12,
};

const WD = "lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo";
const MON = "enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre";
const NUMW = "una|un|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce";

function cleanTitle(s) {
  return s
    .replace(/\s+/g, " ")
    .replace(/^[\s,.;:–—-]+|[\s,.;:–—-]+$/g, "")
    .replace(/^(?:el|la|al|a|para|de)\s+/i, "")
    .trim();
}

function cut(state, re) {
  const m = state.s.match(re);
  if (!m) return null;
  const i = m.index;
  const len = m[0].length;
  state.s = `${state.s.slice(0, i)} ${state.s.slice(i + len)}`.replace(/\s+/g, " ").trim();
  state.raw = `${state.raw.slice(0, i)} ${state.raw.slice(i + len)}`.replace(/\s+/g, " ").trim();
  return m;
}

function nextWeekday(now, target, hasTime, hours, minutes) {
  const current = weekdayIndex(now);
  let delta = (target - current + 7) % 7;
  if (delta === 0 && hasTime) {
    const t = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes, 0, 0);
    if (t <= now) delta = 7;
  }
  return addDays(startOfDay(now), delta);
}

function clock(hour, minute, mer) {
  let h = hour;
  let m = minute;
  if (mer) {
    const tarde = mer.startsWith("tarde") || mer.startsWith("noche");
    if (mer.startsWith("noche") && h === 12) h = 0;
    else if (tarde && h < 12) h += 12;
    else if (mer.startsWith("ma") && h === 12) h = 0;
  }
  if (h > 23 || m > 59 || h < 0 || m < 0) return null;
  return { h, m };
}

export function parseEventText(input, now = new Date()) {
  const original = String(input || "").trim().replace(/\s+/g, " ");
  if (!original) return null;
  const state = { raw: original, s: original.toLowerCase() };
  let recurrence = null;
  let hasTime = false;
  let hours = 9;
  let minutes = 0;
  let duration = 60;
  let endClock = null;
  let day = null;
  let endDay = null;
  let foundDate = false;

  const recWeek = cut(state, new RegExp(`\\b(?:cada|todos los)\\s+(${WD})\\b`, "i"));
  const recDaily = !recWeek && cut(state, /\b(?:todos los d[ií]as|cada d[ií]a)\b/i);
  const recMonthly = !recWeek && !recDaily && cut(state, /\bcada mes\b/i);
  const recYearly = !recWeek && !recDaily && !recMonthly && cut(state, /\bcada a[nñ]o\b/i);
  const recWeekly = !recWeek && !recDaily && !recMonthly && !recYearly && cut(state, /\bcada semana\b/i);

  if (recWeek) {
    const key = recWeek[1].toLowerCase();
    recurrence = { freq: "weekly", interval: 1, byWeekday: [WEEKDAY[key]] };
  } else if (recDaily) recurrence = { freq: "daily", interval: 1 };
  else if (recWeekly) recurrence = { freq: "weekly", interval: 1 };
  else if (recMonthly) recurrence = { freq: "monthly", interval: 1 };
  else if (recYearly) recurrence = { freq: "yearly", interval: 1 };

  const range = cut(state, new RegExp(`\\bdel\\s+(\\d{1,2})\\s+al\\s+(\\d{1,2})\\s+de\\s+(${MON})(?:\\s+de\\s+(\\d{4}))?\\b`, "i"));
  const during = cut(state, /\bdurante\s+(\d{1,3})\s*(minutos?|min|horas?|h)\b/i);
  const wordRange = cut(state, new RegExp(`\\bde\\s+(\\d{1,2})(?::(\\d{2}))?\\s+a\\s+(\\d{1,2})(?::(\\d{2}))?\\b`, "i"));

  if (during) {
    const n = Number(during[1]);
    duration = /h/.test(during[2]) ? n * 60 : n;
  }

  if (wordRange) {
    const a = clock(Number(wordRange[1]), Number(wordRange[2] || 0));
    const b = clock(Number(wordRange[3]), Number(wordRange[4] || 0));
    if (a && b) {
      hasTime = true;
      hours = a.h;
      minutes = a.m;
      endClock = b;
    }
  }

  if (!hasTime) {
    const spoken = cut(state, new RegExp(`\\ba las\\s+(${NUMW}|\\d{1,2})(?:\\s*(?::|\\.)\\s*(\\d{2}))?(?:\\s+y\\s+(media|cuarto)|\\s+menos\\s+cuarto)?(?:\\s+de la\\s+(ma[nñ]ana|tarde|noche))?\\b`, "i"));
    const numeric = !spoken && cut(state, /\b(?:a las\s+)?(\d{1,2}):(\d{2})\b/i);
    const hourOnly = !spoken && !numeric && cut(state, /\ba las\s+(\d{1,2})\b/i);
    if (spoken) {
      const token = spoken[1].toLowerCase();
      let h = WORDNUM[token] ?? Number(token);
      let m = spoken[2] ? Number(spoken[2]) : 0;
      if (spoken[3] === "media") m = 30;
      if (spoken[3] === "cuarto") m = 15;
      if (/menos cuarto/.test(spoken[0])) {
        m = 45;
        h -= 1;
        if (h <= 0) h = 12;
      }
      const c = clock(h, m, spoken[4] ? spoken[4].toLowerCase() : null);
      if (c) {
        hasTime = true;
        hours = c.h;
        minutes = c.m;
      }
    } else if (numeric) {
      const c = clock(Number(numeric[1]), Number(numeric[2]));
      if (c) {
        hasTime = true;
        hours = c.h;
        minutes = c.m;
      }
    } else if (hourOnly) {
      const c = clock(Number(hourOnly[1]), 0);
      if (c) {
        hasTime = true;
        hours = c.h;
        minutes = c.m;
      }
    } else {
      const compact = cut(state, /\b(\d{1,2})\s*h(?:\s*(\d{2}))?\b/i);
      if (compact) {
        const c = clock(Number(compact[1]), Number(compact[2] || 0));
        if (c) {
          hasTime = true;
          hours = c.h;
          minutes = c.m;
        }
      }
    }
  }

  if (hasTime && !during) {
    const extra = cut(state, /\b(\d{1,3})\s*(minutos?|min|horas?)\b/i);
    if (extra) {
      const n = Number(extra[1]);
      duration = /h/.test(extra[2]) ? n * 60 : n;
    }
  }

  if (range) {
    const y = range[4] ? Number(range[4]) : now.getFullYear();
    const month = MONTH[range[3].toLowerCase()];
    const a = Number(range[1]);
    const b = Number(range[2]);
    if (clampDay(y, month, a) && clampDay(y, month, b) && b >= a) {
      day = new Date(y, month, a);
      endDay = new Date(y, month, b);
      foundDate = true;
      hasTime = false;
    }
  }

  if (!foundDate) {
    const named = cut(state, new RegExp(`\\b(\\d{1,2})\\s+de\\s+(${MON})(?:\\s+de\\s+(\\d{4}))?\\b`, "i"));
    const numericDate = !named && cut(state, /\b(\d{1,2})[\/.\-](\d{1,2})(?:[\/.\-](\d{2,4}))?\b/);
    const relative = !named && !numericDate && cut(state, /\b(pasado ma[nñ]ana|ma[nñ]ana|hoy)\b/i);
    const weekday = !named && !numericDate && !relative && cut(state, new RegExp(`\\b(?:(?:el|este)\\s+)?(${WD})\\b`, "i"));
    if (named) {
      const y = named[3] ? Number(named[3]) : now.getFullYear();
      const month = MONTH[named[2].toLowerCase()];
      const d = Number(named[1]);
      if (clampDay(y, month, d)) {
        day = new Date(y, month, d);
        if (!named[3] && day < startOfDay(now) && !hasTime) {
          const next = new Date(y + 1, month, d);
          if (clampDay(y + 1, month, d)) day = next;
        }
        foundDate = true;
      }
    } else if (numericDate) {
      const d = Number(numericDate[1]);
      const m = Number(numericDate[2]) - 1;
      let y = numericDate[3] ? Number(numericDate[3]) : now.getFullYear();
      if (y < 100) y += 2000;
      if (clampDay(y, m, d)) {
        day = new Date(y, m, d);
        foundDate = true;
      }
    } else if (relative) {
      const word = relative[1].toLowerCase();
      const delta = word.startsWith("hoy") ? 0 : word.startsWith("pasado") ? 2 : 1;
      day = addDays(startOfDay(now), delta);
      foundDate = true;
    } else if (weekday) {
      day = nextWeekday(now, WEEKDAY[weekday[1].toLowerCase()], hasTime, hours, minutes);
      foundDate = true;
    }
  }

  if (!day && recurrence?.byWeekday) {
    day = nextWeekday(now, recurrence.byWeekday[0], hasTime, hours, minutes);
    foundDate = true;
  }

  if (endDay) recurrence = null;
  if (recurrence?.byWeekday?.length && day) {
    const delta = (recurrence.byWeekday[0] - weekdayIndex(day) + 7) % 7;
    day = addDays(day, delta);
    if (endDay) endDay = addDays(endDay, delta);
  }

  if (!day) {
    day = startOfDay(now);
    if (hasTime) {
      const candidate = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes, 0, 0);
      if (candidate <= now) day = addDays(day, 1);
    }
  }

  let start;
  let end;
  let allDay = !hasTime;
  if (allDay) {
    start = toLocalISO(day, false);
    end = toLocalISO(endDay || day, false);
  } else {
    start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes, 0, 0);
    if (endClock) {
      end = new Date(day.getFullYear(), day.getMonth(), day.getDate(), endClock.h, endClock.m, 0, 0);
      if (end <= start) end = addDays(end, 1);
    } else {
      end = addMinutes(start, Math.max(15, duration || 60));
    }
  }

  let location = "";
  let titleSource = state.raw;
  const loc = titleSource.match(/^(.*)\s+en\s+(.+)$/i);
  if (loc && loc[2].trim().length > 0 && loc[2].trim().length <= 48 && loc[1].trim()) {
    titleSource = loc[1];
    location = cleanTitle(loc[2]);
  }
  const title = cleanTitle(titleSource) || "Sin título";
  const confidence = foundDate || hasTime || recurrence ? "high" : "low";

  return {
    title,
    location,
    allDay,
    start: allDay ? start : toLocalISO(start, true),
    end: allDay ? end : toLocalISO(end, true),
    recurrence,
    confidence,
    previewDate: allDay ? parseLocal(start) : start,
  };
}
