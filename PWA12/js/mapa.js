// =====================================================================
// mapa.js · Mapa offline con Leaflet + teselas de OpenStreetMap
// Cómo funciona sin internet:
//   - Leaflet está descargado en /vendor (no depende de un CDN).
//   - Cada tesela (imagen 256x256 del mapa) que se ve queda guardada por el
//     service worker con Cache First. Sin red, el mapa se arma desde el caché.
//   - "Guardar zona" descarga a propósito las teselas del área visible
//     (zoom actual y dos niveles más) antes de salir a la montaña.
// =====================================================================

const Mapa = (() => {
  const URL_TESELAS = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  const MAX_TESELAS_ZONA = 250; // límite por descarga (política de uso de OpenStreetMap)

  const TIPOS = {
    inicio: { icono: "🚩", texto: "Inicio / salida" },
    mirador: { icono: "🔭", texto: "Mirador" },
    agua: { icono: "💧", texto: "Agua" },
    refugio: { icono: "🏠", texto: "Refugio" },
    campamento: { icono: "⛺", texto: "Campamento" },
    peligro: { icono: "⚠️", texto: "Peligro" },
    otro: { icono: "📍", texto: "Otro" },
  };

  let mapa, capaBase, capaMios, marcadorYo, circuloPrecision;

  function iniciar(idContenedor, centro) {
    mapa = L.map(idContenedor, { zoomControl: true }).setView([centro.lat, centro.lng], centro.zoom || 14);
    L.tileLayer(URL_TESELAS, {
      maxZoom: 18,
      crossOrigin: true, // respuesta CORS (no opaca): el SW la puede guardar sin inflar la cuota
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(mapa);
    capaBase = L.layerGroup().addTo(mapa);
    capaMios = L.layerGroup().addTo(mapa);
    return mapa;
  }

  function icono(tipo, mio) {
    const t = TIPOS[tipo] || TIPOS.otro;
    return L.divIcon({
      className: "pin " + (mio ? "pin-mio" : "pin-base"),
      html: `<span>${t.icono}</span>`,
      iconSize: [34, 34],
      iconAnchor: [17, 17],
      popupAnchor: [0, -16],
    });
  }

  // Puntos que vienen del JSON (Network First)
  function pintarBase(puntos) {
    capaBase.clearLayers();
    puntos.forEach((p) => {
      L.marker([p.lat, p.lng], { icon: icono(p.tipo, false) })
        .bindPopup(`<b>${escapar(p.nombre)}</b><br>${escapar(p.nota || "")}`)
        .addTo(capaBase);
    });
  }

  // Puntos de la bitácora (IndexedDB)
  function pintarMios(registros) {
    capaMios.clearLayers();
    registros.forEach((r) => {
      const marcador = L.marker([r.lat, r.lng], { icon: icono(r.tipo, true) }).addTo(capaMios);
      marcador.bindPopup(() => {
        const div = document.createElement("div");
        div.className = "popup";
        div.innerHTML = `<b>${escapar(r.nombre)}</b><br><small>${new Date(r.fecha).toLocaleString("es-MX")}</small>`;
        if (r.foto) {
          const img = document.createElement("img");
          img.src = URL.createObjectURL(r.foto);
          img.onload = () => URL.revokeObjectURL(img.src);
          div.appendChild(img);
        }
        if (r.nota) div.insertAdjacentHTML("beforeend", `<p>${escapar(r.nota)}</p>`);
        return div;
      });
    });
  }

  function mostrarPosicion(lat, lng, precision) {
    if (!marcadorYo) {
      circuloPrecision = L.circle([lat, lng], { radius: precision, weight: 1, color: "#2b7de9", fillOpacity: 0.12 }).addTo(mapa);
      marcadorYo = L.circleMarker([lat, lng], { radius: 8, color: "#fff", weight: 3, fillColor: "#2b7de9", fillOpacity: 1 })
        .bindTooltip("Tú").addTo(mapa);
    } else {
      marcadorYo.setLatLng([lat, lng]);
      circuloPrecision.setLatLng([lat, lng]).setRadius(precision);
    }
  }

  function centrar(lat, lng, zoom) { mapa.setView([lat, lng], zoom || Math.max(mapa.getZoom(), 16)); }
  function ajustarTamano() { if (mapa) mapa.invalidateSize(); }

  // ---------- Descargar la zona visible para usarla sin red ----------
  // Conversión lat/lng -> número de tesela (fórmula estándar "slippy map")
  const teselaX = (lng, z) => Math.floor(((lng + 180) / 360) * 2 ** z);
  const teselaY = (lat, z) => {
    const r = (lat * Math.PI) / 180;
    return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
  };

  function teselasDeLaZona() {
    const b = mapa.getBounds();
    const zoomInicial = mapa.getZoom();
    const urls = [];
    for (let z = zoomInicial; z <= Math.min(zoomInicial + 2, 17); z++) {
      const x1 = teselaX(b.getWest(), z), x2 = teselaX(b.getEast(), z);
      const y1 = teselaY(b.getNorth(), z), y2 = teselaY(b.getSouth(), z);
      const delNivel = [];
      for (let x = x1; x <= x2; x++)
        for (let y = y1; y <= y2; y++)
          delNivel.push(URL_TESELAS.replace("{z}", z).replace("{x}", x).replace("{y}", y));
      if (urls.length + delNivel.length > MAX_TESELAS_ZONA) break; // no pasar del límite
      urls.push(...delNivel);
    }
    return urls;
  }

  // Cada fetch pasa por el service worker, que guarda la tesela (Cache First)
  async function guardarZona(alAvanzar) {
    const urls = teselasDeLaZona();
    let hechas = 0, fallidas = 0;
    const descargar = async (url) => {
      try { const r = await fetch(url, { mode: "cors" }); if (!r.ok) fallidas++; }
      catch { fallidas++; }
      alAvanzar(++hechas, urls.length);
    };
    for (let i = 0; i < urls.length; i += 4) await Promise.all(urls.slice(i, i + 4).map(descargar));
    return { total: urls.length, fallidas };
  }

  async function teselasGuardadas() {
    if (!("caches" in window)) return 0;
    const cache = await caches.open("ruta-mapa");
    return (await cache.keys()).length;
  }

  function escapar(txt) {
    return String(txt).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  return { TIPOS, iniciar, pintarBase, pintarMios, mostrarPosicion, centrar, ajustarTamano, guardarZona, teselasGuardadas, escapar };
})();
