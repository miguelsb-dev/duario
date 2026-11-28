import { addDays, daysBetween, parseLocal, startOfDay, toDateKey, weekdayIndex } from "./dates.js";

export function occursOn(event, dayDate) {
  const start = parseLocal(event.start);
  if (!start) return false;
  const day = startOfDay(dayDate);
  const eventDay = startOfDay(start);
  if (day < eventDay) return false;
  const key = toDateKey(day);
  if ((event.exdates || []).includes(key)) return false;
  const rec = event.recurrence;
  if (rec?.until && key > rec.until) return false;
  if (!rec) return false;
  const interval = rec.interval || 1;
  if (rec.freq === "daily") return daysBetween(eventDay, day) % interval === 0;
  if (rec.freq === "weekly") {
    const allowed = rec.byWeekday?.length ? rec.byWeekday : [weekdayIndex(eventDay)];
    if (!allowed.includes(weekdayIndex(day))) return false;
    const weeks = Math.floor(daysBetween(monday(eventDay), monday(day)) / 7);
    return weeks >= 0 && weeks % interval === 0;
  }
  if (rec.freq === "monthly") {
    if (day.getDate() !== eventDay.getDate()) return false;
    const months = (day.getFullYear() - eventDay.getFullYear()) * 12 + (day.getMonth() - eventDay.getMonth());
    return months >= 0 && months % interval === 0;
  }
  if (rec.freq === "yearly") {
    if (day.getMonth() !== eventDay.getMonth() || day.getDate() !== eventDay.getDate()) return false;
    return (day.getFullYear() - eventDay.getFullYear()) % interval === 0;
  }
  return false;
}

function monday(d) {
  return addDays(startOfDay(d), -weekdayIndex(d));
}

function singleInstance(event) {
  const start = parseLocal(event.start);
  if (!start) return null;
  if (event.allDay) {
    const endKey = parseLocal(event.end || event.start) || start;
    return {
      ...event,
      instanceId: event.id,
      masterId: event.id,
      instanceDate: toDateKey(start),
      instStart: startOfDay(start),
      instEnd: addDays(startOfDay(endKey), 1),
    };
  }
  const end = parseLocal(event.end) || new Date(start.getTime() + 3600000);
  return {
    ...event,
    instanceId: event.id,
    masterId: event.id,
    instanceDate: toDateKey(start),
    instStart: start,
    instEnd: end > start ? end : new Date(start.getTime() + 3600000),
  };
}

function instanceOn(event, day) {
  const start = parseLocal(event.start);
  const end = parseLocal(event.end) || new Date(start.getTime() + (event.allDay ? 0 : 3600000));
  const key = toDateKey(day);
  if (event.allDay) {
    const s = startOfDay(day);
    return {
      ...event,
      instanceId: `${event.id}@${key}`,
      masterId: event.id,
      instanceDate: key,
      instStart: s,
      instEnd: addDays(s, 1),
    };
  }
  const duration = Math.max(end - start, 15 * 60000);
  const instStart = new Date(day.getFullYear(), day.getMonth(), day.getDate(), start.getHours(), start.getMinutes(), 0, 0);
  return {
    ...event,
    instanceId: `${event.id}@${key}`,
    masterId: event.id,
    instanceDate: key,
    instStart,
    instEnd: new Date(instStart.getTime() + duration),
  };
}

export function instancesInRange(events, rangeStart, rangeEnd) {
  const out = [];
  const start = startOfDay(rangeStart);
  const end = startOfDay(rangeEnd);
  for (const event of events || []) {
    if (!event.recurrence) {
      const inst = singleInstance(event);
      if (inst && inst.instStart < addDays(end, 1) && inst.instEnd > start) out.push(inst);
      continue;
    }
    const eventStart = parseLocal(event.start);
    if (!eventStart) continue;
    let day = start < startOfDay(eventStart) ? startOfDay(eventStart) : start;
    for (let i = 0; i < 500 && day <= end; i += 1, day = addDays(day, 1)) {
      if (occursOn(event, day)) out.push(instanceOn(event, day));
    }
  }
  return out;
}

export function intersectsDay(inst, day) {
  const s = startOfDay(day);
  const e = addDays(s, 1);
  return inst.instStart < e && inst.instEnd > s;
}

export function clipToDay(inst, day) {
  const s = startOfDay(day);
  const e = addDays(s, 1);
  return {
    ...inst,
    instStart: inst.instStart < s ? s : inst.instStart,
    instEnd: inst.instEnd > e ? e : inst.instEnd,
    continuesBefore: inst.instStart < s,
    continuesAfter: inst.instEnd > e,
  };
}

export function layoutTimed(events) {
  const sorted = [...events].sort((a, b) => a.instStart - b.instStart || a.instEnd - b.instEnd);
  const clusters = [];
  let cluster = [];
  let clusterEnd = 0;
  for (const ev of sorted) {
    if (!cluster.length || ev.instStart.getTime() < clusterEnd) {
      cluster.push(ev);
      clusterEnd = Math.max(clusterEnd, ev.instEnd.getTime());
    } else {
      clusters.push(cluster);
      cluster = [ev];
      clusterEnd = ev.instEnd.getTime();
    }
  }
  if (cluster.length) clusters.push(cluster);
  const placed = [];
  for (const group of clusters) {
    const cols = [];
    const groupPlaced = [];
    for (const ev of group) {
      let i = cols.findIndex((until) => until <= ev.instStart.getTime());
      if (i < 0) {
        i = cols.length;
        cols.push(ev.instEnd.getTime());
      } else cols[i] = ev.instEnd.getTime();
      groupPlaced.push({ ev, col: i });
    }
    for (const item of groupPlaced) placed.push({ ...item, cols: cols.length });
  }
  return placed;
}

export function freeGaps(instances, day, startHour = 8, endHour = 22) {
  const windowStart = new Date(day.getFullYear(), day.getMonth(), day.getDate(), startHour, 0, 0, 0);
  const windowEnd = new Date(day.getFullYear(), day.getMonth(), day.getDate(), endHour, 0, 0, 0);
  const relevant = instances.filter((inst) => intersectsDay(inst, day));
  if (relevant.some((inst) => inst.allDay)) return { full: true, gaps: [] };
  const blocks = relevant
    .filter((inst) => !inst.allDay)
    .map((inst) => ({
      s: Math.max(inst.instStart.getTime(), windowStart.getTime()),
      e: Math.min(inst.instEnd.getTime(), windowEnd.getTime()),
    }))
    .filter((b) => b.e > b.s)
    .sort((a, b) => a.s - b.s);
  const merged = [];
  for (const block of blocks) {
    const last = merged[merged.length - 1];
    if (!last || block.s > last.e) merged.push({ ...block });
    else last.e = Math.max(last.e, block.e);
  }
  const gaps = [];
  let cursor = windowStart.getTime();
  for (const block of merged) {
    if (block.s - cursor >= 30 * 60000) gaps.push({ start: new Date(cursor), end: new Date(block.s) });
    cursor = Math.max(cursor, block.e);
  }
  if (windowEnd.getTime() - cursor >= 30 * 60000) gaps.push({ start: new Date(cursor), end: windowEnd });
  return { full: false, gaps };
}

export function conflicts(instances, start, end, ignoreId) {
  return instances.filter((inst) => {
    if (inst.masterId === ignoreId || inst.id === ignoreId) return false;
    return inst.instStart < end && start < inst.instEnd;
  });
}

export function myReminder(event, meId) {
  if (!event || !meId) return null;
  const value = event.reminders?.[meId];
  return Number.isFinite(value) ? value : null;
}
