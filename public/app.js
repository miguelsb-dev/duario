import {
  MONTHS, WEEKDAYS_SHORT, addDays, addMonths, cap, daysBetween, formatTime, labelDay, minutesOf,
  mondayOf, monthGrid, parseKey, parseLocal, sameDay, toDateKey, toLocalISO,
} from "./dates.js";
import { conflicts, clipToDay, instancesInRange, intersectsDay, layoutTimed, myReminder } from "./model.js";
import { parseEventText } from "./parse.js";
import { rowsFromFile } from "./sheet.js";

const COLORS = ["wine", "yolk", "clay", "forest", "sea", "plum", "sand", "ink"];
const COLOR_NAMES = { wine: "vino", yolk: "yema", clay: "arcilla", forest: "bosque", sea: "mar", plum: "ciruela", sand: "arena", ink: "tinta" };
const THEMES = { pollo: "#F3E3A0", vampiro: "#10090B", "vintage-claro": "#E9D8BE", "vintage-oscuro": "#17140F", negro: "#0C0C0C" };
const THEME_NAMES = { pollo: "Amarillo", vampiro: "Rojo", "vintage-claro": "Claro", "vintage-oscuro": "Oscuro", negro: "Negro" };
const HOUR = 56;
const DAY_FROM = 0;
const DAY_TO = 24;
const PREF_KEY = "agenda-prefs";

const prefs = loadPrefs();
function isPinDate(date) {
  return typeof date === "string" && date.startsWith("2099-");
}
function nextPinDate() {
  const used = (state.notes || []).filter((note) => note.authorId === prefs.meId && isPinDate(note.date)).map((note) => note.date).sort();
  const last = used.at(-1);
  const start = last ? parseKey(last) : new Date(2098, 11, 31);
  const next = addDays(start, 1);
  if (next.getFullYear() !== 2099) return "";
  return toDateKey(next);
}
let state = null;
let info = null;
let mounted = false;
let suppressClick = false;
let drag = null;
let toastTimer = 0;
const ui = { cursor: new Date(), query: "", stale: false, editing: null, pendingFiles: [] };

const $ = (id) => document.getElementById(id);
function e(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}
function houseTitle(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return e(name || "");
  const last = parts.pop();
  return `${e(parts.join(" "))}<br>${e(last)}`;
}
function logoMark() {
  return `<button type="button" class="logo" data-act="cover" aria-label="Cerrar la agenda"></button>`;
}
function missedTasks() {
  const today = toDateKey(new Date());
  return state.tasks.filter((task) => !autoState(task).autoDone && !task.done && task.due && task.due < today);
}
function autoMap() {
  try { return JSON.parse(localStorage.getItem("agenda-auto") || "{}"); } catch { return {}; }
}
function rememberAuto(id, autoDone, doneDates = [], holdDates = []) {
  if (!id) return;
  const map = autoMap();
  if (!autoDone) delete map[id];
  else map[id] = { autoDone: true, doneDates, holdDates };
  localStorage.setItem("agenda-auto", JSON.stringify(map));
}
function autoState(task) {
  if (!task) return { autoDone: false, doneDates: [], holdDates: [] };
  if (task.autoDone != null || Array.isArray(task.doneDates)) {
    return { autoDone: Boolean(task.autoDone), doneDates: task.doneDates || [], holdDates: task.holdDates || [] };
  }
  const saved = autoMap()[task.id];
  if (!saved?.autoDone) return { autoDone: false, doneDates: [], holdDates: [] };
  return { autoDone: true, doneDates: saved.doneDates || [], holdDates: saved.holdDates || [] };
}
function entryDone(task, date) {
  if (!task) return false;
  const auto = autoState(task);
  if (auto.autoDone) return Boolean(date) && auto.doneDates.includes(date);
  return Boolean(task.done);
}
function endedAutoDates(task, now = new Date()) {
  const event = task.scheduledEventId ? state.events.find((item) => item.id === task.scheduledEventId) : null;
  if (!event) {
    if (!task.due) return [];
    return addDays(parseKey(task.due), 1) <= now ? [task.due] : [];
  }
  const origin = parseLocal(event.start) || addDays(now, -120);
  const from = origin < addDays(now, -120) ? addDays(now, -120) : origin;
  return instancesInRange([event], from, addDays(now, 1))
    .filter((inst) => inst.instEnd <= now)
    .map((inst) => inst.instanceDate);
}
function instanceEnd(task, date) {
  if (!date) return null;
  const event = task.scheduledEventId ? state.events.find((item) => item.id === task.scheduledEventId) : null;
  const day = parseKey(date);
  if (!event) return addDays(day, 1);
  const inst = instancesInRange([event], day, day).find((item) => item.instanceDate === date);
  return inst?.instEnd || addDays(day, 1);
}
async function settleAutoDone() {
  if (!state?.tasks || ui.settling) return false;
  ui.settling = true;
  let changed = false;
  try {
    const now = new Date();
    for (const task of [...state.tasks]) {
      const auto = autoState(task);
      if (!auto.autoDone || task.locked) continue;
      const done = new Set(auto.doneDates);
      const hold = new Set(auto.holdDates);
      let next = false;
      for (const date of endedAutoDates(task, now)) {
        if (hold.has(date) || done.has(date)) continue;
        done.add(date);
        next = true;
      }
      if (!next) continue;
      const doneDates = [...done];
      const holdDates = [...hold];
      await mutate("updateTask", { id: task.id, autoDone: true, doneDates, holdDates });
      rememberAuto(task.id, true, doneDates, holdDates);
      changed = true;
    }
  } finally {
    ui.settling = false;
  }
  return changed;
}
function countdownLine(start) {
  const key = String(start || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return "";
  const diff = daysBetween(new Date(), parseKey(key));
  if (diff < 0) return "";
  return diff === 0 ? "Es hoy" : diff === 1 ? "Falta 1 día" : `Faltan ${diff} días`;
}
function countdownText(start) {
  const line = countdownLine(start);
  return line ? `<p class="countdown">${line}</p>` : "";
}
function pencilSvg() {
  return `<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4l11-11-4-4L4 16v4z"/><path d="M13 7l4 4"/></svg>`;
}
function pencilButton(act, label, id) {
  return `<button type="button" class="pencil" data-act="${act}" ${id ? `data-id="${e(id)}"` : ""} aria-label="${label}">${pencilSvg()}</button>`;
}
function isMobile() { return window.matchMedia("(max-width: 860px)").matches; }
function view() { return ["month", "week", "day", "agenda", "tasks", "missed", "settings"].includes(prefs.view) ? prefs.view : "month"; }
function b64(value) {
  const bytes = new TextEncoder().encode(value);
  let bin = "";
  for (const byte of bytes) bin += String.fromCharCode(byte);
  return btoa(bin);
}
function loadPrefs() {
  const base = {
    theme: "pollo", meId: "", key: "", secrets: {}, hiddenCalendars: [],
    notify: false, quiet: true, quietStart: "23:00", quietEnd: "08:00", dayStart: 7, dayEnd: 22, view: "month",
  };
  try { return { ...base, ...JSON.parse(localStorage.getItem(PREF_KEY) || "{}"), secrets: { ...base.secrets, ...(JSON.parse(localStorage.getItem(PREF_KEY) || "{}").secrets || {}) } }; }
  catch { return base; }
}
function savePrefs() { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); }
function applyTheme(theme) {
  if (!THEMES[theme]) theme = "pollo";
  prefs.theme = theme;
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = THEMES[theme];
  document.querySelectorAll("[data-theme-pick]").forEach((button) => {
    button.setAttribute("aria-pressed", button.dataset.themePick === theme ? "true" : "false");
  });
  savePrefs();
  window.paintAgendaFavicon?.();
}
function themeField() {
  const papers = [
    ["pollo", "#F3E3A0", "-8deg"],
    ["vampiro", "#A11D38", "-3deg"],
    ["vintage-claro", "#E4CFA8", "2deg"],
    ["vintage-oscuro", "#8A6244", "7deg"],
    ["negro", "#C8C8C8", "-4deg"],
  ];
  const notes = papers.map(([id, color, tilt]) => `<button type="button" class="postit" style="--paper:${color};--tilt:${tilt}" data-act="theme" data-theme-pick="${id}" aria-label="${THEME_NAMES[id]}" aria-pressed="${prefs.theme === id ? "true" : "false"}"></button>`).join("");
  return `<div class="postits" role="group" aria-label="Tema">${notes}</div>`;
}
function ask(title) {
  return new Promise((resolve) => {
    if (ui.ask) ui.ask(false);
    ui.ask = resolve;
    const box = $("ask");
    box.innerHTML = `<div class="ask-card" role="dialog" aria-modal="true" aria-labelledby="ask-title">
      <h2 id="ask-title">${e(title)}</h2>
      <div class="ask-actions">
        <button type="button" class="btn ghost" data-act="ask-no">Cancelar</button>
        <button type="button" class="btn primary" data-act="ask-yes">Eliminar</button>
      </div>
    </div>`;
    box.hidden = false;
    box.querySelector("[data-act='ask-yes']")?.focus();
  });
}
function closeAsk(ok) {
  const resolve = ui.ask;
  ui.ask = null;
  const box = $("ask");
  if (box) {
    box.hidden = true;
    box.innerHTML = "";
  }
  resolve?.(Boolean(ok));
}
function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3400);
}
function show(id) {
  for (const name of ["boot", "welcome", "gate", "who", "app"]) $(name).hidden = name !== id;
}
function prepareGate(closed) {
  const title = $("gate-title");
  const lede = $("gate-lede");
  const label = $("gate-label");
  const code = $("gate-code");
  const submit = $("gate-form")?.querySelector("button[type=submit]");
  $("gate")?.classList.remove("opening");
  $("gate")?.classList.toggle("is-closed", Boolean(closed));
  if (title) title.textContent = closed && state?.household?.name ? state.household.name : "Código de la agenda.";
  if (lede) lede.textContent = closed ? "Está cerrada." : "El que se puso al empezar. Cada navegador lo recuerda.";
  if (label) label.hidden = Boolean(closed);
  if (code) {
    code.required = !closed;
    if (!closed) code.value = "";
  }
  if (submit) submit.textContent = closed ? "Abrir" : "Entrar";
}
function leaveApp(closed) {
  closeSheet();
  if (ui.ask) closeAsk(false);
  $("sidebar")?.classList.remove("open");
  const scrim = $("scrim");
  if (scrim) scrim.hidden = true;
  prepareGate(closed);
  document.title = "Duario";
  show("gate");
  if (!closed) $("gate-code")?.focus();
}
function openCover() {
  const coverId = ["welcome", "gate", "who"].find((id) => !$(id).hidden);
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!coverId || reduce) {
    show("app");
    return;
  }
  const flap = $(coverId);
  flap.classList.add("opening");
  $("app").hidden = false;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    flap.hidden = true;
    flap.classList.remove("opening");
  };
  flap.addEventListener("animationend", finish, { once: true });
  setTimeout(finish, 1100);
}
function authHeaders(json) {
  const headers = {};
  if (json) headers["content-type"] = "application/json";
  if (prefs.key) headers["x-agenda-key"] = b64(prefs.key);
  if (prefs.meId) headers["x-person-id"] = prefs.meId;
  const secret = prefs.secrets?.[prefs.meId];
  if (secret) headers["x-person-secret"] = b64(secret);
  return headers;
}
async function uploadFile(file) {
  const response = await fetch("/api/file", {
    method: "POST",
    body: file,
    headers: {
      ...authHeaders(false),
      "content-type": file.type || "application/octet-stream",
      "x-file-name": b64(file.name || "archivo"),
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "No he podido guardar el archivo.");
  return data;
}
async function request(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { ...authHeaders(Boolean(options.body)), ...(options.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || "No se ha podido completar.");
    error.status = response.status;
    error.payload = data;
    throw error;
  }
  return data;
}
async function mutate(op, data = {}) {
  try {
    const next = await request("/api/mutate", { method: "POST", body: JSON.stringify({ baseVersion: state.version, op, data }) });
    state = next;
    return next;
  } catch (error) {
    if (error.status === 409 && error.payload?.version) state = error.payload;
    throw error;
  }
}
function me() { return state?.people?.find((person) => person.id === prefs.meId) || null; }
function calendarOf(id) { return state.calendars.find((calendar) => calendar.id === id) || state.calendars[0]; }
function sharedCalendar() { return state.calendars.find((calendar) => calendar.kind === "shared") || state.calendars[0]; }
function localEvents() {
  return state.events;
}
function dayTasks(day) {
  const key = toDateKey(day);
  const live = new Set(localEvents().map((event) => event.id));
  return state.tasks.filter((task) => task.due === key && !task.done && !(task.scheduledEventId && live.has(task.scheduledEventId)));
}
function taskChip(task, className = "chip") {
  const color = sharedCalendar()?.color || "wine";
  const done = entryDone(task, task.due || "");
  return `<span class="${className}${done ? " done" : ""}" data-act="schedule-task" data-id="${e(task.id)}" data-color="${e(color)}"><span>${e(task.title)}</span></span>`;
}
function dayInstances(day) {
  return instancesInRange(localEvents(), addDays(day, -1), addDays(day, 1))
    .filter((inst) => intersectsDay(inst, day))
    .sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.instStart - b.instStart);
}
function personName(id) { return state.people.find((person) => person.id === id)?.name || "Alguien"; }
function isField(node) {
  if (!node) return false;
  return ["INPUT", "TEXTAREA", "SELECT"].includes(node.tagName) || node.isContentEditable;
}
function isTyping() {
  return isField(document.activeElement);
}

function eventButton(inst, className, extra = "") {
  const calendar = calendarOf(inst.calendarId);
  const drag = !inst.allDay && !inst.recurrence && !inst.masked && !inst.locked ? "1" : "0";
  const time = inst.allDay ? "Día" : formatTime(inst.sourceStart || inst.instStart);
  const startAt = inst.sourceStart || inst.instStart;
  const endAt = inst.sourceEnd || inst.instEnd;
  return `<button type="button" class="${className}${inst.masked ? " masked" : ""}" data-act="open-event" data-id="${e(inst.masterId)}" data-instance="${e(inst.instanceDate)}" data-drag="${drag}" data-start="${e(toLocalISO(startAt))}" data-end="${e(toLocalISO(endAt))}" data-color="${e(calendar?.color || "wine")}" ${extra}>
    <span class="when">${e(time)}</span> <strong>${e(inst.locked ? "Bloqueado" : inst.title)}</strong>
  </button>`;
}

function dayCard(day) {
  const label = labelDay(day);
  return `<section class="side-block">
    ${label.short !== label.full ? `<p class="kicker">${e(label.short)}</p>` : ""}
    <h2>${e(label.full)}</h2>
  </section>`;
}

function taskFiles(task) {
  if (!task.files?.length) return "";
  return `<span class="task-files">${task.files.map((file) => {
    const href = `/api/file/${e(file.id)}`;
    if (String(file.type || "").startsWith("image/")) return `<a href="${href}" target="_blank" rel="noopener"><img src="${href}" alt="${e(file.name)}"></a>`;
    return `<a href="${href}" target="_blank" rel="noopener">${e(file.name)}</a>`;
  }).join("")}</span>`;
}
function taskOf(eventId, taskId) {
  return state.tasks.find((task) => task.id === taskId) || state.tasks.find((task) => task.scheduledEventId === eventId) || null;
}
function dayEntries(day) {
  const key = toDateKey(day);
  const covered = new Set();
  const rows = [];
  for (const inst of dayInstances(day)) {
    const task = taskOf(inst.masterId, inst.taskId);
    for (const item of state.tasks) {
      if (item.id === inst.taskId || item.scheduledEventId === inst.masterId) covered.add(item.id);
    }
    rows.push({
      title: inst.locked ? "Bloqueado" : inst.title,
      done: entryDone(task, inst.instanceDate),
      locked: Boolean(inst.locked || task?.locked),
      taskId: task?.id || "",
      eventId: inst.masterId,
      instanceDate: inst.instanceDate,
      files: task?.files?.length ? task.files : (inst.files || []),
    });
  }
  for (const task of state.tasks) {
    if (task.due !== key || covered.has(task.id)) continue;
    rows.push({
      title: task.locked ? "Tarea cerrada" : task.title,
      done: entryDone(task, task.due || ""),
      locked: Boolean(task.locked),
      taskId: task.id,
      eventId: task.scheduledEventId || "",
      instanceDate: task.due || "",
      files: task.files || [],
    });
  }
  return rows;
}
function entryRow(entry) {
  const name = entry.taskId
    ? `data-act="edit-task" data-id="${e(entry.taskId)}"`
    : `data-act="view-event" data-id="${e(entry.eventId)}" data-instance="${e(entry.instanceDate)}"`;
  const pencil = entry.locked ? "" : (entry.taskId
    ? pencilButton("edit-task-full", "Editar", entry.taskId)
    : `<button type="button" class="pencil" data-act="edit-event" data-id="${e(entry.eventId)}" data-instance="${e(entry.instanceDate)}" aria-label="Editar">${pencilSvg()}</button>`);
  const check = entry.taskId
    ? `<input type="checkbox" data-act="toggle-task" data-id="${e(entry.taskId)}" data-instance="${e(entry.instanceDate)}" ${entry.done ? "checked" : ""}>`
    : `<input type="checkbox" data-act="toggle-event" data-id="${e(entry.eventId)}" data-instance="${e(entry.instanceDate)}">`;
  return `<div class="task ${entry.done ? "done" : ""}">
    ${check}
    <div class="task-body">
      <button type="button" class="task-name" ${name}>${e(entry.title)}</button>
      ${taskFiles({ files: entry.files })}
    </div>
    ${pencil}
    <button type="button" class="check" data-act="delete-entry" data-task="${e(entry.taskId)}" data-event="${e(entry.eventId)}" data-instance="${e(entry.instanceDate)}" aria-label="Borrar">×</button>
  </div>`;
}
function taskRow(task) {
  return entryRow({
    title: task.locked ? "Tarea cerrada" : task.title,
    done: entryDone(task, task.due || ""),
    locked: Boolean(task.locked),
    taskId: task.id,
    eventId: task.scheduledEventId || "",
    instanceDate: task.due || "",
    files: task.files || [],
  });
}

function mobileDayPanel(day) {
  const label = labelDay(day);
  const rows = dayEntries(day).map(entryRow).join("");
  return `<section class="side-block month-day">
    <div class="tasks-head"><h2>${e(label.full)}</h2><button type="button" class="today-link" data-act="view" data-view="missed">no hechas${missedTasks().length ? ` · ${missedTasks().length}` : ""}</button></div>
    ${rows}
  </section>`;
}
function myNotes() {
  const mine = state.notes.filter((note) => note.authorId === prefs.meId && note.text && note.date);
  const pins = mine.filter((note) => isPinDate(note.date)).sort((a, b) => a.date.localeCompare(b.date));
  const dated = mine.filter((note) => !isPinDate(note.date));
  return [...pins, ...dated].map((note) => ({ id: note.id, date: note.date, text: note.text }));
}
function bookSvg() {
  return `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="M12 6.5C10.2 5.3 8 4.8 5.8 4.7H4v13.1h2.2c2 .1 3.9.7 5.8 1.8"/><path d="M12 6.5c1.8-1.2 4-1.7 6.2-1.8H20v13.1h-2.2c-2 .1-3.9.7-5.8 1.8"/><path d="M12 6.5v13.1"/></svg>`;
}
function paintNoteBadge() {
  const button = document.querySelector(".note-btn");
  if (!button) return;
  const count = myNotes().length;
  button.setAttribute("aria-label", count ? `Notas, ${count} pendientes` : "Notas");
  let badge = button.querySelector(".note-badge");
  if (!count) { badge?.remove(); return; }
  if (!badge) {
    badge = document.createElement("span");
    badge.className = "note-badge";
    button.appendChild(badge);
  }
  badge.textContent = String(count);
}
function noteLine(note) {
  return `<li class="book-note"><textarea class="remind-text" data-pin="${e(note.date)}" maxlength="280" rows="1" enterkeyhint="done" aria-label="Editar nota">${e(note.text)}</textarea><button type="button" class="check" data-act="delete-note" data-date="${e(note.date)}" aria-label="Quitar nota">×</button></li>`;
}
function openNotes() {
  const per = 8;
  const notes = myNotes();
  const spreads = Math.max(1, Math.ceil(notes.length / (per * 2)));
  ui.bookSpread = Math.min(ui.bookSpread || 0, spreads - 1);
  const start = ui.bookSpread * per * 2;
  const left = notes.slice(start, start + per).map(noteLine).join("");
  const right = notes.slice(start + per, start + per * 2).map(noteLine).join("");
  const more = start + per * 2 < notes.length;
  const back = ui.bookSpread > 0;
  const sheet = $("sheet");
  sheet.classList.add("book-open");
  sheet.innerHTML = `<div class="sheet book-spread" role="dialog" aria-modal="true" aria-label="Notas">
    <button type="button" class="book-close" data-act="close-sheet" aria-label="Cerrar">×</button>
    <div class="spread">
      <div class="page page-left"><ul class="book-notes">${left}</ul></div>
      <div class="page page-right"><ul class="book-notes">${right}</ul></div>
      ${back ? `<button type="button" class="page-curl page-curl-back" data-dir="back" aria-label="Página anterior"></button>` : ""}
      ${more ? `<button type="button" class="page-curl" data-dir="next" aria-label="Pasar página"></button>` : ""}
    </div>
    <form id="note-form" class="book-add">
      <input name="text" maxlength="280" placeholder="Escribe una nota" autocomplete="off">
      <button class="btn primary" type="submit">Apuntar</button>
    </form>
  </div>`;
  sheet.hidden = false;
  document.body.classList.add("sheet-open");
  sheet.querySelectorAll(".remind-text").forEach(growNote);
  armPageCurl();
  paintNoteBadge();
}
function armPageCurl() {
  document.querySelectorAll(".page-curl").forEach((curl) => {
    curl.addEventListener("pointerdown", (event) => {
      if (ui.bookTurning) return;
      event.preventDefault();
      event.stopPropagation();
      ui.bookDrag = { x: event.clientX, y: event.clientY, peel: 58, curl, dir: curl.dataset.dir === "back" ? -1 : 1, moved: 0 };
      curl.setPointerCapture(event.pointerId);
    });
    curl.addEventListener("pointermove", (event) => {
      const drag = ui.bookDrag;
      if (!drag || drag.curl !== curl) return;
      const dx = drag.dir > 0 ? drag.x - event.clientX : event.clientX - drag.x;
      const dy = drag.y - event.clientY;
      drag.moved = Math.hypot(event.clientX - drag.x, event.clientY - drag.y);
      drag.peel = Math.max(58, Math.min(180, 58 + Math.max(dx, 0) + Math.max(dy, 0)));
      curl.style.width = `${drag.peel}px`;
      curl.style.height = `${drag.peel}px`;
    });
    curl.addEventListener("pointerup", () => finishPageCurl(false));
    curl.addEventListener("pointercancel", () => finishPageCurl(true));
  });
}
function finishPageCurl(cancel) {
  const drag = ui.bookDrag;
  if (!drag) return;
  ui.bookDrag = null;
  drag.curl.style.width = "";
  drag.curl.style.height = "";
  if (!cancel && (drag.moved < 14 || drag.peel > 112)) turnBook(drag.dir);
}
function turnBook(dir) {
  if (ui.bookTurning) return;
  const spread = document.querySelector(".spread");
  ui.bookTurning = true;
  spread?.classList.add(dir < 0 ? "turn-back" : "turn-next");
  setTimeout(() => {
    ui.bookSpread = Math.max(0, (ui.bookSpread || 0) + dir);
    ui.bookTurning = false;
    openNotes();
  }, 460);
}
function growNote(area) {
  area.style.height = "auto";
  area.style.height = `${area.scrollHeight}px`;
}
async function unstickNotes() {
  const glued = "Entradas Salón Manga McDonald's Pokémon Sushi";
  const pin = state.notes.find((note) => note.authorId === prefs.meId && note.date === "2099-01-01" && note.text === glued);
  if (!pin) return;
  const parts = ["Entradas Salón Manga", "McDonald's", "Pokémon", "Sushi"];
  await mutate("saveNote", { date: "2099-01-01", text: parts[0], visibility: "shared" });
  for (let index = 1; index < parts.length; index += 1) {
    await mutate("saveNote", { date: toDateKey(new Date(2099, 0, 1 + index)), text: parts[index], visibility: "shared" });
  }
}
function dayTasksSection(day) {
  const rows = dayEntries(day).map(entryRow).join("");
  return `<section class="side-block month-day">
    <div class="tasks-head"><h2>${e(labelDay(day).full)}</h2><button type="button" class="today-link" data-act="view" data-view="missed">no hechas${missedTasks().length ? ` · ${missedTasks().length}` : ""}</button></div>
    <button type="button" class="btn ghost" data-act="add-task-day" data-date="${toDateKey(day)}">Crear tarea</button>
    ${rows || `<p class="meta">Nada este día.</p>`}
  </section>`;
}

function renderSidebar() {
  $("sidebar").innerHTML = `
    ${dayCard(ui.cursor)}
    ${dayTasksSection(ui.cursor)}
    <div class="side-themes">${themeField()}</div>`;
}

function fillChrome() {
  $("month-title").textContent = MONTHS[ui.cursor.getMonth()];
  $("year-title").textContent = String(ui.cursor.getFullYear());
  const current = view();
  document.querySelectorAll("[data-view-btn]").forEach((button) => {
    button.setAttribute("aria-pressed", button.dataset.view === current ? "true" : "false");
  });
  const house = document.querySelector(".brand h1");
  if (house) house.innerHTML = houseTitle(state.household.name || "");
  const create = document.querySelector(".create-day");
  if (create) create.dataset.date = toDateKey(ui.cursor);
  const arrows = document.querySelector(".nav-arrows");
  if (arrows) arrows.hidden = current === "settings";
  paintNoteBadge();
}

function renderMonth() {
  const cells = monthGrid(ui.cursor.getFullYear(), ui.cursor.getMonth());
  const instances = instancesInRange(localEvents(), cells[0], cells[41]);
  const head = WEEKDAYS_SHORT.map((name) => `<div class="dow">${name}</div>`).join("");
  const body = cells.map((day) => {
    const key = toDateKey(day);
    const marks = [
      ...instances.filter((inst) => intersectsDay(inst, day)).map((inst) => {
        const task = taskOf(inst.masterId, inst.taskId);
        const done = entryDone(task, inst.instanceDate || key);
        return `<span class="chip${done ? " done" : ""}${inst.masked ? " masked" : ""}" data-act="open-event" data-id="${e(inst.masterId)}" data-instance="${e(inst.instanceDate)}" data-color="${e(calendarOf(inst.calendarId)?.color || "wine")}"><span>${e(inst.locked ? "Bloqueado" : inst.title)}</span></span>`;
      }),
      ...state.tasks.filter((task) => task.due === key && !(task.scheduledEventId && localEvents().some((event) => event.id === task.scheduledEventId))).map((task) => taskChip(task)),
    ];
    const list = marks.slice(0, isMobile() ? 2 : 3);
    const extra = marks.length - list.length;
    const classes = ["cell", day.getMonth() === ui.cursor.getMonth() ? "" : "is-out", sameDay(day, new Date()) ? "is-today" : "", sameDay(day, ui.cursor) ? "is-selected" : ""].filter(Boolean).join(" ");
    return `<div class="cell-wrap"><div class="${classes}" data-act="select-day" data-date="${key}">
      <span class="num">${day.getDate()}</span>
      ${list.join("")}
      ${extra > 0 ? `<span class="more">+${extra}</span>` : ""}
    </div>${dayPlus(day)}</div>`;
  }).join("");
  const day = isMobile() ? mobileDayPanel(ui.cursor) : "";
  const enter = ui.monthEnter === "next" ? " enter-next" : ui.monthEnter === "prev" ? " enter-prev" : "";
  return `${day}<div class="month-stage${enter}"><div class="month">${head}${body}</div></div>`;
}

function dayPlus(day) {
  return `<button type="button" class="day-add" data-act="add-task-day" data-date="${toDateKey(day)}" aria-label="Añadir tarea">+</button>`;
}

function hoursHeight() { return (DAY_TO - DAY_FROM) * HOUR; }
function nowTop(date = new Date()) {
  const minutes = date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;
  return ((minutes - DAY_FROM * 60) / 60) * HOUR;
}

function renderTimeline(days) {
  const start = days[0];
  const end = days[days.length - 1];
  const instances = instancesInRange(localEvents(), addDays(start, -1), addDays(end, 1));
  const head = `<div class="hours-spacer"></div>${days.map((day) => `<div class="head-wrap"><button type="button" class="head-day ${sameDay(day, new Date()) ? "is-today" : ""}" data-act="select-day" data-date="${toDateKey(day)}"><span>${WEEKDAYS_SHORT[(day.getDay() + 6) % 7]}</span><strong>${day.getDate()}</strong></button>${dayPlus(day)}</div>`).join("")}`;
  const labels = Array.from({ length: DAY_TO - DAY_FROM }, (_, index) => `<div class="hour">${String(DAY_FROM + index).padStart(2, "0")}:00</div>`).join("");
  const columns = days.map((day) => {
    const spans = [
      ...instances.filter((inst) => inst.allDay && intersectsDay(inst, day)),
      ...dayTasks(day),
    ];
    const spanBlocks = spans.map((item, index) => {
      const width = 100 / spans.length;
      const style = `style="top:6px;height:${hoursHeight() - 12}px;left:calc(${index * width}% + 4px);width:calc(${width}% - 8px)"`;
      if (item.masterId) return eventButton(item, "block span-day", style);
      const color = sharedCalendar()?.color || "wine";
      return `<button type="button" class="block span-day" data-act="schedule-task" data-id="${e(item.id)}" data-color="${e(color)}" ${style}><strong>${e(item.title)}</strong></button>`;
    }).join("");
    const timed = instances.filter((inst) => !inst.allDay && intersectsDay(inst, day)).map((inst) => ({
      ...clipToDay(inst, day),
      sourceStart: inst.instStart,
      sourceEnd: inst.instEnd,
    }));
    const placed = layoutTimed(timed);
    const blocks = placed.map(({ ev, col, cols }) => {
      const viewStart = DAY_FROM * 60;
      const viewEnd = DAY_TO * 60;
      const begin = Math.max(minutesOf(ev.instStart), viewStart);
      const finish = Math.min(minutesOf(ev.instEnd) || viewEnd, viewEnd);
      if (finish <= begin) return "";
      const top = ((begin - viewStart) / 60) * HOUR;
      const height = Math.max(22, ((finish - begin) / 60) * HOUR);
      const width = 100 / cols;
      return eventButton(ev, "block", `style="top:${top + 2}px;min-height:${Math.max(20, height - 4)}px;left:calc(${col * width}% + 4px);width:calc(${width}% - 10px)"`);
    }).join("");
    const line = sameDay(day, new Date()) && nowTop() >= 0 && nowTop() <= hoursHeight() ? `<div class="now-line" style="top:${nowTop()}px;--tick-delay:-${Date.now() % 1000}ms"></div>` : "";
    const lanes = Math.max(1, spans.length, placed.reduce((max, item) => Math.max(max, item.cols), 0));
    return { lanes, html: `<div class="day-col" data-day-col="${toDateKey(day)}" style="height:${hoursHeight()}px">${spanBlocks}${line}${blocks}</div>` };
  });
  const laneCounts = columns.map((column) => column.lanes);
  const extra = laneCounts.reduce((sum, count) => sum + Math.max(0, count - 1), 0);
  const laneSum = extra ? laneCounts.reduce((sum, count) => sum + count, 0) : 0;
  const cols = extra ? laneCounts.map((count) => `minmax(calc(var(--lane) * ${count}), ${count}fr)`).join(" ") : "";
  const style = `--days:${days.length};--span:${DAY_TO - DAY_FROM};--lane-sum:${laneSum};${cols ? `--cols:${cols};` : ""}`;
  return `<div class="week-scroll"><div class="week-inner" style="${style}">
    <div class="week-head-clip"><div class="week-head">${head}</div></div>
    <div class="timegrid"><div class="hours">${labels}</div>${columns.map((column) => column.html).join("")}</div>
  </div></div>`;
}

function renderAgenda() {
  const start = startOfDaySafe(ui.cursor);
  const groups = [];
  for (let i = 0; i < 45; i += 1) {
    const day = addDays(start, i);
    const items = dayInstances(day);
    const tasks = dayTasks(day);
    if (!items.length && !tasks.length) continue;
    groups.push(`<section class="agenda-day"><h2>${e(labelDay(day).full)}</h2><div class="agenda">${items.map((inst) => eventButton(inst, "row-event")).join("")}${tasks.map((task) => taskChip(task, "row-event")).join("")}</div></section>`);
  }
  return groups.length ? `<div class="agenda-days">${groups.join("")}</div>` : `<p class="lede">Los próximos días están en blanco.</p>`;
}
function startOfDaySafe(date) { return new Date(date.getFullYear(), date.getMonth(), date.getDate()); }

function renderSearch() {
  const q = ui.query.trim().toLowerCase();
  const hits = instancesInRange(localEvents(), addDays(new Date(), -60), addDays(new Date(), 365))
    .filter((inst) => `${inst.title} ${inst.location || ""} ${inst.notes || ""}`.toLowerCase().includes(q))
    .slice(0, 40);
  if (!hits.length) return `<p class="lede">Nada con “${e(ui.query.trim())}”.</p>`;
  return `<div class="hits">${hits.map((inst) => eventButton(inst, "row-event")).join("")}</div>`;
}

function renderTasks() {
  const open = state.tasks.filter((task) => !task.done && !missedTasks().some((item) => item.id === task.id));
  const done = state.tasks.filter((task) => task.done);
  return `<section class="settings"><h2>Tareas</h2>
    ${open.map(taskRow).join("")}
    ${done.length ? `<h2>Hechas</h2>${done.map(taskRow).join("")}` : ""}
  </section>`;
}
function renderMissed() {
  const missed = missedTasks();
  return `<section class="book"><h2>No hechas</h2><div class="book-page">${missed.map(taskRow).join("")}</div></section>`;
}

function colorDots(targetId, selected) {
  return `<div class="colors">${COLORS.map((color) => `<button type="button" class="dot" data-act="set-color" data-for="${targetId}" data-color="${color}" data-color-name="${color}" aria-pressed="${color === selected ? "true" : "false"}" aria-label="${COLOR_NAMES[color]}"></button>`).join("")}</div>`;
}

function renderSettings() {
  const person = me();
  return `<section class="settings">
    <div class="settings-col">
      <form id="me-form" class="stack"><h2>Tú</h2>
        <label>Nombre <input name="name" maxlength="32" value="${e(person?.name || "")}"></label>
        <input type="hidden" id="me-color" value="${e(person?.color || "yolk")}">
        ${colorDots("me-color", person?.color || "yolk")}
        <button class="btn primary" type="submit">Guardar mi ficha</button>
      </form>
      <div class="stack"><h2>Avisos</h2>
        <p class="meta">Solo suena lo que pidas dentro de cada tarea. El aviso se queda en este navegador.</p>
        <label class="checkline"><input id="notify" type="checkbox" ${prefs.notify ? "checked" : ""}> Avisos en este navegador</label>
        <label class="checkline"><input id="quiet" type="checkbox" ${prefs.quiet ? "checked" : ""}> Silencio de noche</label>
        <div class="grid-2">
          <label>Desde <input id="quiet-start" type="time" value="${e(prefs.quietStart)}"></label>
          <label>Hasta <input id="quiet-end" type="time" value="${e(prefs.quietEnd)}"></label>
        </div>
      </div>
    </div>
    <div class="settings-col">
      <div class="stack"><h2>Entrar como</h2>
        <div class="chip-row">${state.people.map((item) => `<button type="button" class="btn ghost" data-act="become" data-id="${e(item.id)}">${e(item.name)}</button>`).join("")}</div>
      </div>
      <form id="access-form" class="stack">
        <label>Código de la agenda <input name="nextCode" required minlength="8" maxlength="64" autocomplete="off" placeholder="Mínimo 8 caracteres"></label>
        <p class="meta">Mínimo 8 caracteres. Mejor una frase o mezcla larga.</p>
        <button class="btn ghost" type="submit">Guardar código</button>
      </form>
      <div class="stack"><h2>Importar horario</h2>
        <p class="meta">Una fila por turno, como la tabla: día, fecha, inicio y fin. La fecha puede ser 12-nov o 12/11/2026. OFF no entra. Si no hay título, se llama Trabajo.</p>
        <div class="task-actions">
          <button type="button" class="btn ghost" data-act="sheet-template">Plantilla</button>
          <button type="button" class="btn ghost" data-act="sheet-import">Elegir hoja</button>
        </div>
      </div>
    </div>
    <div class="stack settings-session">
      <h2>Sesión</h2>
      <p class="meta">Olvida el código en este navegador.</p>
      <button type="button" class="btn ghost" data-act="logout">Salir</button>
    </div>
  </section>`;
}

function renderCanvas(options = {}) {
  const canvas = $("canvas");
  const previous = canvas.querySelector(".timegrid")?.scrollTop;
  const previousLeft = canvas.querySelector(".timegrid")?.scrollLeft;
  let html = "";
  if (ui.query.trim()) html = renderSearch();
  else if (view() === "month") html = renderMonth();
  else if (view() === "week") html = renderTimeline(Array.from({ length: 7 }, (_, index) => addDays(mondayOf(ui.cursor), index)));
  else if (view() === "day") {
    html = isMobile()
      ? `<div class="day-layout"><div>${renderTimeline([startOfDaySafe(ui.cursor)])}</div><aside>${mobileDayPanel(ui.cursor)}</aside></div>`
      : renderTimeline([startOfDaySafe(ui.cursor)]);
  } else if (view() === "agenda") html = renderAgenda();
  else if (view() === "tasks") html = renderTasks();
  else if (view() === "missed") html = renderMissed();
  else html = renderSettings();
  canvas.innerHTML = html;
  const grid = canvas.querySelector(".timegrid");
  if (!grid) return;
  const key = `${view()}|${toDateKey(mondayOf(ui.cursor))}`;
  const headClip = canvas.querySelector(".week-head-clip");
  const alignWeek = (left) => {
    grid.scrollLeft = left;
    if (headClip) headClip.scrollLeft = left;
  };
  if (options.keepScroll && previous != null && ui.scrollKey === key) {
    grid.scrollTop = previous;
    if (previousLeft != null) alignWeek(previousLeft);
  } else {
    const hour = sameDay(ui.cursor, new Date()) ? Math.max(DAY_FROM, new Date().getHours() - 1) : 8;
    grid.scrollTop = Math.max(0, (hour - DAY_FROM) * HOUR);
    const today = canvas.querySelector(".head-day.is-today");
    if (headClip && today && Number(canvas.querySelector(".week-inner")?.style.getPropertyValue("--lane-sum") || 0) > 0) {
      const viewBox = headClip.getBoundingClientRect();
      const box = today.getBoundingClientRect();
      const gutter = headClip.querySelector(".hours-spacer")?.getBoundingClientRect().width || 0;
      if (box.left < viewBox.left + gutter || box.right > viewBox.right) alignWeek(Math.max(0, headClip.scrollLeft + box.left - viewBox.left - gutter - 8));
    }
  }
  if (headClip) {
    const sync = (from, to) => { if (to.scrollLeft !== from.scrollLeft) to.scrollLeft = from.scrollLeft; };
    grid.addEventListener("scroll", () => sync(grid, headClip), { passive: true });
    headClip.addEventListener("scroll", () => sync(headClip, grid), { passive: true });
  }
  ui.scrollKey = key;
}

function paint(options = {}) {
  if (!state?.me || $("app").hidden) return;
  fillChrome();
  const active = document.activeElement;
  const sidebar = $("sidebar");
  const canvas = $("canvas");
  const sheet = $("sheet");
  const inSidebar = isField(active) && sidebar.contains(active);
  const inCanvas = isField(active) && canvas.contains(active);
  const inSheet = isField(active) && sheet.contains(active);
  if (!inSidebar) renderSidebar();
  if (!inCanvas && !inSheet) renderCanvas(options);
  ui.stale = inSidebar || inCanvas || inSheet;
  applyTheme(prefs.theme);
}

function shiftCursor(dir) {
  if (view() === "month") { turnMonth(dir); return; }
  if (view() === "week") {
    ui.cursor = addDays(mondayOf(ui.cursor), dir * 7);
    paint();
    return;
  }
  if (view() === "agenda") ui.cursor = addDays(ui.cursor, dir * 7);
  else ui.cursor = addDays(ui.cursor, dir);
  paint();
}

function weekScrollers() {
  const canvas = $("canvas");
  return {
    grid: canvas?.querySelector(".timegrid") || null,
    head: canvas?.querySelector(".week-head-clip") || null,
  };
}

function alignWeekScroll(left, top) {
  const { grid, head } = weekScrollers();
  if (!grid) return;
  grid.scrollLeft = left;
  if (top != null) grid.scrollTop = top;
  if (head) head.scrollLeft = left;
}

function weekDayScrollMarks(grid) {
  const gutter = grid.querySelector(".hours")?.offsetWidth || 0;
  return [...grid.querySelectorAll(".day-col")].map((col) => Math.max(0, col.offsetLeft - gutter));
}

function snapWeekScroll(grid) {
  const marks = weekDayScrollMarks(grid);
  if (!marks.length) return grid.scrollLeft;
  let best = marks[0];
  let dist = Infinity;
  for (const mark of marks) {
    const gap = Math.abs(mark - grid.scrollLeft);
    if (gap < dist) { dist = gap; best = mark; }
  }
  return best;
}

function armWeekDrag() {
  const canvas = $("canvas");
  if (!canvas || canvas.dataset.weekDrag === "1") return;
  canvas.dataset.weekDrag = "1";
  let pan = null;

  canvas.addEventListener("pointerdown", (event) => {
    if (view() !== "week") return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    if ($("sheet") && !$("sheet").hidden) return;
    if (event.target.closest("[data-drag='1'], input, textarea, select, .page-curl")) return;
    const zone = event.target.closest(".timegrid, .week-head-clip");
    if (!zone) return;
    const { grid } = weekScrollers();
    if (!grid || grid.scrollWidth <= grid.clientWidth + 4) return;
    pan = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: grid.scrollLeft,
      top: grid.scrollTop,
      fromHead: zone.classList.contains("week-head-clip"),
      axis: null,
      moved: false,
      zone,
    };
  });

  canvas.addEventListener("pointermove", (event) => {
    if (!pan || event.pointerId !== pan.id) return;
    const dx = event.clientX - pan.x;
    const dy = event.clientY - pan.y;
    if (!pan.axis) {
      if (Math.hypot(dx, dy) < 8) return;
      if (pan.fromHead) pan.axis = "x";
      else pan.axis = Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
      if (pan.axis === "y") {
        pan = null;
        return;
      }
      pan.moved = true;
      try { pan.zone.setPointerCapture(event.pointerId); } catch { /* ignore */ }
      canvas.classList.add("is-week-panning");
    }
    alignWeekScroll(Math.max(0, pan.left - dx), pan.fromHead ? null : pan.top);
    event.preventDefault();
  }, { passive: false });

  const endPan = (event) => {
    if (!pan || (event && event.pointerId !== pan.id)) return;
    const { grid } = weekScrollers();
    const moved = pan.moved;
    pan = null;
    canvas.classList.remove("is-week-panning");
    if (!grid || !moved) return;
    const left = snapWeekScroll(grid);
    grid.style.scrollBehavior = "smooth";
    alignWeekScroll(left);
    setTimeout(() => { if (grid.isConnected) grid.style.scrollBehavior = ""; }, 280);
    suppressClick = true;
  };
  canvas.addEventListener("pointerup", endPan);
  canvas.addEventListener("pointercancel", endPan);
}
function applyMonth(dir) {
  const day = ui.cursor.getDate();
  const next = addMonths(ui.cursor, dir);
  const last = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
  ui.cursor = new Date(next.getFullYear(), next.getMonth(), Math.min(day, last));
  paint();
}
function turnMonth(dir) {
  const page = document.querySelector(".month-stage .month");
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!page || reduce || ui.monthTurning) { applyMonth(dir); return; }
  ui.monthTurning = true;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    ui.monthEnter = dir > 0 ? "next" : "prev";
    ui.monthTurning = false;
    applyMonth(dir);
    setTimeout(() => {
      ui.monthEnter = "";
      document.querySelector(".month-stage")?.classList.remove("enter-next", "enter-prev");
    }, 460);
  };
  page.style.transition = "transform .4s ease";
  page.style.transformOrigin = dir > 0 ? "left center" : "right center";
  page.style.transform = dir > 0 ? "translateX(-105%) rotateY(-18deg)" : "translateX(105%) rotateY(18deg)";
  page.addEventListener("transitionend", finish, { once: true });
  setTimeout(finish, 480);
}
function armSwipe() {
  const main = document.querySelector(".main");
  if (!main) return;
  let swipe = null;
  main.addEventListener("pointerdown", (event) => {
    if (!isMobile() || event.pointerType === "mouse") return;
    if (!$("sheet").hidden || ($("ask") && !$("ask").hidden)) return;
    if (event.target.closest("input, textarea, select, .page-curl")) return;
    if (!event.target.closest(".month")) return;
    swipe = { x: event.clientX, y: event.clientY, edge: event.clientX < 28, captured: false };
  });
  main.addEventListener("pointermove", (event) => {
    if (!swipe || swipe.captured) return;
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    if (Math.abs(dx) < 12 && Math.abs(dy) < 12) return;
    if (Math.abs(dx) < Math.abs(dy)) { swipe = null; return; }
    swipe.captured = true;
    const page = document.querySelector(".month-stage .month");
    const width = page?.getBoundingClientRect().width || 1;
    const shift = Math.max(-width, Math.min(width, dx));
    if (page) {
      page.style.transition = "none";
      page.style.transformOrigin = dx < 0 ? "left center" : "right center";
      page.style.transform = `translateX(${shift}px) rotateY(${shift / width * -14}deg)`;
    }
    main.setPointerCapture(event.pointerId);
  });
  main.addEventListener("pointerup", (event) => {
    if (!swipe) return;
    const dx = event.clientX - swipe.x;
    const dy = event.clientY - swipe.y;
    const fromMonth = true;
    const edge = swipe.edge;
    swipe = null;
    if (edge || Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.4) {
      const page = document.querySelector(".month-stage .month");
      if (page) {
        page.style.transition = "transform .25s ease";
        page.style.transform = "";
      }
      return;
    }
    const dir = dx < 0 ? 1 : -1;
    if (fromMonth) {
      suppressClick = true;
      turnMonth(dir);
    }
  });
  main.addEventListener("pointercancel", () => { swipe = null; });
}

function mount() {
  $("top").innerHTML = `
    <div class="brand">${logoMark()}<div class="brand-name"><h1>${houseTitle(state.household.name)}</h1>${pencilButton("rename", "Renombrar")}</div><div class="head-themes">${themeField()}</div></div>
    <div class="title-block">
      <div class="month-row">
        <h2 id="month-title" class="month-title"></h2>
        <div class="nav-arrows">
          <button type="button" class="icon-btn" data-act="shift" data-dir="-1" aria-label="Anterior">‹</button>
          <button type="button" class="icon-btn" data-act="shift" data-dir="1" aria-label="Siguiente">›</button>
        </div>
      </div>
      <p class="year-line"><span id="year-title" class="year-title"></span><time id="clock" class="clock"></time><button type="button" class="today-link" data-act="today">hoy</button></p>
    </div>
    <div class="top-tools">
      <div class="finder">
        <div class="seg" role="tablist">
          ${[["month", "Mes"], ["week", "Semana"], ["day", "Día"], ["agenda", "Lista"]].map(([id, name]) => `<button type="button" data-act="view" data-view="${id}" data-view-btn="1">${name}</button>`).join("")}
        </div>
        <input id="search" class="search" placeholder="Buscar" aria-label="Buscar">
      </div>
      <button type="button" class="btn ghost only-mobile create-day" data-act="add-task-day">Crear tarea</button>
      <button type="button" class="icon-btn note-btn" data-act="notes" aria-label="Notas">${bookSvg()}</button>
      <button type="button" class="icon-btn" data-act="view" data-view="settings" data-view-btn="1" aria-label="Ajustes"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M19.14 12.94c.04-.31.06-.63.06-.94s-.02-.63-.06-.94l2.03-1.58a.5.5 0 0 0 .12-.64l-1.92-3.32a.5.5 0 0 0-.6-.22l-2.39.96a7.1 7.1 0 0 0-1.63-.94l-.36-2.54a.5.5 0 0 0-.5-.42h-3.84a.5.5 0 0 0-.49.42l-.36 2.54c-.59.22-1.14.54-1.64.94l-2.39-.96a.5.5 0 0 0-.6.22L2.69 8.84a.5.5 0 0 0 .12.64l2.03 1.58c-.04.31-.06.63-.06.94s.02.63.06.94l-2.03 1.58a.5.5 0 0 0-.12.64l1.92 3.32c.14.23.41.32.64.22l2.39-.96c.5.4 1.05.72 1.64.94l.36 2.54c.05.24.26.42.49.42h3.84c.24 0 .44-.18.49-.42l.36-2.54c.59-.22 1.14-.54 1.64-.94l2.39.96c.23.1.5 0 .64-.22l1.92-3.32a.5.5 0 0 0-.12-.64l-2.03-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z"/></svg></button>
    </div>`;
  $("tabbar").innerHTML = [["month", "Mes"], ["week", "Semana"], ["day", "Día"], ["agenda", "Lista"]].map(([id, name]) => `<button type="button" data-act="view" data-view="${id}" data-view-btn="1">${name}</button>`).join("");
  $("search").addEventListener("input", () => { ui.query = $("search").value; renderCanvas({ keepScroll: true }); });
  const canvas = $("canvas");
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("dblclick", onDoubleClick);
  armSwipe();
  armWeekDrag();
  setInterval(poll, 4000);
  setInterval(checkReminders, 20000);
  setInterval(() => { settleAutoDone().then((changed) => { if (changed) paint({ keepScroll: true }); }).catch(() => {}); }, 30000);
  setInterval(moveNowLine, 1000);
  moveNowLine();
  window.addEventListener("resize", () => { clearTimeout(ui.resizeTimer); ui.resizeTimer = setTimeout(() => paint({ keepScroll: true }), 150); });
}

function enterApp() {
  document.title = `${state.household.name} · Duario`;
  if (!mounted) { mount(); mounted = true; }
  $("app").hidden = false;
  settleAutoDone().then((changed) => { if (changed) paint({ keepScroll: true }); }).catch(() => {});
  paint();
  checkReminders();
  unstickNotes().catch(() => {});
  openCover();
}

function renderWho() {
  $("who-list").innerHTML = state.people.map((person) => `<button type="button" data-act="choose" data-id="${e(person.id)}">${e(person.name)}</button>`).join("");
}

async function boot() {
  applyTheme(prefs.theme || "pollo");
  try {
    info = await fetch("/api/info").then((response) => response.json());
    if (info.needsSetup) { show("welcome"); return; }
    state = await request("/api/state");
    if (!state.me) { renderWho(); show("who"); return; }
    enterApp();
  } catch (error) {
    if (error.status === 401) { show("gate"); return; }
    $("boot").innerHTML = `<div class="narrow"><h1>Duario</h1><p>${e(error.message || "No se ha podido abrir.")}</p></div>`;
    show("boot");
  }
}

function blankDraft(day = ui.cursor, hour = null) {
  const h = hour ?? Math.min(23, Math.max(0, new Date().getHours() + (sameDay(day, new Date()) ? 1 : 0)));
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, 0, 0, 0);
  return {
    title: "", notes: "", location: "", allDay: false, start: toLocalISO(start), end: toLocalISO(new Date(start.getTime() + 3600000)),
    calendarId: sharedCalendar()?.id, visibility: "shared", recurrence: null, comments: [], myReminder: null, scope: "series",
  };
}
function draftFromInstance(inst) {
  return {
    id: inst.masterId, instanceDate: inst.instanceDate, recurring: Boolean(inst.recurrence),
    scope: inst.recurrence ? "one" : "series", title: inst.title || "", notes: inst.notes || "", location: inst.location || "",
    calendarId: inst.calendarId, visibility: inst.visibility || "shared", allDay: Boolean(inst.allDay),
    start: inst.allDay ? inst.instanceDate : toLocalISO(inst.instStart),
    end: inst.allDay ? toDateKey(addDays(inst.instEnd, -1)) : toLocalISO(inst.instEnd),
    recurrence: inst.recurrence || null, comments: inst.comments || [], taskId: inst.taskId || null,
    myReminder: myReminder(inst, prefs.meId), masked: Boolean(inst.masked),
  };
}
function splitWhen(value, allDay) {
  if (allDay || String(value).length === 10) return { date: String(value).slice(0, 10), time: "09:00" };
  const date = parseLocal(value);
  return { date: toDateKey(date), time: formatTime(date) };
}

function openTaskSheet(day) {
  ui.taskDay = toDateKey(day);
  ui.taskEdit = null;
  ui.pendingFiles = [];
  $("sheet").innerHTML = `<div class="sheet brief" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
    <div class="sheet-head"><div class="sheet-head-row"><h2 id="sheet-title">Tarea</h2><button type="button" class="icon-btn" data-act="close-sheet" aria-label="Cerrar">×</button></div></div>
    <form id="task-sheet" class="stack">
      <input name="title" required maxlength="140" placeholder="Una tarea">
      <button class="btn primary" type="submit">Crear</button>
    </form>
  </div>`;
  $("sheet").hidden = false;
  document.body.classList.add("sheet-open");
  $("sheet").querySelector("input[name=title]")?.focus({ preventScroll: true });
  liftSheet();
  setTimeout(liftSheet, 320);
}
const blobUrls = new WeakMap();
function blobUrl(file) {
  let url = blobUrls.get(file);
  if (!url) {
    url = URL.createObjectURL(file);
    blobUrls.set(file, url);
  }
  return url;
}
function forgetBlob(file) {
  const url = file && blobUrls.get(file);
  if (!url) return;
  URL.revokeObjectURL(url);
  blobUrls.delete(file);
}
function fileKind(type, name) {
  const kind = String(type || "").toLowerCase();
  const fileName = String(name || "").toLowerCase();
  if (kind.startsWith("image/") || /\.(png|jpe?g|gif|webp)$/.test(fileName)) return "image";
  if (kind.startsWith("video/") || /\.(mp4|webm|mov)$/.test(fileName)) return "video";
  if (kind === "application/pdf" || fileName.endsWith(".pdf")) return "pdf";
  return "file";
}
function filePreview(src, file) {
  const name = e(file.name || "Archivo");
  const kind = fileKind(file.type, file.name);
  if (kind === "image") return `<img src="${src}" alt="${name}">`;
  if (kind === "video") return `<video src="${src}" controls></video>`;
  if (kind === "pdf") return `<iframe src="${src}" title="${name}"></iframe>`;
  return `<a href="${src}" target="_blank" rel="noopener">${name}</a>`;
}
function fileChips() {
  const kept = (ui.keptFiles || []).map((file) => {
    const href = `/api/file/${e(file.id)}`;
    return `<figure class="file-chip">${filePreview(href, file)}<button type="button" class="check" data-act="drop-file" data-id="${e(file.id)}" aria-label="Quitar archivo">×</button></figure>`;
  }).join("");
  const pending = (ui.pendingFiles || []).map((file, index) =>
    `<figure class="file-chip">${filePreview(blobUrl(file), file)}<button type="button" class="check" data-act="drop-pending" data-index="${index}" aria-label="Quitar archivo">×</button></figure>`
  ).join("");
  return kept + pending;
}
function fitPreview(media) {
  const width = media.naturalWidth || media.videoWidth;
  const height = media.naturalHeight || media.videoHeight;
  if (!width || !height) return;
  const frame = 168;
  media.style.height = `${frame}px`;
  media.style.width = `${Math.max(72, Math.min(260, Math.round(frame * (width / height))))}px`;
}
function syncFileRail() {
  const box = $("picked");
  const rail = box?.querySelector(".file-rail");
  if (!rail) return;
  const overflow = rail.scrollWidth - rail.clientWidth > 4;
  const prev = box.querySelector("[data-act=files-prev]");
  const next = box.querySelector("[data-act=files-next]");
  if (prev) prev.hidden = !overflow || rail.scrollLeft <= 2;
  if (next) next.hidden = !overflow || rail.scrollLeft + rail.clientWidth >= rail.scrollWidth - 2;
}
function scrollFiles(dir) {
  const rail = $("picked")?.querySelector(".file-rail");
  if (!rail) return;
  const chips = [...rail.querySelectorAll(".file-chip")];
  const left = rail.scrollLeft;
  const view = left + rail.clientWidth;
  let target = left;
  if (dir > 0) {
    const next = chips.find((chip) => chip.offsetLeft + chip.offsetWidth > view + 2);
    target = next ? next.offsetLeft : rail.scrollWidth;
  } else {
    const prev = [...chips].reverse().find((chip) => chip.offsetLeft < left - 2);
    target = prev ? prev.offsetLeft : 0;
  }
  rail.scrollTo({ left: target, behavior: "smooth" });
}
function refreshPicked(toEnd = false) {
  const box = $("picked");
  if (!box) return;
  const chips = fileChips();
  box.hidden = !chips;
  if (!chips) { box.innerHTML = ""; return; }
  box.innerHTML = `<button type="button" class="file-nav" data-act="files-prev" aria-label="Anteriores" hidden>‹</button><div class="file-rail">${chips}</div><button type="button" class="file-nav" data-act="files-next" aria-label="Siguientes" hidden>›</button>`;
  const rail = box.querySelector(".file-rail");
  const settle = () => {
    if (toEnd) rail.scrollLeft = rail.scrollWidth;
    syncFileRail();
  };
  rail.addEventListener("scroll", syncFileRail, { passive: true });
  rail.querySelectorAll("img, video").forEach((media) => {
    const ready = () => { fitPreview(media); settle(); };
    media.addEventListener("load", ready);
    media.addEventListener("loadedmetadata", ready);
    if (media.complete || media.readyState >= 1) ready();
  });
  requestAnimationFrame(settle);
}
function openTaskView(task, inst = null) {
  const event = inst ? null : (task.scheduledEventId ? state.events.find((item) => item.id === task.scheduledEventId) : null);
  const allDay = inst ? Boolean(inst.allDay) : Boolean(event?.allDay);
  const due = task.due || inst?.instanceDate || "";
  const day = due ? labelDay(parseKey(due)).full : "";
  const start = !allDay && (inst?.instStart || event?.start) ? (inst?.instStart || parseLocal(event.start)) : null;
  const end = !allDay && (inst?.instEnd || event?.end) ? (inst?.instEnd || parseLocal(event.end)) : null;
  const when = [day, start && end ? `${formatTime(start)}–${formatTime(end)}` : ""].filter(Boolean).join(" · ");
  const autoLine = autoState(task).autoDone ? "Se marca sola al terminar." : "";
  const note = inst?.notes || event?.notes || task.notes || "";
  const place = inst?.location || event?.location || "";
  const files = task.files?.length ? task.files : (inst?.files || event?.files || []);
  const media = files.filter((file) => fileKind(file.type, file.name) !== "file");
  const others = files.filter((file) => fileKind(file.type, file.name) === "file");
  const frame = media.map((file) => filePreview(`/api/file/${e(file.id)}`, file)).join("");
  const pencil = task.id
    ? pencilButton("edit-task-full", "Editar", task.id)
    : (inst ? `<button type="button" class="pencil" data-act="edit-event" data-id="${e(inst.masterId)}" data-instance="${e(inst.instanceDate)}" aria-label="Editar">${pencilSvg()}</button>` : "");
  $("sheet").innerHTML = `<div class="sheet viewer" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
    <div class="sheet-head">
      <div class="sheet-head-row">
        <h2 id="sheet-title">${e(task.title || "Tarea")}</h2>
        <div class="viewer-tools">${pencil}<button type="button" class="icon-btn" data-act="close-sheet" aria-label="Cerrar">×</button></div>
      </div>
      ${when ? `<p class="meta">${e(when)}</p>` : ""}
      ${autoLine ? `<p class="meta">${e(autoLine)}</p>` : ""}
    </div>
    ${frame ? `<div class="viewer-frame">${frame}</div>` : ""}
    ${place ? `<p class="meta">${e(place)}</p>` : ""}
    ${note ? `<p class="viewer-note">${e(note)}</p>` : ""}
    ${others.length ? `<div class="viewer-files">${others.map((file) => `<a href="/api/file/${e(file.id)}" target="_blank" rel="noopener">${e(file.name)}</a>`).join("")}</div>` : ""}
  </div>`;
  $("sheet").hidden = false;
  document.body.classList.add("sheet-open");
}
function openTaskEditor(task) {
  const event = task.scheduledEventId ? state.events.find((item) => item.id === task.scheduledEventId) : null;
  if (event) {
    const day = task.due ? parseKey(task.due) : ui.cursor;
    const inst = instancesInRange([event], day, day).find((item) => intersectsDay(item, day));
    if (inst) {
      openEditor(draftFromInstance(inst));
      return;
    }
  }
  const day = task.due ? parseKey(task.due) : ui.cursor;
  openEditor({ ...blankDraft(day), title: task.title, notes: task.notes || "", taskId: task.id, visibility: "shared" });
}

function growNotes(area) {
  if (!area) return;
  area.style.height = "auto";
  area.style.height = `${area.scrollHeight + 4}px`;
}
function openEditor(draft) {
  ui.editing = draft;
  const linked = draft.taskId ? state.tasks.find((task) => task.id === draft.taskId) : null;
  const stored = draft.id ? state.events.find((item) => item.id === draft.id) : null;
  ui.keptFiles = [...(linked?.files?.length ? linked.files : (stored?.files || []))];
  ui.pendingFiles = [];
  const start = splitWhen(draft.start, draft.allDay);
  const end = splitWhen(draft.end, draft.allDay);
  const weekdays = draft.recurrence?.byWeekday || [];
  const heading = draft.title || "Nueva tarea";
  $("sheet").innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
    <div class="sheet-head">
      <div class="sheet-head-row">
        <div class="sheet-name"><h2 id="sheet-title">${e(heading)}</h2>${draft.masked ? "" : pencilButton("edit-title", "Editar el nombre")}</div>
        <button type="button" class="icon-btn" data-act="close-sheet" aria-label="Cerrar">×</button>
      </div>
      ${countdownText(draft.start)}
    </div>
    ${draft.masked ? "" : `<form id="event-form" class="stack editor">
      <input type="hidden" id="event-title" name="title" value="${e(draft.title || "")}">
      <div class="editor-tools">
        <label class="task"><input name="allDay" type="checkbox" ${draft.allDay ? "checked" : ""}> Todo el día</label>
        <button type="button" class="btn ghost" data-act="pick-file">Adjuntar</button>
        <input id="task-file" type="file" accept="image/*,application/pdf,video/*" multiple hidden>
      </div>
      <div id="picked" class="picked" hidden></div>
      <div class="editor-grid">
        <label>Empieza <input type="date" name="startDate" required value="${e(start.date)}"></label>
        <label>Acaba <input type="date" name="endDate" value="${e(end.date)}"></label>
        <label data-timed ${draft.allDay ? "hidden" : ""}>Desde <input type="time" name="startTime" value="${e(start.time)}"></label>
        <label data-timed ${draft.allDay ? "hidden" : ""}>Hasta <input type="time" name="endTime" value="${e(end.time)}"></label>
        <label>Capa <select name="calendarId">${state.calendars.map((calendar) => `<option value="${e(calendar.id)}" ${calendar.id === draft.calendarId ? "selected" : ""}>${e(calendar.name)}</option>`).join("")}</select></label>
        <label>Aviso <select name="myReminder">
          <option value="">Sin aviso</option>
          ${[[0, "A la hora"], [10, "10 min"], [30, "30 min"], [60, "1 hora"], [1440, "1 día"]].map(([value, name]) => `<option value="${value}" ${draft.myReminder === value ? "selected" : ""}>${name}</option>`).join("")}
        </select></label>
        <label>Dónde <input name="location" maxlength="160" value="${e(draft.location || "")}"></label>
        <label>Repite <select name="freq">
          <option value="">No</option>
          ${[["daily", "Cada día"], ["weekly", "Semana"], ["monthly", "Mes"], ["yearly", "Año"]].map(([value, name]) => `<option value="${value}" ${draft.recurrence?.freq === value ? "selected" : ""}>${name}</option>`).join("")}
        </select></label>
      </div>
      <div class="weekdays" data-weekdays ${draft.recurrence?.freq === "weekly" ? "" : "hidden"}>
        ${WEEKDAYS_SHORT.map((name, index) => `<label><input type="checkbox" name="wd" value="${index}" ${weekdays.includes(index) ? "checked" : ""}> ${name}</label>`).join("")}
      </div>
      <label class="checkline auto-done"><input name="autoDone" type="checkbox" ${autoState(linked).autoDone ? "checked" : ""}> Marcar como hecha al terminar</label>
      <label>Nota <textarea name="notes" rows="1">${e(draft.notes || "")}</textarea></label>
      <p class="meta" id="clash"></p>
      ${draft.id ? "" : `<div class="sheet-save"><button class="btn primary" type="submit">Guardar</button></div>`}
    </form>`}
    ${draft.masked ? `<form id="busy-form" class="stack"><p class="lede">Ocupado · ${e(labelDay(parseLocal(draft.start)).full)}</p><label>Mi aviso <select name="myReminder"><option value="">Sin aviso</option>${[[0, "A la hora"], [10, "10 min antes"], [30, "30 min antes"], [60, "1 hora antes"]].map(([value, name]) => `<option value="${value}" ${draft.myReminder === value ? "selected" : ""}>${name}</option>`).join("")}</select></label><button class="btn primary" type="submit">Guardar aviso</button></form>` : ""}
    ${draft.id && draft.visibility === "shared" && !draft.masked ? `<div class="comments" id="comments">${commentList(draft)}</div><form id="comment-form" class="comment-row"><input name="text" maxlength="500" placeholder="Una nota"><button class="btn primary" type="submit">Guardar</button></form>` : ""}
  </div>`;
  $("sheet").hidden = false;
  document.body.classList.add("sheet-open");
  growNotes($("event-form")?.elements.notes);
  refreshPicked();
  refreshClash();
}
function commentList(draft) {
  const event = state.events.find((item) => item.id === draft.id);
  const comments = event?.comments || [];
  if (!comments.length) return `<p class="meta">Notas</p>`;
  return comments.map((comment) => `<p class="comment"><span>${e(personName(comment.authorId))}</span> ${e(comment.text)}</p>`).join("");
}
function liftSheet() {
  const back = $("sheet");
  if (!back) return;
  const view = window.visualViewport;
  const covered = view ? Math.max(0, window.innerHeight - view.height - view.offsetTop) : 0;
  if (back.hidden || !view || covered < 80) {
    back.style.top = "";
    back.style.bottom = "";
    back.style.height = "";
    back.style.paddingBottom = "";
    return;
  }
  back.style.top = `${view.offsetTop}px`;
  back.style.bottom = "auto";
  back.style.height = `${view.height}px`;
  back.style.paddingBottom = "12px";
}
function armKeyboard() {
  const view = window.visualViewport;
  if (!view) return;
  view.addEventListener("resize", liftSheet);
  view.addEventListener("scroll", liftSheet);
}
function closeSheet() {
  $("sheet").hidden = true;
  $("sheet").classList.remove("book-open");
  liftSheet();
  $("sheet").innerHTML = "";
  ui.editing = null;
  ui.taskEdit = null;
  for (const file of ui.pendingFiles || []) forgetBlob(file);
  ui.pendingFiles = [];
  ui.keptFiles = [];
  document.body.classList.remove("sheet-open");
  if (ui.stale) paint({ keepScroll: true });
}
function readEventForm(form) {
  const allDay = form.elements.allDay.checked;
  const startDate = form.elements.startDate.value;
  let start;
  let end;
  if (allDay) {
    start = startDate;
    end = form.elements.endDate.value || startDate;
    if (end < start) end = start;
  } else {
    const endDate = form.elements.endDate.value || startDate;
    start = `${startDate}T${form.elements.startTime.value || "09:00"}`;
    end = `${endDate < startDate ? startDate : endDate}T${form.elements.endTime.value || "10:00"}`;
    if (end <= start) {
      const next = parseLocal(start);
      next.setDate(next.getDate() + 1);
      end = `${toDateKey(next)}T${form.elements.endTime.value || "10:00"}`;
    }
  }
  const freq = form.elements.freq.value;
  const recurrence = freq ? {
    freq,
    interval: 1,
    byWeekday: freq === "weekly" ? [...form.querySelectorAll("input[name=wd]:checked")].map((input) => Number(input.value)) : undefined,
    until: form.elements.until?.value || undefined,
  } : null;
  return {
    id: ui.editing?.id,
    title: form.elements.title.value,
    notes: form.elements.notes.value,
    location: form.elements.location.value,
    calendarId: form.elements.calendarId.value,
    visibility: "shared",
    allDay,
    start,
    end,
    recurrence,
    scope: form.elements.scope?.value || "series",
    instanceDate: ui.editing?.instanceDate,
    taskId: ui.editing?.taskId || null,
    myReminder: form.elements.myReminder.value === "" ? null : Number(form.elements.myReminder.value),
    autoDone: Boolean(form.elements.autoDone?.checked),
  };
}
function refreshClash() {
  const form = $("event-form");
  const clash = $("clash");
  if (!form || !clash || !form.elements.startDate.value) return;
  try {
    const draft = readEventForm(form);
    const start = parseLocal(draft.start);
    const end = draft.allDay ? addDays(parseLocal(draft.end), 1) : parseLocal(draft.end);
    const hits = conflicts(instancesInRange(localEvents(), addDays(start, -1), addDays(end, 1)), start, end, draft.id);
    clash.textContent = hits.length ? `Coincide con ${hits.map((hit) => hit.title).join(", ")}.` : "";
    const line = document.querySelector(".sheet-head .countdown");
    if (line) line.textContent = countdownLine(draft.start);
  } catch { clash.textContent = ""; }
}

function eventPayload(event, extra = {}) {
  return {
    id: event.id,
    title: event.title,
    notes: event.notes || "",
    location: event.location || "",
    calendarId: event.calendarId,
    visibility: event.visibility || "shared",
    allDay: Boolean(event.allDay),
    start: event.start,
    end: event.end,
    recurrence: event.recurrence || null,
    taskId: event.taskId || null,
    files: event.files || [],
    myReminder: myReminder(event, prefs.meId),
    scope: "series",
    ...extra,
  };
}
async function saveEvent(payload, close = true) {
  if (payload.myReminder != null && !prefs.notify) {
    prefs.notify = true;
    savePrefs();
    toast("Los avisos quedan activos en las tareas que los pidan.");
  }
  const files = [...(ui.keptFiles || [])];
  for (const file of ui.pendingFiles || []) files.push(await uploadFile(file));
  payload.files = files;
  const due = String(payload.start || "").slice(0, 10);
  if (!payload.taskId && payload.id) {
    const linked = state.tasks.find((task) => task.scheduledEventId === payload.id);
    if (linked) payload.taskId = linked.id;
  }
  if (!payload.taskId && payload.visibility !== "busy" && payload.visibility !== "private") {
    const created = await mutate("addTask", { title: payload.title || "Tarea", notes: payload.notes || "", due, files, done: false, autoDone: Boolean(payload.autoDone) });
    payload.taskId = created.createdId;
  }
  const op = payload.id ? "updateEvent" : "addEvent";
  await mutate(op, payload);
  if (payload.taskId) {
    const current = state.tasks.find((task) => task.id === payload.taskId);
    const auto = autoState(current);
    await mutate("updateTask", { id: payload.taskId, title: payload.title, notes: payload.notes || "", due, files, autoDone: Boolean(payload.autoDone) });
    rememberAuto(payload.taskId, Boolean(payload.autoDone), auto.doneDates, auto.holdDates);
  }
  if (payload.autoDone) await settleAutoDone();
  if (close) closeSheet();
  paint({ keepScroll: true });
}

function onPointerDown(event) {
  const block = event.target.closest("[data-drag='1']");
  if (!block || event.pointerType !== "mouse" || event.button !== 0) return;
  drag = { id: block.dataset.id, y: event.clientY, moved: false, start: block.dataset.start, end: block.dataset.end };
}
function onPointerMove(event) {
  if (!drag) return;
  if (Math.abs(event.clientY - drag.y) > 6) drag.moved = true;
  const block = document.querySelector(`[data-drag='1'][data-id='${CSS.escape(drag.id)}']`);
  if (drag.moved && block) block.style.transform = `translateY(${event.clientY - drag.y}px)`;
}
async function onPointerUp(event) {
  if (!drag) return;
  const info = drag;
  drag = null;
  if (!info.moved) return;
  suppressClick = true;
  const delta = Math.round(((event.clientY - info.y) / HOUR) * 60 / 15) * 15;
  const master = state.events.find((item) => item.id === info.id);
  if (!delta || !master || master.masked || master.locked) { paint({ keepScroll: true }); return; }
  const start = parseLocal(info.start);
  const end = parseLocal(info.end);
  start.setMinutes(start.getMinutes() + delta);
  end.setMinutes(end.getMinutes() + delta);
  try {
    await mutate("updateEvent", {
      id: master.id, title: master.title, notes: master.notes, location: master.location,
      calendarId: master.calendarId, visibility: master.visibility, allDay: false,
      start: toLocalISO(start), end: toLocalISO(end), recurrence: master.recurrence,
      taskId: master.taskId, myReminder: myReminder(master, prefs.meId),
    });
    paint({ keepScroll: true });
  } catch (error) {
    toast(error.message);
    paint({ keepScroll: true });
  }
}
function onDoubleClick(event) {
  const column = event.target.closest("[data-day-col]");
  if (!column || event.target.closest("[data-act]")) return;
  const grid = column.closest(".timegrid");
  const y = event.clientY - grid.getBoundingClientRect().top + grid.scrollTop;
  const total = DAY_FROM * 60 + Math.round((y / HOUR) * 60 / 15) * 15;
  const day = parseKey(column.dataset.dayCol);
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(total / 60), total % 60, 0, 0);
  openEditor({ ...blankDraft(day), start: toLocalISO(start), end: toLocalISO(new Date(start.getTime() + 3600000)) });
}

function downloadTemplate() {
  const text = "dia;fecha;inicio;fin;titulo\nJ;12-nov;15:00;20:15;Trabajo Ale\nV;13-nov;15:00;20:15;Trabajo Ale\nS;14-nov;OFF;OFF;\nD;15-nov;OFF;OFF;\nL;16-nov;15:00;22:00;Trabajo Ale\n";
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  link.download = "horario.csv";
  link.click();
  URL.revokeObjectURL(link.href);
}
async function importSheet(file) {
  const calendar = state.calendars.find((item) => item.ownerId === prefs.meId && item.kind === "personal");
  const events = (await rowsFromFile(file)).map((event) => ({ ...event, calendarId: calendar?.id }));
  if (!events.length) { toast("Esa hoja no tiene turnos."); return; }
  const result = await mutate("importEvents", { events });
  paint();
  toast(`${result.imported || 0} en el calendario.`);
}
function findInstance(id, instanceDate) {
  const event = state.events.find((item) => item.id === id);
  if (!event) return null;
  const day = parseKey(String(instanceDate || event.start).slice(0, 10));
  const list = instancesInRange([event], day, day).filter((inst) => intersectsDay(inst, day));
  return list.find((inst) => inst.instanceDate === instanceDate) || list[0] || null;
}

async function handleAction(act, button) {
  if (button.closest("#sidebar") && act !== "drawer" && act !== "rename") {
    $("sidebar").classList.remove("open");
    $("scrim").hidden = true;
  }
  if (act === "theme") { applyTheme(button.dataset.themePick || button.dataset.theme); return; }
  if (act === "sheet-template") { downloadTemplate(); return; }
  if (act === "sheet-import") { $("sheet-file")?.click(); return; }
  if (act === "close-sheet") { closeSheet(); return; }
  if (act === "delete-note") {
    if (button.dataset.date) await mutate("saveNote", { date: button.dataset.date, text: "", visibility: "shared" });
    if (document.querySelector(".book-spread")) openNotes();
    paint({ keepScroll: true });
    return;
  }
  if (act === "logout") {
    prefs.key = "";
    prefs.secrets = {};
    savePrefs();
    try { await fetch("/api/logout", { method: "POST", credentials: "same-origin" }); } catch { /* ok */ }
    leaveApp(false);
    return;
  }
  if (act === "cover") {
    try { await fetch("/api/logout", { method: "POST", credentials: "same-origin" }); } catch { /* ok */ }
    leaveApp(true);
    return;
  }
  if (act === "edit-title") {
    const title = $("sheet-title");
    const hidden = $("event-title");
    if (!title || !hidden || document.getElementById("title-edit")) return;
    const form = document.createElement("form");
    form.id = "title-edit";
    form.className = "rename-form";
    const input = document.createElement("input");
    input.maxLength = 140;
    input.value = hidden.value;
    input.setAttribute("aria-label", "Nombre");
    form.append(input);
    title.replaceWith(form);
    input.focus();
    input.select();
    const commit = () => {
      const value = input.value.trim();
      if (value) hidden.value = value;
      const heading = document.createElement("h2");
      heading.id = "sheet-title";
      heading.textContent = hidden.value || "Nueva tarea";
      if (form.isConnected) form.replaceWith(heading);
    };
    input.addEventListener("blur", commit);
    form.addEventListener("submit", (event) => { event.preventDefault(); event.stopPropagation(); input.blur(); });
    return;
  }
  if (act === "rename") {
    const title = document.querySelector(".brand h1");
    if (!title || document.getElementById("house-form")) return;
    const form = document.createElement("form");
    form.id = "house-form";
    form.className = "rename-form";
    const input = document.createElement("input");
    input.name = "name";
    input.maxLength = 40;
    input.value = state.household.name || "";
    input.setAttribute("aria-label", "Nombre de la agenda");
    form.append(input);
    title.replaceWith(form);
    input.focus();
    input.select();
    input.addEventListener("blur", () => { if (form.isConnected) form.requestSubmit(); });
    return;
  }
  if (act === "dismiss-banner") { $("banner").hidden = true; return; }
  if (act === "notes") { ui.bookSpread = 0; openNotes(); return; }
  if (act === "view") {
    prefs.view = button.dataset.view;
    savePrefs();
    ui.query = "";
    const search = $("search");
    if (search) search.value = "";
    $("sidebar").classList.remove("open");
    $("scrim").hidden = true;
    paint();
    return;
  }
  if (act === "shift") { shiftCursor(Number(button.dataset.dir)); return; }
  if (act === "today") { ui.cursor = new Date(); paint(); return; }
  if (act === "select-day") {
    ui.cursor = parseKey(button.dataset.date);
    paint({ keepScroll: true });
    if (isMobile()) $("canvas")?.querySelector(".month-day")?.scrollIntoView({ block: "nearest" });
    return;
  }
  if (act === "add-task-day") {
    const day = parseKey(button.dataset.date);
    ui.cursor = day;
    paint({ keepScroll: true });
    openTaskSheet(day);
    return;
  }
  if (act === "pick-file") { $("task-file")?.click(); return; }
  if (act === "files-prev") { scrollFiles(-1); return; }
  if (act === "files-next") { scrollFiles(1); return; }
  if (act === "edit-task") {
    const task = state.tasks.find((item) => item.id === button.dataset.id);
    if (!task || task.locked) return;
    openTaskView(task);
    return;
  }
  if (act === "edit-task-full") {
    const task = state.tasks.find((item) => item.id === button.dataset.id);
    if (!task || task.locked) return;
    openTaskEditor(task);
    return;
  }
  if (act === "drop-file") {
    ui.keptFiles = (ui.keptFiles || []).filter((file) => file.id !== button.dataset.id);
    refreshPicked();
    return;
  }
  if (act === "drop-pending") {
    const [gone] = ui.pendingFiles.splice(Number(button.dataset.index), 1);
    forgetBlob(gone);
    refreshPicked();
    return;
  }
  if (act === "new-event") { openEditor(blankDraft(ui.cursor)); return; }
  if (act === "open-event" || act === "view-event" || act === "edit-event") {
    const inst = findInstance(button.dataset.id, button.dataset.instance);
    if (!inst) return;
    if (inst.locked) { toast("Hace falta tu código para abrir esto."); return; }
    const task = taskOf(inst.masterId, inst.taskId);
    if (act === "edit-event") {
      if (task) openTaskEditor(task);
      else openEditor(draftFromInstance(inst));
      return;
    }
    if (task) openTaskView(task, inst);
    else openTaskView({ title: inst.title, due: inst.instanceDate, notes: inst.notes || "", files: inst.files || [], scheduledEventId: inst.masterId }, inst);
    return;
  }
  if (act === "set-color") {
    const input = $(button.dataset.for);
    if (input) input.value = button.dataset.color;
    button.parentElement.querySelectorAll(".dot").forEach((dot) => dot.setAttribute("aria-pressed", dot === button ? "true" : "false"));
    return;
  }
  if (act === "toggle-cal") {
    const id = button.dataset.id;
    const hidden = new Set(prefs.hiddenCalendars || []);
    if (button.checked) hidden.delete(id); else hidden.add(id);
    prefs.hiddenCalendars = [...hidden];
    savePrefs();
    renderCanvas({ keepScroll: true });
    return;
  }
  if (act === "delete-entry") {
    const name = button.closest(".task")?.querySelector(".task-name")?.textContent?.trim() || "esta tarea";
    if (!await ask(`¿Eliminar ${name}?`)) return;
    const eventId = button.dataset.event || "";
    const taskId = button.dataset.task || "";
    const event = state.events.find((item) => item.id === eventId);
    const task = state.tasks.find((item) => item.id === taskId)
      || state.tasks.find((item) => eventId && item.scheduledEventId === eventId)
      || state.tasks.find((item) => event?.taskId && item.id === event.taskId)
      || null;
    const linkedEvent = eventId || task?.scheduledEventId || "";
    const linkedTask = task?.id || taskId;
    if (linkedEvent) await mutate("deleteEvent", { id: linkedEvent, scope: "series", instanceDate: button.dataset.instance });
    if (linkedTask) await mutate("deleteTask", { id: linkedTask });
    paint({ keepScroll: true });
    return;
  }
  if (act === "schedule-task") {
    const task = state.tasks.find((item) => item.id === button.dataset.id);
    if (!task || task.locked) return;
    openTaskView(task);
    return;
  }
  if (act === "delete-event") {
    if (button.dataset.sure !== "1") { button.dataset.sure = "1"; button.textContent = "Confirmar"; return; }
    const form = $("event-form");
    await mutate("deleteEvent", { id: ui.editing.id, scope: form?.elements.scope?.value || "series", instanceDate: ui.editing.instanceDate });
    closeSheet();
    paint({ keepScroll: true });
    return;
  }
  if (act === "duplicate") {
    const payload = readEventForm($("event-form"));
    delete payload.id;
    payload.title = `${payload.title} copia`;
    payload.scope = "series";
    await saveEvent(payload, false);
    toast("Hecho, hay una copia.");
    return;
  }
  if (act === "choose") {
    await choosePerson(button.dataset.id, "");
    return;
  }
  if (act === "become") {
    await choosePerson(button.dataset.id, $("switch-secret")?.value.trim() || prefs.secrets?.[button.dataset.id] || "");
    return;
  }
  if (act === "delete-calendar") {
    if (button.dataset.sure !== "1") { button.dataset.sure = "1"; button.textContent = "Confirmar"; return; }
    await mutate("deleteCalendar", { id: button.dataset.id });
    paint();
    return;
  }
}

async function choosePerson(id, secret) {
  const previous = prefs.meId;
  prefs.meId = id;
  if (secret) prefs.secrets[id] = secret;
  savePrefs();
  try {
    state = await request("/api/state");
  } catch (error) {
    prefs.meId = previous;
    savePrefs();
    throw error;
  }
  if (secret && state.me?.hasLock && !state.me.secretOk) {
    delete prefs.secrets[id];
    savePrefs();
    state = await request("/api/state");
    toast("Ese código no abre lo tuyo.");
  }
  enterApp();
}

async function handleSubmit(id, event) {
  const form = event.target;
  if (id === "welcome-form") {
    const body = Object.fromEntries(new FormData(form));
    try {
      const result = await request("/api/setup", { method: "POST", body: JSON.stringify(body) });
      prefs.meId = result.meId;
      prefs.key = String(body.code || "").trim();
      if (body.secret) prefs.secrets[result.meId] = String(body.secret).trim();
      savePrefs();
      state = result;
      enterApp();
    } catch (error) {
      if (error.status !== 409) throw error;
      state = await request("/api/state");
      if (state.me) enterApp();
      else { renderWho(); show("who"); }
    }
    return;
  }
  if (id === "gate-form") {
    const typed = new FormData(form).get("code").toString().trim();
    const closed = Boolean($("gate-label")?.hidden);
    if (!closed) {
      prefs.key = typed;
      savePrefs();
      state = null;
    }
    if (!state?.me) state = await request("/api/state");
    if (!state.me) { renderWho(); show("who"); return; }
    enterApp();
    return;
  }
  if (id === "note-form") {
    const text = new FormData(form).get("text").toString().trim();
    if (!text) return;
    const date = nextPinDate();
    if (!date || myNotes().filter((note) => isPinDate(note.date)).length >= 40) { toast("Hay demasiadas notas."); return; }
    await mutate("saveNote", { date, text, visibility: "shared" });
    ui.bookSpread = 99;
    openNotes();
    return;
  }
  if (id === "task-sheet") {
    const title = new FormData(form).get("title").toString().trim();
    const due = ui.taskDay || toDateKey(ui.cursor);
    const result = await mutate("addTask", { title, visibility: "shared", due });
    openEditor({ ...blankDraft(parseKey(due)), title, taskId: result.createdId || null, visibility: "shared" });
    paint({ keepScroll: true });
    return;
  }
  if (id === "task-edit") {
    const title = new FormData(form).get("title").toString().trim();
    const files = [...(ui.keptFiles || [])];
    for (const file of ui.pendingFiles || []) files.push(await uploadFile(file));
    await mutate("updateTask", { id: ui.taskEdit, title, files });
    closeSheet();
    paint({ keepScroll: true });
    return;
  }
  if (id === "event-form") {
    await saveEvent(readEventForm(form));
    return;
  }
  if (id === "busy-form") {
    const master = state.events.find((item) => item.id === ui.editing.id);
    const value = form.elements.myReminder.value;
    await saveEvent({
      id: master.id, title: master.title, notes: master.notes, location: master.location,
      calendarId: master.calendarId, visibility: "busy", allDay: master.allDay, start: master.start, end: master.end,
      recurrence: master.recurrence, myReminder: value === "" ? null : Number(value),
    });
    return;
  }
  if (id === "comment-form") {
    const text = new FormData(form).get("text").toString().trim();
    const eventForm = $("event-form");
    if (!eventForm) return;
    if (text) {
      await saveEvent(readEventForm(eventForm), false);
      await mutate("addComment", { eventId: ui.editing.id, text });
      closeSheet();
      paint({ keepScroll: true });
    } else {
      await saveEvent(readEventForm(eventForm));
    }
    return;
  }
  if (id === "unlock-form") {
    prefs.secrets[prefs.meId] = new FormData(form).get("secret").toString().trim();
    savePrefs();
    state = await request("/api/state");
    if (!state.me?.secretOk) { delete prefs.secrets[prefs.meId]; savePrefs(); toast("Ese código no abre lo tuyo."); return; }
    paint();
    return;
  }
  if (id === "me-form") {
    await mutate("updatePerson", { id: prefs.meId, name: form.elements.name.value, color: $("me-color").value });
    paint();
    toast("Ficha guardada.");
    return;
  }
  if (id === "lock-form") {
    const nextSecret = form.elements.nextSecret.value.trim();
    const current = form.elements.current?.value.trim();
    const previous = prefs.secrets[prefs.meId];
    if (current) prefs.secrets[prefs.meId] = current;
    try {
      await mutate("setLock", { nextSecret });
      if (nextSecret) prefs.secrets[prefs.meId] = nextSecret;
      else delete prefs.secrets[prefs.meId];
      savePrefs();
      state = await request("/api/state");
      paint();
      toast(nextSecret ? "Tu código ya guarda lo que es solo tuyo." : "Lo tuyo vuelve a guardarse en claro.");
    } catch (error) {
      if (previous) prefs.secrets[prefs.meId] = previous;
      else delete prefs.secrets[prefs.meId];
      savePrefs();
      throw error;
    }
    return;
  }
  if (id === "house-form") {
    await mutate("household", { name: form.elements.name.value });
    const heading = document.createElement("h1");
    heading.innerHTML = houseTitle(state.household.name || "");
    if (form.isConnected) form.replaceWith(heading);
    paint();
    return;
  }
  if (id === "access-form") {
    const nextCode = form.elements.nextCode.value.trim();
    await mutate("access", { nextCode });
    prefs.key = nextCode;
    savePrefs();
    toast("Código de la agenda guardado.");
    return;
  }
  if (id === "calendar-form") {
    await mutate("addCalendar", { name: form.elements.name.value, color: $("cal-color").value, kind: form.elements.shared.checked ? "shared" : "personal" });
    paint();
  }
}

function sentence(title) {
  if (!title) return title;
  const first = Array.from(title)[0];
  if (!first || first !== first.toLowerCase()) return title;
  return first.toLocaleUpperCase("es") + title.slice(first.length);
}
async function saveDayNote() {
  const area = $("day-note");
  if (!area) return;
  const existing = state.notes.find((note) => note.date === area.dataset.date && note.authorId === prefs.meId);
  if (existing?.locked && !area.value.trim()) return;
  const mine = state.notes.find((note) => note.date === area.dataset.date && note.authorId === prefs.meId);
  if ((mine?.text || "") === area.value.trim() && mine) return;
  if (!area.value.trim() && !mine) return;
  await mutate("saveNote", { date: area.dataset.date, text: area.value, visibility: "shared" });
  paint({ keepScroll: true });
}

function moveNowLine() {
  const clock = $("clock");
  if (clock) {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, "0");
    const mm = String(now.getMinutes()).padStart(2, "0");
    const ss = String(now.getSeconds()).padStart(2, "0");
    clock.textContent = `${hh}:${mm}:${ss}`;
    clock.dateTime = now.toISOString();
  }
  const line = document.querySelector(".now-line");
  if (!line) return;
  const top = nowTop();
  if (top < 0 || top > hoursHeight()) line.style.visibility = "hidden";
  else { line.style.visibility = ""; line.style.top = `${top}px`; }
}

function inQuiet(now) {
  if (!prefs.quiet) return false;
  const mins = (value) => { const [h, m] = String(value || "00:00").split(":").map(Number); return h * 60 + (m || 0); };
  const current = now.getHours() * 60 + now.getMinutes();
  const start = mins(prefs.quietStart);
  const end = mins(prefs.quietEnd);
  if (start === end) return false;
  return start < end ? current >= start && current < end : current >= start || current < end;
}
function loadFired() { try { return JSON.parse(localStorage.getItem("agenda-fired") || "{}"); } catch { return {}; } }
function checkReminders() {
  if (!prefs.notify || !state?.me) return;
  const now = new Date();
  const quiet = inQuiet(now);
  const fired = loadFired();
  const instances = instancesInRange(state.events, addDays(now, -1), addDays(now, 2));
  for (const inst of instances) {
    const lead = myReminder(inst, prefs.meId);
    if (lead == null) continue;
    const when = inst.instStart.getTime() - lead * 60000;
    if (now.getTime() < when || now.getTime() > inst.instStart.getTime() + 5 * 60000) continue;
    const key = `${inst.instanceId}:${lead}`;
    if (fired[key]) continue;
    fired[key] = Date.now();
    if (quiet) continue;
    const title = inst.locked ? "Solo tuyo" : inst.title;
    const banner = $("banner");
    banner.innerHTML = `<p><strong>${e(title)}</strong> · ${e(formatTime(inst.instStart))}</p><button type="button" class="btn ghost" data-act="dismiss-banner">Enterado</button>`;
    banner.hidden = false;
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      try { new Notification(title, { body: formatTime(inst.instStart) }); } catch { /* el navegador puede negar el aviso */ }
    }
  }
  const entries = Object.entries(fired).slice(-200);
  localStorage.setItem("agenda-fired", JSON.stringify(Object.fromEntries(entries)));
}

async function poll() {
  if (document.hidden || !state?.me || $("app").hidden) return;
  try {
    const version = await request("/api/version");
    if (version.version === state.version) return;
    state = await request("/api/state");
    await settleAutoDone();
    paint({ keepScroll: true });
  } catch (error) {
    if (error.status === 401) show("gate");
  }
}

document.body.addEventListener("pointerup", (event) => {
  if (event.target?.id !== "scrim") return;
  $("sidebar").classList.remove("open");
  $("scrim").hidden = true;
});
document.body.addEventListener("click", (event) => {
  const button = event.target.closest("[data-act]");
  if (button?.matches("input")) return;
  if (!button) {
    if (event.target.id === "ask") { closeAsk(false); return; }
    if (event.target.id === "scrim") { $("sidebar").classList.remove("open"); $("scrim").hidden = true; }
    return;
  }
  if (button.dataset.act === "ask-yes" || button.dataset.act === "ask-no") {
    closeAsk(button.dataset.act === "ask-yes");
    return;
  }
  if (suppressClick) { suppressClick = false; return; }
  handleAction(button.dataset.act, button).catch((error) => toast(error.message || "No se ha podido completar."));
});
document.body.addEventListener("submit", (event) => {
  event.preventDefault();
  handleSubmit(event.target.id, event).catch((error) => toast(error.message || "No se ha podido completar."));
});
document.body.addEventListener("input", (event) => {
  const area = event.target;
  if (area?.classList?.contains("remind-text")) growNote(area);
  if (area?.name === "notes" && area.closest("#event-form")) growNotes(area);
});
document.body.addEventListener("change", async (event) => {
  const target = event.target;
  if (target.matches("[data-theme-select]")) { applyTheme(target.value); return; }
  if (target.id === "notify") {
    prefs.notify = target.checked;
    savePrefs();
    if (target.checked && typeof Notification !== "undefined") {
      if (Notification.permission === "default") Notification.requestPermission().catch(() => {});
      else if (Notification.permission === "denied") toast("Este navegador tiene los avisos bloqueados.");
    }
  } else if (target.id === "quiet") { prefs.quiet = target.checked; savePrefs(); }
  else if (target.id === "quiet-start") { prefs.quietStart = target.value || "23:00"; savePrefs(); }
  else if (target.id === "quiet-end") { prefs.quietEnd = target.value || "08:00"; savePrefs(); }
  else if (target.id === "task-file") {
    ui.pendingFiles = [...(ui.pendingFiles || []), ...target.files];
    target.value = "";
    refreshPicked(true);
  } else if (target.id === "sheet-file" && target.files?.[0]) {
    const file = target.files[0];
    target.value = "";
    importSheet(file).catch((error) => toast(error.message || "No he podido leer la hoja."));
  } else if (target.name === "allDay" || target.name === "freq" || target.name === "startTime") {
    const form = $("event-form");
    if (!form) return;
    const allDay = form.elements.allDay.checked;
    form.querySelectorAll("[data-timed]").forEach((el) => { el.hidden = allDay; });
    const weekly = form.elements.freq.value === "weekly";
    form.querySelector("[data-weekdays]").hidden = !weekly;
    if (target.name === "startTime" && form.elements.endTime) {
      const [h, m] = target.value.split(":").map(Number);
      const next = new Date(2000, 0, 1, h || 0, m || 0);
      next.setHours(next.getHours() + 1);
      form.elements.endTime.value = formatTime(next);
    }
    refreshClash();
  } else if (target.closest("#event-form")) refreshClash();
  else if (target.classList.contains("remind-text")) {
    const date = target.dataset.pin;
    if (!date) return;
    try {
      await mutate("saveNote", { date, text: target.value.trim(), visibility: "shared" });
      if (document.querySelector(".book-spread")) openNotes();
      else paint({ keepScroll: true });
    } catch (error) { toast(error.message); }
  } else if (target.dataset.act === "toggle-task") {
    const task = state.tasks.find((item) => item.id === target.dataset.id);
    if (!task) return;
    try {
      const auto = autoState(task);
      if (auto.autoDone) {
        const date = target.dataset.instance || task.due || "";
        const doneDates = new Set(auto.doneDates);
        const holdDates = new Set(auto.holdDates);
        if (target.checked) {
          if (date) doneDates.add(date);
          holdDates.delete(date);
        } else {
          doneDates.delete(date);
          const end = instanceEnd(task, date);
          if (date && end && end <= new Date()) holdDates.add(date);
          else holdDates.delete(date);
        }
        const nextDone = [...doneDates];
        const nextHold = [...holdDates];
        await mutate("updateTask", { id: task.id, autoDone: true, doneDates: nextDone, holdDates: nextHold });
        rememberAuto(task.id, true, nextDone, nextHold);
      } else {
        await mutate("updateTask", { id: task.id, done: target.checked });
      }
      paint({ keepScroll: true });
    } catch (error) { toast(error.message); }
  } else if (target.dataset.act === "toggle-event") {
    const item = state.events.find((event) => event.id === target.dataset.id);
    if (!item) return;
    try {
      const due = String(target.dataset.instance || item.start).slice(0, 10);
      const created = await mutate("addTask", { title: item.title, notes: item.notes || "", due, files: item.files || [], done: target.checked });
      await mutate("updateEvent", eventPayload(item, { taskId: created.createdId }));
      paint({ keepScroll: true });
    } catch (error) { toast(error.message); }
  } else if (target.dataset.act === "toggle-cal") {
    handleAction("toggle-cal", target).catch((error) => toast(error.message));
  }
});
document.body.addEventListener("focusout", (event) => {
  if (event.target.id === "day-note") saveDayNote().catch((error) => toast(error.message));
  setTimeout(() => { if (ui.stale && !isTyping()) paint({ keepScroll: true }); }, 0);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && event.target.classList?.contains("remind-text")) {
    event.preventDefault();
    event.target.blur();
    return;
  }
  const typing = isTyping();
  if (event.key === "Escape") {
    if (ui.ask) { closeAsk(false); return; }
    if (!$("sheet").hidden) closeSheet();
    $("sidebar").classList.remove("open");
    $("scrim").hidden = true;
    return;
  }
  if (typing || !state?.me || $("app").hidden) return;
  if (event.key === "n" || event.key === "N") { event.preventDefault(); openTaskSheet(ui.cursor); }
  else if (event.key === "t" || event.key === "T") { ui.cursor = new Date(); paint(); }
  else if (event.key === "1") { prefs.view = "month"; savePrefs(); paint(); }
  else if (event.key === "2") { prefs.view = "week"; savePrefs(); paint(); }
  else if (event.key === "3") { prefs.view = "day"; savePrefs(); paint(); }
  else if (event.key === "4") { prefs.view = "agenda"; savePrefs(); paint(); }
  else if (event.key === "ArrowLeft") { event.preventDefault(); if (view() === "week" || view() === "agenda") shiftCursor(-1); else { ui.cursor = addDays(ui.cursor, -1); paint(); } }
  else if (event.key === "ArrowRight") { event.preventDefault(); if (view() === "week" || view() === "agenda") shiftCursor(1); else { ui.cursor = addDays(ui.cursor, 1); paint(); } }
  else if (event.key === "ArrowUp") { event.preventDefault(); if (view() === "week" || view() === "agenda") shiftCursor(-1); else { ui.cursor = addDays(ui.cursor, -7); paint(); } }
  else if (event.key === "ArrowDown") { event.preventDefault(); if (view() === "week" || view() === "agenda") shiftCursor(1); else { ui.cursor = addDays(ui.cursor, 7); paint(); } }
});

function scrolledDown(node) {
  let el = node instanceof Element ? node : null;
  while (el && el !== document.body) {
    const style = getComputedStyle(el);
    if (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 2 && el.scrollTop > 2) return true;
    el = el.parentElement;
  }
  return false;
}
function armPullRefresh() {
  const hint = document.createElement("div");
  hint.id = "pull";
  hint.className = "pull";
  hint.hidden = true;
  hint.textContent = "Desliza para recargar";
  document.body.append(hint);
  let pull = null;
  const hide = () => { hint.hidden = true; pull = null; };
  const blockedTarget = (target) => {
    if (!(target instanceof Element) || isField(target)) return true;
    if (target.closest("button, a, input, textarea, select, .sidebar, .scrim, .tabbar, .sheet-back, .ask")) return true;
    if ($("sidebar")?.classList.contains("open") || !$("sheet")?.hidden || !$("ask")?.hidden) return true;
    return false;
  };
  window.addEventListener("touchstart", (event) => {
    if (event.touches.length !== 1 || blockedTarget(event.target) || scrolledDown(event.target)) {
      pull = null;
      return;
    }
    const touch = event.touches[0];
    pull = { y: touch.clientY, x: touch.clientX };
  }, { passive: true });
  window.addEventListener("touchmove", (event) => {
    if (!pull || event.touches.length !== 1) return;
    if (blockedTarget(event.target) || scrolledDown(event.target)) { hide(); return; }
    const touch = event.touches[0];
    const dy = touch.clientY - pull.y;
    const dx = touch.clientX - pull.x;
    if (dy < 48 || Math.abs(dx) > dy) return;
    event.preventDefault();
    pull.distance = dy;
    hint.hidden = false;
    hint.textContent = dy > 96 ? "Suelta para recargar" : "Desliza para recargar";
  }, { passive: false });
  window.addEventListener("touchend", () => {
    const distance = pull?.distance || 0;
    hide();
    if (distance > 96) location.reload();
  });
  window.addEventListener("touchcancel", hide);
}
armPullRefresh();
armKeyboard();

boot();
