import crypto from "node:crypto";
import { isDateKey, parseLocal, weekdayIndex } from "../public/dates.js";

export const COLORS = ["wine", "yolk", "clay", "forest", "sea", "plum", "sand", "ink"];
const REMINDERS = new Set([0, 10, 30, 60, 1440]);

export class AgendaError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export function freshState() {
  return {
    version: 1,
    household: { name: "", access: null },
    people: [],
    calendars: [],
    events: [],
    tasks: [],
    notes: [],
  };
}

export function uid() {
  return crypto.randomUUID();
}

function clip(value, max) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
}

function cleanDates(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((item) => isDateKey(item)))].slice(-400);
}

function cleanFiles(list) {
  const idOk = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif|pdf|mp4|webm|mov)$/i;
  const out = [];
  for (const file of list.slice(0, 8)) {
    const id = String(file?.id || "");
    if (!idOk.test(id)) continue;
    out.push({ id, name: clip(file.name, 120) || "archivo", type: clip(file.type, 80) });
  }
  return out;
}

function colorOr(value, fallback = "wine") {
  return COLORS.includes(value) ? value : fallback;
}

export function makeAccess(code) {
  const trimmed = String(code || "").trim();
  if (!trimmed) return null;
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.createHash("sha256").update(`${salt}\n${trimmed}`).digest("hex");
  return { salt, hash };
}

export function verifyAccess(code, access) {
  if (!access) return true;
  const hash = crypto.createHash("sha256").update(`${access.salt}\n${String(code || "").trim()}`).digest("hex");
  const a = Buffer.from(hash);
  const b = Buffer.from(access.hash);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function makeLock(secret) {
  const trimmed = String(secret || "").trim();
  if (!trimmed) return null;
  const kdfSalt = crypto.randomBytes(16).toString("hex");
  const verifySalt = crypto.randomBytes(16).toString("hex");
  const key = crypto.scryptSync(trimmed, kdfSalt, 32);
  const verifyHash = crypto.createHash("sha256").update(Buffer.concat([Buffer.from(verifySalt), key])).digest("hex");
  return { kdfSalt, verifySalt, verifyHash };
}

export function deriveKey(secret, lock) {
  if (!lock || !String(secret || "").trim()) return null;
  const key = crypto.scryptSync(String(secret).trim(), lock.kdfSalt, 32);
  const verifyHash = crypto.createHash("sha256").update(Buffer.concat([Buffer.from(lock.verifySalt), key])).digest("hex");
  const a = Buffer.from(verifyHash);
  const b = Buffer.from(lock.verifyHash);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return key;
}

function seal(value, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString("base64url"),
    tag: tag.toString("base64url"),
    data: data.toString("base64url"),
  };
}

function openSeal(box, key) {
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(box.iv, "base64url"));
  decipher.setAuthTag(Buffer.from(box.tag, "base64url"));
  const out = Buffer.concat([decipher.update(Buffer.from(box.data, "base64url")), decipher.final()]);
  return JSON.parse(out.toString("utf8"));
}

function personById(state, id) {
  return state.people.find((p) => p.id === id) || null;
}

function sharedCalendar(state) {
  return state.calendars.find((c) => c.kind === "shared") || state.calendars[0] || null;
}

function nextColor(state) {
  const used = new Set(state.people.map((p) => p.color));
  return COLORS.find((c) => !used.has(c)) || COLORS[state.people.length % COLORS.length];
}

function makePerson(name, color, secret) {
  const clean = clip(name, 32);
  if (!clean) throw new AgendaError("Falta el nombre.");
  return {
    id: uid(),
    name: clean,
    color: colorOr(color, "clay"),
    lock: makeLock(secret),
    createdAt: new Date().toISOString(),
  };
}

export function setupState(input = {}) {
  const me = clip(input.me, 32);
  if (!me) throw new AgendaError("Falta tu nombre.");
  const code = String(input.code || "").trim();
  if (!code || code.length < 8) throw new AgendaError("El código de la agenda necesita al menos 8 caracteres.");
  const state = freshState();
  state.household.name = clip(input.household, 40) || "Agenda";
  state.household.access = makeAccess(code);
  const mePerson = makePerson(me, "yolk", "");
  state.people.push(mePerson);
  const partner = clip(input.partner, 32);
  let partnerPerson = null;
  if (partner) {
    partnerPerson = makePerson(partner, "sea", "");
    state.people.push(partnerPerson);
  }
  state.calendars.push({ id: uid(), name: "Compartida", color: "wine", ownerId: null, kind: "shared" });
  state.calendars.push({ id: uid(), name: mePerson.name, color: mePerson.color, ownerId: mePerson.id, kind: "personal" });
  if (partnerPerson) {
    state.calendars.push({
      id: uid(),
      name: partnerPerson.name,
      color: partnerPerson.color,
      ownerId: partnerPerson.id,
      kind: "personal",
    });
  }
  return { state, meId: mePerson.id };
}

function cleanRecurrence(rec) {
  if (!rec || typeof rec !== "object") return null;
  if (!["daily", "weekly", "monthly", "yearly"].includes(rec.freq)) return null;
  const out = { freq: rec.freq, interval: Math.min(30, Math.max(1, Number(rec.interval) || 1)) };
  if (rec.freq === "weekly" && Array.isArray(rec.byWeekday)) {
    const days = [...new Set(rec.byWeekday.map(Number).filter((n) => n >= 0 && n <= 6))];
    if (days.length) out.byWeekday = days;
  }
  if (isDateKey(rec.until || "")) out.until = rec.until;
  return out;
}

function cleanWhen(value, allDay) {
  const raw = String(value || "");
  if (allDay) {
    const key = raw.slice(0, 10);
    return isDateKey(key) && parseLocal(key) ? key : null;
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw)) return null;
  return parseLocal(raw) ? raw : null;
}

function cleanComments(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((item) => ({
      id: typeof item.id === "string" && item.id.length < 80 ? item.id : uid(),
      authorId: typeof item.authorId === "string" ? item.authorId : "",
      text: clip(item.text, 500),
      at: typeof item.at === "string" ? item.at.slice(0, 40) : new Date().toISOString(),
    }))
    .filter((item) => item.text)
    .slice(-40);
}

function reminderValue(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  return REMINDERS.has(n) ? n : null;
}

function applyMyReminder(target, personId, value) {
  if (value === undefined || !personId) return;
  target.reminders = { ...(target.reminders || {}) };
  const next = reminderValue(value);
  if (next == null) delete target.reminders[personId];
  else target.reminders[personId] = next;
}

function sealEvent(event, owner, key) {
  const sensitive = {
    title: event.title,
    notes: event.notes,
    location: event.location,
    comments: event.comments,
  };
  if ((event.visibility === "private" || event.visibility === "busy") && owner?.lock) {
    if (!key) throw new AgendaError("Hace falta tu código para guardar esto.", 423);
    return { ...event, ...blankSensitive(), sealed: seal(sensitive, key) };
  }
  return { ...event, sealed: null };
}

function blankSensitive() {
  return { title: "", notes: "", location: "", comments: [] };
}

function revealSensitive(record, personId, key, own, busyMask) {
  const copy = { ...record };
  delete copy.sealed;
  if (record.sealed) {
    if (own && key) {
      try {
        Object.assign(copy, openSeal(record.sealed, key));
      } catch {
        copy.locked = true;
        copy.title = "Bloqueado";
        copy.notes = "";
        copy.location = "";
        copy.comments = [];
        if ("text" in copy) copy.text = "";
      }
    } else if (own) {
      copy.locked = true;
      copy.title = copy.title || "Bloqueado";
      copy.notes = "";
      copy.location = "";
      copy.comments = [];
      if ("text" in copy) copy.text = "";
    } else if (busyMask) {
      copy.masked = true;
      copy.title = "Ocupado";
      copy.notes = "";
      copy.location = "";
      copy.comments = [];
    }
  } else if (busyMask) {
    copy.masked = true;
    copy.title = "Ocupado";
    copy.notes = "";
    copy.location = "";
    copy.comments = [];
  }
  if (copy.masked || copy.locked) {
    const mine = personId ? record.reminders?.[personId] : undefined;
    copy.reminders = Number.isFinite(mine) ? { [personId]: mine } : {};
    copy.comments = [];
  }
  return copy;
}

export function presentState(state, personId, secret) {
  const me = personById(state, personId);
  const key = me?.lock ? deriveKey(secret, me.lock) : null;
  const events = [];
  for (const event of state.events) {
    const own = event.ownerId === personId;
    events.push(revealSensitive(event, personId, key, own, false));
  }
  const tasks = [];
  for (const task of state.tasks) {
    const own = task.ownerId === personId;
    const copy = revealSensitive(task, personId, key, own, false);
    if (!own && task.sealed) continue;
    tasks.push(copy);
  }
  const notes = [];
  for (const note of state.notes) {
    if (note.authorId !== personId) continue;
    const own = true;
    const copy = revealSensitive({ ...note, title: note.text || "" }, personId, key, own, false);
    if (note.sealed && own && key) {
      try {
        const opened = openSeal(note.sealed, key);
        copy.text = opened.text || "";
      } catch {
        copy.locked = true;
        copy.text = "";
      }
    } else if (note.sealed && own) {
      copy.locked = true;
      copy.text = "";
    } else if (!note.sealed) copy.text = note.text || "";
    delete copy.title;
    delete copy.sealed;
    notes.push(copy);
  }
  return {
    version: state.version,
    household: { name: state.household.name || "Agenda" },
    me: me ? { id: me.id, hasLock: Boolean(me.lock), secretOk: !me.lock || Boolean(key) } : null,
    people: state.people.map((p) => ({ id: p.id, name: p.name, color: p.color, hasLock: Boolean(p.lock) })),
    calendars: state.calendars.map((c) => ({ ...c })),
    events,
    tasks,
    notes,
  };
}

function keyFor(state, personId, secret) {
  const person = personById(state, personId);
  if (!person?.lock) return { person, key: null };
  return { person, key: deriveKey(secret, person.lock) };
}

function buildEvent(state, input, ownerId, prev = {}) {
  const allDay = Boolean(input.allDay);
  const start = cleanWhen(input.start, allDay);
  let end = cleanWhen(input.end, allDay);
  if (!start) throw new AgendaError("Falta la fecha.");
  if (!end || end < start) end = allDay ? start : shiftHour(start);
  let visibility = "shared";
  const recurrence = allDay && end !== start ? null : cleanRecurrence(input.recurrence);
  if (recurrence?.freq === "weekly" && !recurrence.byWeekday) {
    const d = parseLocal(start);
    recurrence.byWeekday = [weekdayIndex(d)];
  }
  return {
    id: prev.id || uid(),
    title: clip(input.title, 140) || "Sin título",
    notes: clip(input.notes, 4000),
    location: clip(input.location, 160),
    calendarId: state.calendars.some((c) => c.id === input.calendarId) ? input.calendarId : sharedCalendar(state)?.id,
    ownerId: ownerId || null,
    visibility,
    allDay,
    start,
    end,
    recurrence,
    exdates: Array.isArray(input.exdates) ? input.exdates.filter(isDateKey).slice(0, 500) : (prev.exdates || []),
    reminders: { ...(prev.reminders || {}) },
    comments: visibility === "shared" ? cleanComments(input.comments ?? prev.comments ?? []) : [],
    taskId: typeof input.taskId === "string" ? input.taskId : (prev.taskId || null),
    files: Array.isArray(input.files) ? cleanFiles(input.files) : (prev.files || []),
    createdAt: prev.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    sealed: null,
  };
}

function shiftHour(start) {
  const d = parseLocal(start);
  d.setHours(d.getHours() + 1);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return `${key}T${hh}:${mm}`;
}

function resealOwned(state, person, key) {
  if (!key) return;
  for (const event of state.events) {
    if (event.ownerId !== person.id) continue;
    if (event.visibility === "private" || event.visibility === "busy") {
      const plain = event.sealed ? { ...event, ...openSeal(event.sealed, key) } : event;
      const stored = sealEvent({ ...plain, sealed: null }, person, key);
      Object.assign(event, stored);
    } else event.sealed = null;
  }
  for (const task of state.tasks) {
    if (task.ownerId !== person.id) continue;
    if (task.visibility === "private") {
      const plain = task.sealed ? { ...task, ...openSeal(task.sealed, key) } : task;
      task.sealed = seal({ title: plain.title || "", notes: plain.notes || "" }, key);
      task.title = "";
      task.notes = "";
    } else task.sealed = null;
  }
  for (const note of state.notes) {
    if (note.authorId !== person.id) continue;
    if (note.visibility === "private") {
      const text = note.sealed ? (openSeal(note.sealed, key).text || "") : (note.text || "");
      note.sealed = seal({ text }, key);
      note.text = "";
    } else note.sealed = null;
  }
}

function unsealOwned(state, person, key) {
  for (const event of state.events) {
    if (event.ownerId === person.id && event.sealed) {
      Object.assign(event, openSeal(event.sealed, key));
      event.sealed = null;
    }
  }
  for (const task of state.tasks) {
    if (task.ownerId === person.id && task.sealed) {
      Object.assign(task, openSeal(task.sealed, key));
      task.sealed = null;
    }
  }
  for (const note of state.notes) {
    if (note.authorId === person.id && note.sealed) {
      note.text = openSeal(note.sealed, key).text || "";
      note.sealed = null;
    }
  }
}

export function applyOp(state, op, data = {}, ctx = {}) {
  const personId = ctx.personId || "";
  const { person, key } = keyFor(state, personId, ctx.secret);
  const created = {};

  if (op === "addPerson") {
    if (state.people.length >= 12) throw new AgendaError("Esta agenda ya tiene sitio para doce personas.");
    const newbie = makePerson(data.name, data.color || nextColor(state), "");
    if (state.people.some((person) => person.name.localeCompare(newbie.name, "es", { sensitivity: "accent" }) === 0)) {
      throw new AgendaError("Ese nombre ya está. Entra con él.");
    }
    state.people.push(newbie);
    state.calendars.push({
      id: uid(),
      name: newbie.name,
      color: newbie.color,
      ownerId: newbie.id,
      kind: "personal",
    });
    created.createdId = newbie.id;
  } else if (op === "updatePerson") {
    const target = personById(state, data.id);
    if (!target) throw new AgendaError("No encuentro a esa persona.");
    if (data.name) target.name = clip(data.name, 32);
    if (data.color) target.color = colorOr(data.color, target.color);
    const layer = state.calendars.find((c) => c.ownerId === target.id && c.kind === "personal");
    if (layer && data.name) layer.name = target.name;
    if (layer && data.color) layer.color = target.color;
  } else if (op === "deletePerson") {
    if (data.id === personId) throw new AgendaError("Tu ficha se queda mientras entres con este nombre.");
    if (state.people.length < 2) throw new AgendaError("Tiene que quedar alguien en la agenda.");
    state.people = state.people.filter((p) => p.id !== data.id);
    state.events = state.events.flatMap((event) => {
      if (event.ownerId !== data.id) return [event];
      if (event.visibility !== "shared") return [];
      return [{ ...event, ownerId: null, visibility: "shared" }];
    });
    state.tasks = state.tasks.filter((task) => task.ownerId !== data.id || task.visibility === "shared");
    state.notes = state.notes.filter((note) => note.authorId !== data.id || note.visibility === "shared");
    state.calendars = state.calendars.filter((c) => c.ownerId !== data.id);
  } else if (op === "setLock") {
    if (!person) throw new AgendaError("Entra con tu nombre antes de guardar un código.");
    const next = String(data.nextSecret || "").trim();
    if (next && next.length < 4) throw new AgendaError("Tu código necesita 4 caracteres.");
    if (person.lock && !key) throw new AgendaError("Ese código no abre lo tuyo.", 423);
    if (person.lock && key) unsealOwned(state, person, key);
    person.lock = makeLock(next);
    if (person.lock) {
      const nextKey = deriveKey(next, person.lock);
      resealOwned(state, person, nextKey);
    }
  } else if (op === "addCalendar") {
    if (state.calendars.length >= 16) throw new AgendaError("Hay capas suficientes.");
    const kind = data.kind === "shared" ? "shared" : "personal";
    state.calendars.push({
      id: uid(),
      name: clip(data.name, 32) || "Capa",
      color: colorOr(data.color, "clay"),
      ownerId: kind === "shared" ? null : personId || null,
      kind,
    });
  } else if (op === "updateCalendar") {
    const cal = state.calendars.find((c) => c.id === data.id);
    if (!cal) throw new AgendaError("No encuentro esa capa.");
    if (data.name) cal.name = clip(data.name, 32);
    if (data.color) cal.color = colorOr(data.color, cal.color);
  } else if (op === "deleteCalendar") {
    if (state.calendars.length < 2) throw new AgendaError("Deja al menos una capa.");
    const fallback = state.calendars.find((c) => c.id !== data.id);
    state.events.forEach((event) => {
      if (event.calendarId === data.id) event.calendarId = fallback.id;
    });
    state.calendars = state.calendars.filter((c) => c.id !== data.id);
  } else if (op === "addEvent" || op === "updateEvent") {
    if (state.events.length > 4000 && op === "addEvent") throw new AgendaError("La agenda está llena.");
    const existing = op === "updateEvent" ? state.events.find((event) => event.id === data.id) : null;
    if (op === "updateEvent" && !existing) throw new AgendaError("Ese momento ya no está.");
    if (existing && existing.visibility === "private" && existing.ownerId !== personId) {
      throw new AgendaError("Ese momento no está en tu lado de la agenda.");
    }
    if (existing && existing.visibility === "busy" && existing.ownerId !== personId) {
      applyMyReminder(existing, personId, data.myReminder);
      existing.updatedAt = new Date().toISOString();
      return created;
    }
    const ownerId = existing ? existing.ownerId : personId;
    const owner = personById(state, ownerId);
    const ownerKey = owner?.id === personId ? key : (owner?.lock ? null : null);
    if (existing?.sealed && owner?.id === personId && owner.lock && !key) {
      throw new AgendaError("Hace falta tu código para cambiar esto.", 423);
    }
    const opened = existing?.sealed && key ? { ...existing, ...openSeal(existing.sealed, key), sealed: null } : (existing || {});
    if (data.scope === "one" && opened.recurrence && isDateKey(data.instanceDate)) {
      existing.exdates = [...new Set([...(existing.exdates || []), data.instanceDate])];
      existing.updatedAt = new Date().toISOString();
      const createdEvent = buildEvent(state, { ...data, _actor: personId }, ownerId);
      createdEvent.recurrence = null;
      createdEvent.exdates = [];
      applyMyReminder(createdEvent, personId, data.myReminder);
      const stored = sealEvent(createdEvent, owner, ownerKey || (owner?.id === personId ? key : null));
      if ((stored.visibility === "private" || stored.visibility === "busy") && owner?.lock && owner.id !== personId) {
        throw new AgendaError("Ese cambio se queda en quien creó el momento.");
      }
      state.events.push(stored);
      created.createdId = stored.id;
    } else {
      const next = buildEvent(state, { ...data, _actor: personId }, ownerId, opened);
      if (data.scope === "series") next.exdates = opened.exdates || [];
      applyMyReminder(next, personId, data.myReminder);
      const stored = sealEvent(next, owner, owner?.id === personId ? key : null);
      if (existing) {
        const index = state.events.findIndex((event) => event.id === existing.id);
        state.events[index] = stored;
      } else state.events.push(stored);
      created.createdId = stored.id;
      if (stored.taskId) {
        const task = state.tasks.find((item) => item.id === stored.taskId);
        if (task) task.scheduledEventId = stored.id;
      }
    }
  } else if (op === "deleteEvent") {
    const existing = state.events.find((event) => event.id === data.id);
    if (!existing) return created;
    if ((existing.visibility === "private" || existing.visibility === "busy") && existing.ownerId !== personId) {
      throw new AgendaError("Ese momento no está en tu lado de la agenda.");
    }
    if (data.scope === "one" && existing.recurrence && isDateKey(data.instanceDate)) {
      existing.exdates = [...new Set([...(existing.exdates || []), data.instanceDate])];
      existing.updatedAt = new Date().toISOString();
    } else {
      state.events = state.events.filter((event) => event.id !== existing.id);
      for (const task of state.tasks) {
        if (task.scheduledEventId === existing.id) task.scheduledEventId = null;
      }
    }
  } else if (op === "addComment") {
    const event = state.events.find((item) => item.id === data.eventId);
    if (!event || event.visibility !== "shared" || event.sealed) throw new AgendaError("Este momento no admite una nota.");
    const text = clip(data.text, 500);
    if (!text) return created;
    event.comments = [...(event.comments || []), {
      id: uid(),
      authorId: personId,
      text,
      at: new Date().toISOString(),
    }].slice(-40);
    event.updatedAt = new Date().toISOString();
  } else if (op === "addTask" || op === "updateTask") {
    const existing = op === "updateTask" ? state.tasks.find((task) => task.id === data.id) : null;
    if (op === "updateTask" && !existing) throw new AgendaError("Esa tarea ya no está.");
    if (existing && existing.visibility === "private" && existing.ownerId !== personId) {
      throw new AgendaError("Esa tarea no está en tu lado.");
    }
    const ownerId = existing ? existing.ownerId : personId;
    const owner = personById(state, ownerId);
    let title = data.title != null ? clip(data.title, 140) : null;
    let notes = data.notes != null ? clip(data.notes, 2000) : null;
    if (existing?.sealed) {
      if (owner?.id !== personId || !key) throw new AgendaError("Hace falta tu código para cambiar esta tarea.", 423);
      const opened = openSeal(existing.sealed, key);
      if (title == null) title = opened.title || "";
      if (notes == null) notes = opened.notes || "";
    }
    const task = {
      id: existing?.id || uid(),
      title: title != null ? (title || "Tarea") : (existing?.title || "Tarea"),
      notes: notes != null ? notes : (existing?.notes || ""),
      files: Array.isArray(data.files) ? cleanFiles(data.files) : (existing?.files || []),
      done: Boolean(data.done != null ? data.done : existing?.done),
      due: isDateKey(data.due || "") ? data.due : (data.due === "" ? "" : (existing?.due || "")),
      autoDone: data.autoDone != null ? Boolean(data.autoDone) : Boolean(existing?.autoDone),
      doneDates: Array.isArray(data.doneDates) ? cleanDates(data.doneDates) : (existing?.doneDates || []),
      holdDates: Array.isArray(data.holdDates) ? cleanDates(data.holdDates) : (existing?.holdDates || []),
      ownerId,
      visibility: "shared",
      scheduledEventId: existing?.scheduledEventId || null,
      createdAt: existing?.createdAt || new Date().toISOString(),
      sealed: null,
    };
    if (existing) {
      const index = state.tasks.findIndex((item) => item.id === existing.id);
      state.tasks[index] = task;
    } else state.tasks.push(task);
    created.createdId = task.id;
  } else if (op === "deleteTask") {
    const existing = state.tasks.find((task) => task.id === data.id);
    if (!existing) return created;
    if (existing.visibility === "private" && existing.ownerId !== personId) return created;
    state.tasks = state.tasks.filter((task) => task.id !== data.id);
  } else if (op === "saveNote") {
    if (!personId) throw new AgendaError("Entra con tu nombre para escribir la nota.");
    if (!isDateKey(data.date || "")) throw new AgendaError("Falta el día.");
    const visibility = "shared";
    const text = clip(data.text, 2000);
    const index = state.notes.findIndex((note) => note.date === data.date && note.authorId === personId && note.visibility === visibility);
    if (!text) {
      if (index >= 0) state.notes.splice(index, 1);
      return created;
    }
    const note = {
      id: index >= 0 ? state.notes[index].id : uid(),
      date: data.date,
      authorId: personId,
      visibility,
      text,
      sealed: null,
      updatedAt: new Date().toISOString(),
    };
    if (index >= 0) state.notes[index] = note;
    else state.notes.push(note);
  } else if (op === "addNote") {
    if (!personId) throw new AgendaError("Entra con tu nombre para escribir la nota.");
    const text = clip(data.text, 280);
    if (!text) return created;
    if (state.notes.filter((note) => note.authorId === personId).length >= 40) throw new AgendaError("Hay demasiadas notas.");
    const note = {
      id: uid(),
      date: "",
      authorId: personId,
      visibility: "shared",
      text,
      sealed: null,
      updatedAt: new Date().toISOString(),
    };
    state.notes.push(note);
    created.createdId = note.id;
  } else if (op === "deleteNote") {
    if (!personId) return created;
    state.notes = state.notes.filter((note) => !(note.id === data.id && note.authorId === personId));
  } else if (op === "household") {
    const name = clip(data.name, 40);
    if (name) state.household.name = name;
  } else if (op === "access") {
    const next = String(data.nextCode || "").trim();
    if (!next || next.length < 8) throw new AgendaError("El código de la agenda necesita al menos 8 caracteres.");
    state.household.access = makeAccess(next);
  } else if (op === "importEvents") {
    const list = Array.isArray(data.events) ? data.events.slice(0, 400) : [];
    let imported = 0;
    for (const raw of list) {
      if (state.events.length >= 4000) break;
      try {
        const event = buildEvent(state, { ...raw, visibility: "shared" }, personId);
        state.events.push(sealEvent(event, person, key));
        imported += 1;
      } catch {
        /* una fila mala no tira el resto */
      }
    }
    created.imported = imported;
  } else if (op === "importData") {
    const dump = data.dump || {};
    if (data.mode === "replace") {
      state.events = [];
      state.tasks = [];
      state.notes = [];
    }
    for (const raw of Array.isArray(dump.events) ? dump.events.slice(0, 2000) : []) {
      if (data.mode !== "replace" && raw.id && state.events.some((event) => event.id === raw.id)) continue;
      const event = buildEvent(state, { ...raw, visibility: raw.visibility || "shared", _actor: personId }, personId);
      event.comments = [];
      const stored = sealEvent(event, person, key);
      state.events.push(stored);
    }
  } else {
    throw new AgendaError("No reconozco esa acción.");
  }
  return created;
}
