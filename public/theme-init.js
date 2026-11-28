try {
  const saved = JSON.parse(localStorage.getItem("agenda-prefs") || "{}");
  if (saved.theme) document.documentElement.dataset.theme = saved.theme;
} catch {
  /* la agenda sigue con el tema de partida */
}

let agendaMark;
function paintAgendaFavicon() {
  const draw = () => {
    const size = 64;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const style = getComputedStyle(document.documentElement);
    const plate = style.getPropertyValue("--accent").trim() || "#241c0a";
    const ink = style.getPropertyValue("--on-accent").trim() || "#f3e3a0";
    ctx.beginPath();
    ctx.roundRect(0, 0, size, size, 14);
    ctx.fillStyle = plate;
    ctx.fill();
    const layer = document.createElement("canvas");
    layer.width = size;
    layer.height = size;
    const g = layer.getContext("2d");
    g.drawImage(agendaMark, 0, 0, size, size);
    g.globalCompositeOperation = "source-in";
    g.fillStyle = ink;
    g.fillRect(0, 0, size, size);
    ctx.drawImage(layer, 0, 0);
    let link = document.querySelector('link[rel="icon"]');
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
    }
    link.type = "image/png";
    link.href = canvas.toDataURL("image/png");
  };
  if (agendaMark?.complete && agendaMark.naturalWidth) {
    draw();
    return;
  }
  agendaMark = new Image();
  agendaMark.onload = draw;
  agendaMark.src = "/logo-mark.png?v=12";
}
window.paintAgendaFavicon = paintAgendaFavicon;
paintAgendaFavicon();
