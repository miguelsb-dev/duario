const HEADER = {
  fecha: "date", date: "date", day: "date",
  dia: "weekday", letra: "weekday",
  inicio: "start", desde: "start", start: "start", empieza: "start", entrada: "start",
  fin: "end", hasta: "end", end: "end", acaba: "end", salida: "end",
  titulo: "title", motivo: "title", title: "title", que: "title", asunto: "title",
};

const MONTHS = {
  ene: 1, enero: 1,
  feb: 2, febrero: 2,
  mar: 3, marzo: 3,
  abr: 4, abril: 4,
  may: 5, mayo: 5,
  jun: 6, junio: 6,
  jul: 7, julio: 7,
  ago: 8, agosto: 8,
  sep: 9, sept: 9, set: 9, septiembre: 9, setiembre: 9,
  oct: 10, octubre: 10,
  nov: 11, noviembre: 11,
  dic: 12, diciembre: 12,
};

function norm(value) {
  return String(value || "").trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

function decodeXml(value) {
  return String(value)
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

function splitCsv(line, delim) {
  const cells = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') { current += '"'; i += 1; }
      else quoted = !quoted;
    } else if (char === delim && !quoted) {
      cells.push(current.trim());
      current = "";
    } else current += char;
  }
  cells.push(current.trim());
  return cells;
}

function pad(n) { return String(n).padStart(2, "0"); }

function dateKey(year, month, day) {
  if (year < 100) year += 2000;
  if (month < 1 || month > 12 || day < 1 || day > 31) return "";
  return `${year}-${pad(month)}-${pad(day)}`;
}

function excelDate(serial) {
  const utc = Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000;
  const date = new Date(utc);
  return dateKey(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

function clock(totalMinutes) {
  const minutes = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

function parseDate(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (iso) return dateKey(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const local = /^(\d{1,2})[/. -](\d{1,2})[/. -](\d{2,4})$/.exec(text);
  if (local) return dateKey(Number(local[3]), Number(local[2]), Number(local[1]));
  const short = /^(\d{1,2})[/. -](\d{1,2})$/.exec(text);
  if (short) return dateKey(new Date().getFullYear(), Number(short[2]), Number(short[1]));
  const named = /^(\d{1,2})[/. -]([a-z]+)(?:[/. -](\d{2,4}))?$/.exec(norm(text));
  if (named && MONTHS[named[2]]) {
    const year = named[3] ? Number(named[3]) : new Date().getFullYear();
    return dateKey(year, MONTHS[named[2]], Number(named[1]));
  }
  if (/^\d+(\.\d+)?$/.test(text)) {
    const serial = Number(text);
    if (serial > 20000 && serial < 80000) return excelDate(serial);
  }
  return "";
}

function isOff(value) {
  const text = norm(value);
  return text === "off" || text === "libre" || text === "descanso" || text === "fiesta";
}

function looksWeekday(value) {
  return /^(l|m|x|j|v|s|d)$/.test(norm(value));
}

function parseTime(value) {
  const text = String(value || "").trim();
  if (!text) return "";
  const clockMatch = /^(\d{1,2})[:.h](\d{2})$/.exec(text);
  if (clockMatch) {
    const hour = Number(clockMatch[1]);
    const minute = Number(clockMatch[2]);
    if (hour > 23 || minute > 59) return "";
    return `${pad(hour)}:${pad(minute)}`;
  }
  if (/^\d+(\.\d+)?$/.test(text)) {
    const number = Number(text);
    if (number >= 0 && number < 1) return clock(number * 1440);
    if (number > 20000 && number < 80000) return clock((number % 1) * 1440);
  }
  return "";
}

function plusHour(time) {
  const [hour, minute] = time.split(":").map(Number);
  return clock(hour * 60 + minute + 60);
}

function toEvent(record) {
  if (isOff(record.start) || isOff(record.end)) return null;
  let title = String(record.title || "").trim();
  if (/^ejemplo\b/i.test(title)) return null;
  const date = parseDate(record.date);
  if (!date) return null;
  const start = parseTime(record.start);
  if (!title) {
    if (!start) return null;
    title = "Trabajo";
  }
  if (!start) return { title, allDay: true, start: date, end: date, visibility: "shared" };
  const end = parseTime(record.end) || plusHour(start);
  return { title, allDay: false, start: `${date}T${start}`, end: `${date}T${end}`, visibility: "shared" };
}

function columnMap(rows) {
  const head = rows[0].map(norm);
  const known = head.some((cell) => HEADER[cell]);
  if (!known) {
    const sample = rows.find((row) => row.some((cell) => String(cell || "").trim())) || [];
    if (looksWeekday(sample[0]) && parseDate(sample[1])) return { map: ["weekday", "date", "start", "end", "title"], body: rows };
    return { map: ["date", "start", "end", "title"], body: rows };
  }
  const map = head.map((cell, index) => {
    const key = HEADER[cell] || "";
    if (key !== "weekday") return key;
    const sample = rows.slice(1).find((row) => String(row[index] || "").trim());
    return sample && parseDate(sample[index]) ? "date" : "weekday";
  });
  return { map, body: rows.slice(1) };
}

function eventsFromRows(rows) {
  if (!rows.length) return [];
  const { map, body } = columnMap(rows);
  const events = [];
  for (const row of body) {
    if (row.every((cell) => !String(cell || "").trim())) continue;
    const record = {};
    map.forEach((key, index) => { if (key && key !== "weekday") record[key] = row[index] || ""; });
    const event = toEvent(record);
    if (event) events.push(event);
  }
  return events;
}

export function rowsFromCsv(text) {
  const source = String(text || "").replace(/^\uFEFF/, "");
  const lines = source.split(/\r?\n/).filter((line) => line.trim());
  if (!lines.length) return [];
  const delim = lines[0].includes(";") ? ";" : (lines[0].includes("\t") ? "\t" : ",");
  return eventsFromRows(lines.map((line) => splitCsv(line, delim)));
}

function sharedStrings(xml) {
  return xml.split(/<si\b[^>]*>/i).slice(1).map((block) => {
    const end = block.search(/<\/si>/i);
    const body = end >= 0 ? block.slice(0, end) : block;
    return [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((match) => decodeXml(match[1])).join("");
  });
}

function rowsFromSheetXml(xml, strings) {
  const rows = new Map();
  for (const match of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    const attrs = match[1];
    const ref = /r="([A-Z]+)(\d+)"/.exec(attrs);
    if (!ref) continue;
    const type = /t="([^"]+)"/.exec(attrs)?.[1] || "";
    const body = match[2] || "";
    let value = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "";
    if (type === "s") value = strings[Number(value)] || "";
    else if (type === "inlineStr") value = [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((item) => decodeXml(item[1])).join("");
    else value = decodeXml(value);
    const index = Number(ref[2]);
    const row = rows.get(index) || [];
    row[ref[1].charCodeAt(0) - 65] = value;
    rows.set(index, row);
  }
  return [...rows.keys()].sort((a, b) => a - b).map((index) => rows.get(index).map((cell) => cell ?? ""));
}

async function inflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function readZip(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const files = new Map();
  let offset = 0;
  while (offset + 30 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
    const method = view.getUint16(offset + 8, true);
    const compSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const name = new TextDecoder().decode(bytes.subarray(nameStart, nameStart + nameLen));
    const dataStart = nameStart + nameLen + extraLen;
    const compressed = bytes.subarray(dataStart, dataStart + compSize);
    let data = compressed;
    if (method === 8) data = await inflateRaw(compressed);
    else if (method !== 0) throw new Error("Esa hoja no se puede leer.");
    files.set(name, new TextDecoder().decode(data));
    offset = dataStart + compSize;
  }
  return files;
}

export async function rowsFromXlsx(buffer) {
  const files = await readZip(buffer);
  const sheet = files.get("xl/worksheets/sheet1.xml");
  if (!sheet) throw new Error("La hoja no tiene una primera página.");
  const strings = sharedStrings(files.get("xl/sharedStrings.xml") || "");
  return eventsFromRows(rowsFromSheetXml(sheet, strings));
}

export async function rowsFromFile(file) {
  const name = String(file.name || "").toLowerCase();
  if (name.endsWith(".xlsx")) return rowsFromXlsx(await file.arrayBuffer());
  return rowsFromCsv(await file.text());
}
