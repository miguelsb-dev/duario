# Duario

**Shared household agenda in the browser — desktop and mobile, one URL, no store install.**

Duario is a small, intentional product: a private calendar for two (or a few) people who live together. Natural-language events in Spanish, personal layers, locked notes, and a lock screen so the same host can expose other public sites without exposing the agenda.

<p align="center">
  <img src="docs/agenda-locked.png" alt="Duario lock screen" width="720" />
</p>

<p align="center">
  <img src="docs/agenda-month.png" alt="Duario month view (sample data redacted)" width="720" />
</p>

---

## Why it exists

Most calendar apps are either too heavy for a couple’s day-to-day, or too public for personal life. Duario sits in between:

- Opens as a **web app** (and installable APK / home-screen wrapper that loads the same origin)
- Syncs through a **single Node server** — no SaaS account, no third-party calendar sync
- Protects content with an **access code**, rate limiting, and session cookies
- Speaks Spanish the way people type: `cena el viernes a las 21`, `gym cada lunes 8h`

---

## Product surface

| Area | What you get |
| --- | --- |
| Views | Month · week · day · list · tasks |
| Capture | Natural-language parsing, recurrence, all-day ranges |
| Layers | Shared + personal calendars, hide per device |
| Privacy | Household access code · optional per-person lock for private notes |
| Media | Photos, PDF, short video on events/tasks |
| Import | CSV / Excel shift sheets → calendar |
| UX | Five themes, quiet hours, local reminders |

Event titles in the month screenshot above are **placeholder pills** — production data never ships in this repository.

---

## Architecture

```
browser (vanilla ES modules)
        │  HTTPS
        ▼
Node HTTP server (server.mjs)
        │
        ├─ /api/*     auth + mutate + files
        ├─ static     public/*
        └─ data/      agenda.json · backups · uploads
```

| Layer | Stack |
| --- | --- |
| UI | HTML · CSS · vanilla JS modules (no React/Vue build step) |
| Server | Node.js ≥ 18, zero npm runtime dependencies |
| Persistence | Atomic JSON writes + rolling backups |
| Crypto | SHA-256 access codes · scrypt + AES for sealed personal content |
| Auth | Header-based code · HttpOnly session cookie · IP rate limits |

The intentional constraint: **one deployable folder**. Easy to host on a small VPS or PaaS (this project runs in production on alwaysdata).

---

## Security model (high level)

- Access code is stored **salted + hashed** server-side — never embedded in HTML/JS
- Failed unlocks are **rate-limited per IP** with escalating lockouts
- Attachments under `/api/file/*` require a valid session or code
- `localStorage` on *your* device may remember the code after unlock; a cold visitor only sees the lock screen
- This repo contains **no** production `agenda.json`, uploads, or secrets

---

## Quick start

```bash
git clone https://github.com/miguelsb-dev/duario.git
cd duario
node server.mjs
```

Open `http://localhost:4177`. On first run, create the household and set an access code (**≥ 8 characters**).

```bash
npm start   # same as node server.mjs
```

Data lands in `data/` (gitignored). Copy that folder to back up a live agenda.

---

## Project layout

```
duario/
├── server.mjs          HTTP API + static hosting
├── lib/privacy.js      Access codes, sealing, domain ops
├── public/             App shell (app, styles, parsers)
├── data/               Runtime state (local only)
└── docs/               README screenshots
```

---

## Design notes

Typography mixes a display serif for dates with a clean geometric sans for UI. Themes are first-class (warm yellow, wine, vintage light/dark, black) — not an afterthought dark-mode toggle. Motion stays minimal; hierarchy comes from type and whitespace.

Built as a portfolio-grade personal tool: shippable, readable source, no framework fashion debt.

---

## License

MIT — see [`LICENSE`](LICENSE).

---

<p align="center">
  <strong>Duario</strong> · agenda compartida, hecha con cuidado.
</p>
