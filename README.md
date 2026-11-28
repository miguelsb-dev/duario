# Duario

**Agenda compartida en el navegador — ordenador y móvil, una sola URL, sin pasar por la tienda.**

Duario es un producto pequeño y deliberado: un calendario privado para dos (o unas pocas) personas que viven juntas. Eventos en español natural, capas personales, notas cerradas y pantalla de bloqueo, para poder compartir el mismo hosting con otras webs públicas sin enseñar la agenda.

<p align="center">
  <img src="docs/agenda-locked.png" alt="Pantalla de bloqueo de Duario" width="720" />
</p>

<p align="center">
  <img src="docs/agenda-month.png" alt="Vista mes de Duario (datos de ejemplo censurados)" width="720" />
</p>

---

## Para qué sirve

La mayoría de calendarios o pesan demasiado para el día a día de una pareja, o son demasiado públicos. Duario se queda en medio:

- Se abre como **web** (y como APK / acceso al inicio que carga el mismo origen)
- Sincroniza con un **servidor Node** — sin cuenta SaaS ni sync de terceros
- Protege el contenido con **código de acceso**, rate limiting y cookie de sesión
- Entiende español como se escribe: `cena el viernes a las 21`, `gym cada lunes 8h`

---

## Qué incluye

| Área | Qué hay |
| --- | --- |
| Vistas | Mes · semana · día · lista · tareas |
| Captura | Lenguaje natural, recurrencia, rangos de día completo |
| Capas | Calendarios compartidos y personales, ocultables por dispositivo |
| Privacidad | Código de la casa · candado opcional por persona para lo privado |
| Media | Fotos, PDF y vídeo corto en eventos/tareas |
| Importar | Hojas CSV / Excel de turnos → calendario |
| UX | Cinco temas, silencio de noche, avisos locales |

Los títulos del mes en la captura de arriba son **pastillas de ejemplo** — los datos reales no van en este repositorio.

---

## Arquitectura

```
navegador (módulos ES vanilla)
        │  HTTPS
        ▼
servidor HTTP Node (server.mjs)
        │
        ├─ /api/*     auth + mutaciones + archivos
        ├─ estáticos  public/*
        └─ data/      agenda.json · backups · subidas
```

| Capa | Stack |
| --- | --- |
| UI | HTML · CSS · JS vanilla (sin React/Vue ni build) |
| Servidor | Node.js ≥ 18, cero dependencias npm en runtime |
| Persistencia | Escrituras JSON atómicas + backups rotativos |
| Criptografía | Códigos con SHA-256 · scrypt + AES para lo sellado |
| Auth | Código por cabecera · cookie HttpOnly · límites por IP |

La restricción a propósito: **una carpeta desplegable**. Cabe en un VPS o PaaS pequeño.

---

## Seguridad (a alto nivel)

- El código se guarda **con salt + hash** en el servidor — nunca en el HTML/JS
- Los fallos de desbloqueo van **limitados por IP** con bloqueos crecientes
- Los adjuntos en `/api/file/*` exigen sesión o código válidos
- En *vuestro* dispositivo, `localStorage` puede recordar el código tras entrar; un visitante frío solo ve la pantalla de bloqueo
- Este repo **no** incluye `agenda.json` de producción, subidas ni secretos

---

## Arranque rápido

```bash
git clone https://github.com/miguelsb-dev/duario.git
cd duario
node server.mjs
```

Abre `http://localhost:4177`. En el primer arranque crea la casa y un código de acceso (**≥ 8 caracteres**).

```bash
npm start   # igual que node server.mjs
```

Los datos viven en `data/` (ignorado por git). Copia esa carpeta para respaldar una agenda en marcha.

---

## Estructura

```
duario/
├── server.mjs          API HTTP + estáticos
├── lib/privacy.js      Códigos, sellado, operaciones de dominio
├── public/             App (app, estilos, parsers)
├── data/               Estado en runtime (solo local)
└── docs/               Capturas del README
```

---

## Diseño

Tipografía con serif de display para las fechas y sans geométrica limpia para la UI. Los temas son de primera clase (amarillo, vino, vintage claro/oscuro, negro), no un dark mode a medias. Poco movimiento; la jerarquía la marcan el tipo y el espacio.

Hecho como herramienta personal de nivel portfolio: se puede desplegar, el código se lee, sin deuda de moda de frameworks.

---

## Licencia

MIT — ver [`LICENSE`](LICENSE).

---

<p align="center">
  <strong>Duario</strong> · agenda compartida, hecha con cuidado.
</p>
