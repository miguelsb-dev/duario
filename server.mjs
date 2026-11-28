import { createServer } from "node:http";
import { mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { AgendaError, applyOp, freshState, presentState, setupState, verifyAccess } from "./lib/privacy.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, "public");
const DATA = path.join(ROOT, "data");
const FILE = path.join(DATA, "agenda.json");
const BACKUPS = path.join(DATA, "backups");
const FILES = path.join(DATA, "files");
const SESS_FILE = path.join(DATA, ".sesskey");
const PORT = Number(process.env.PORT || 4177);
let listenHost = process.env.IP || (process.env.PORT ? "::" : "0.0.0.0");
const COOKIE = "duario_sess";
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".ico": "image/x-icon",
};

let queue = Promise.resolve();
let lastBackup = 0;
let sessKey = "";
const locks = new Map();

function enqueue(fn) {
  const run = queue.then(fn, fn);
  queue = run.then(() => {}, () => {});
  return run;
}

function decodeHeader(value) {
  if (!value) return "";
  try {
    return Buffer.from(String(value), "base64").toString("utf8");
  } catch {
    return "";
  }
}

function lanUrls(port) {
  const urls = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list || []) {
      if (net.family === "IPv4" && !net.internal) urls.push(`http://${net.address}:${port}`);
    }
  }
  return urls;
}

async function ensureSessKey() {
  if (sessKey) return sessKey;
  await mkdir(DATA, { recursive: true });
  try {
    sessKey = (await readFile(SESS_FILE, "utf8")).trim();
  } catch {
    sessKey = "";
  }
  if (!/^[a-f0-9]{64}$/i.test(sessKey)) {
    sessKey = crypto.randomBytes(32).toString("hex");
    await writeFile(SESS_FILE, sessKey, { mode: 0o600 });
  }
  return sessKey;
}

function clientIp(req) {
  const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return fwd || req.socket.remoteAddress || "local";
}

function lockDelay(fails) {
  if (fails >= 25) return 2 * 60 * 60 * 1000;
  if (fails >= 15) return 30 * 60 * 1000;
  if (fails >= 10) return 5 * 60 * 1000;
  if (fails >= 5) return 60 * 1000;
  return 0;
}

function assertNotLocked(ip) {
  const row = locks.get(ip);
  if (!row) return;
  const wait = row.lockedUntil - Date.now();
  if (wait > 0) {
    throw new AgendaError(`Demasiados intentos. Espera ${Math.ceil(wait / 1000)}s.`, 429);
  }
}

function noteFailure(ip) {
  const row = locks.get(ip) || { fails: 0, lockedUntil: 0 };
  row.fails += 1;
  const delay = lockDelay(row.fails);
  if (delay) row.lockedUntil = Date.now() + delay;
  locks.set(ip, row);
}

function clearFailures(ip) {
  locks.delete(ip);
}

function readCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function signSession(accessHash, exp) {
  return crypto.createHmac("sha256", sessKey).update(`${accessHash}|${exp}`).digest("base64url");
}

function verifySession(req, access) {
  if (!access?.hash || !sessKey) return false;
  const raw = readCookies(req)[COOKIE];
  if (!raw) return false;
  const [expRaw, sig] = raw.split(".");
  const exp = Number(expRaw);
  if (!exp || !sig || Date.now() > exp) return false;
  const expect = signSession(access.hash, exp);
  const a = Buffer.from(sig);
  const b = Buffer.from(expect);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sessionCookie(access, clear = false) {
  const secure = Boolean(process.env.PORT) ? "; Secure" : "";
  if (clear || !access?.hash) {
    return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`;
  }
  const exp = Date.now() + SESSION_MS;
  const sig = signSession(access.hash, exp);
  return `${COOKIE}=${exp}.${sig}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(SESSION_MS / 1000)}${secure}`;
}

async function load() {
  try {
    const raw = await readFile(FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.people)) throw new Error("forma");
    return parsed;
  } catch (error) {
    if (error && error.code === "ENOENT") return freshState();
    try {
      await mkdir(DATA, { recursive: true });
      await rename(FILE, path.join(DATA, `agenda-rota-${Date.now()}.json`));
    } catch { /* el archivo puede no existir */ }
    return freshState();
  }
}

async function save(state) {
  await mkdir(DATA, { recursive: true });
  const tmp = `${FILE}.tmp`;
  await writeFile(tmp, JSON.stringify(state, null, 2));
  await rename(tmp, FILE);
  if (Date.now() - lastBackup > 60_000) {
    lastBackup = Date.now();
    await mkdir(BACKUPS, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    await writeFile(path.join(BACKUPS, `agenda-${stamp}.json`), JSON.stringify(state));
    const files = (await readdir(BACKUPS)).filter((name) => name.endsWith(".json")).sort();
    while (files.length > 20) await unlink(path.join(BACKUPS, files.shift()));
  }
}

function send(res, status, body, type = "application/json; charset=utf-8", extra = {}) {
  const payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    "content-type": type,
    "cache-control": "no-cache",
    "x-content-type-options": "nosniff",
    "Referrer-Policy": "no-referrer",
    ...extra,
  });
  res.end(payload);
}

function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new AgendaError("El archivo es demasiado grande.", 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

const FILE_TYPES = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "application/pdf": ".pdf",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
};
const FILE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif|pdf|mp4|webm|mov)$/i;

function filePath(id) {
  if (!FILE_ID.test(id)) return "";
  const full = path.join(FILES, id);
  return full.startsWith(`${FILES}${path.sep}`) ? full : "";
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 2_000_000) {
        reject(new AgendaError("El archivo es demasiado grande.", 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new AgendaError("No he podido leer eso."));
      }
    });
    req.on("error", reject);
  });
}

function needsSetup(state) {
  return !state.household?.name || !state.people?.length;
}

function guard(state, req) {
  const ip = clientIp(req);
  assertNotLocked(ip);
  const access = state.household?.access;
  const code = decodeHeader(req.headers["x-agenda-key"]);
  const headerOk = verifyAccess(code, access);
  const cookieOk = Boolean(access) && verifySession(req, access);
  if (!headerOk && !cookieOk) {
    if (access) noteFailure(ip);
    throw new AgendaError("Ese código no abre la agenda.", 401);
  }
  clearFailures(ip);
  return {
    personId: String(req.headers["x-person-id"] || ""),
    secret: decodeHeader(req.headers["x-person-secret"]),
    access,
    refreshCookie: Boolean(access) && (headerOk || cookieOk),
  };
}

function sessHeaders(ctx) {
  if (!ctx?.refreshCookie || !ctx.access) return {};
  return { "set-cookie": sessionCookie(ctx.access) };
}

async function handleApi(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/info") {
    const state = await enqueue(load);
    return send(res, 200, { needsSetup: needsSetup(state) });
  }

  if (req.method === "POST" && url.pathname === "/api/logout") {
    return send(res, 200, { ok: true }, "application/json; charset=utf-8", {
      "set-cookie": sessionCookie(null, true),
    });
  }

  if (req.method === "GET" && url.pathname.startsWith("/api/file/")) {
    const state = await enqueue(load);
    const ctx = guard(state, req);
    const id = decodeURIComponent(url.pathname.slice("/api/file/".length));
    const full = filePath(id);
    if (!full) return send(res, 404, { error: "No está." }, "application/json; charset=utf-8", sessHeaders(ctx));
    try {
      const data = await readFile(full);
      const type = MIME[path.extname(full).toLowerCase()] || "application/octet-stream";
      res.writeHead(200, {
        "content-type": type,
        "cache-control": "private, max-age=86400",
        "x-content-type-options": "nosniff",
        "Referrer-Policy": "no-referrer",
        ...sessHeaders(ctx),
      });
      res.end(data);
      return;
    } catch {
      return send(res, 404, { error: "No está." }, "application/json; charset=utf-8", sessHeaders(ctx));
    }
  }

  if (req.method === "POST" && url.pathname === "/api/file") {
    const state = await enqueue(load);
    const ctx = guard(state, req);
    const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    const ext = FILE_TYPES[type];
    if (!ext) throw new AgendaError("Solo fotos, PDF y vídeos.");
    const raw = await readRaw(req, 32 * 1024 * 1024);
    if (!raw.length) throw new AgendaError("El archivo está vacío.");
    const id = `${crypto.randomUUID()}${ext}`;
    await mkdir(FILES, { recursive: true });
    await writeFile(path.join(FILES, id), raw);
    const name = decodeHeader(req.headers["x-file-name"]).replace(/[\\/]/g, " ").trim().slice(0, 120) || "archivo";
    return send(res, 200, { id, name, type }, "application/json; charset=utf-8", sessHeaders(ctx));
  }

  if (req.method === "POST" && url.pathname === "/api/setup") {
    const body = await readBody(req);
    const result = await enqueue(async () => {
      const current = await load();
      if (!needsSetup(current)) throw new AgendaError("La agenda ya está creada.", 409);
      const { state, meId } = setupState(body);
      state.version = 1;
      await save(state);
      return { meId, access: state.household.access, ...presentState(state, meId, body.secret || "") };
    });
    const { access, ...payload } = result;
    clearFailures(clientIp(req));
    return send(res, 200, payload, "application/json; charset=utf-8", {
      "set-cookie": sessionCookie(access),
    });
  }

  if (url.pathname === "/api/state" || url.pathname === "/api/version" || url.pathname === "/api/mutate") {
    if (req.method === "POST" && url.pathname === "/api/mutate") {
      const body = await readBody(req);
      let ctx;
      const result = await enqueue(async () => {
        const state = await load();
        if (needsSetup(state)) throw new AgendaError("Primero hay que crear la agenda.", 409);
        ctx = guard(state, req);
        if (body.baseVersion !== state.version) {
          const error = new AgendaError("La agenda cambió en el otro lado. Vuelve a guardar.", 409);
          error.payload = presentState(state, ctx.personId, ctx.secret);
          throw error;
        }
        const fileIds = (item) => (item.files || []).map((file) => file.id);
        const before = new Set([...state.tasks.flatMap(fileIds), ...state.events.flatMap(fileIds)]);
        const extra = applyOp(state, body.op, body.data || {}, ctx) || {};
        state.version += 1;
        await save(state);
        const after = new Set([...state.tasks.flatMap(fileIds), ...state.events.flatMap(fileIds)]);
        const gone = [...before].filter((id) => !after.has(id));
        for (const id of gone) {
          const full = filePath(id);
          if (full) await unlink(full).catch(() => {});
        }
        ctx.access = state.household?.access;
        return { ...presentState(state, ctx.personId, ctx.secret), createdId: extra.createdId || null };
      });
      return send(res, 200, result, "application/json; charset=utf-8", sessHeaders(ctx));
    }

    if (req.method === "GET") {
      let ctx;
      const result = await enqueue(async () => {
        const state = await load();
        if (needsSetup(state)) throw new AgendaError("Primero hay que crear la agenda.", 409);
        ctx = guard(state, req);
        if (url.pathname === "/api/version") return { version: state.version };
        return presentState(state, ctx.personId, ctx.secret);
      });
      return send(res, 200, result, "application/json; charset=utf-8", sessHeaders(ctx));
    }
  }

  return send(res, 404, { error: "No está." });
}

async function handleStatic(res, pathname) {
  const rel = pathname === "/" ? "/index.html" : pathname;
  const full = path.normalize(path.join(PUBLIC, decodeURIComponent(rel)));
  if (!full.startsWith(`${PUBLIC}${path.sep}`) && full !== path.join(PUBLIC, "index.html")) {
    return send(res, 403, "No.");
  }
  try {
    const data = await readFile(full);
    return send(res, 200, data, MIME[path.extname(full)] || "application/octet-stream");
  } catch {
    return send(res, 404, "No está.");
  }
}

const server = createServer(async (req, res) => {
  try {
    await ensureSessKey();
    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) await handleApi(req, res, url);
    else await handleStatic(res, url.pathname);
  } catch (error) {
    const status = error.status || 500;
    const payload = error.payload ? { error: error.message, ...error.payload } : { error: error.message || "Error" };
    if (status >= 500) console.error(error);
    if (!res.headersSent) send(res, status, payload);
  }
});

function onListening() {
  console.error(`Agenda lista en ${listenHost}:${PORT}`);
  const urls = lanUrls(PORT);
  console.error(urls.length ? `Otras direcciones  ${urls.join("  ")}` : `http://localhost:${PORT}`);
}
server.on("error", (error) => {
  console.error(`No escucha en ${listenHost}:${PORT}: ${error.code || ""} ${error.message}`);
  if (listenHost !== "::") {
    listenHost = "::";
    server.listen(PORT, listenHost, onListening);
  }
});
console.error(`Arranque, puerto ${PORT}, dirección ${listenHost}`);
server.listen(PORT, listenHost, onListening);
