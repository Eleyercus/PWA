// =====================================================================
// app.js · Lógica de la interfaz
//   1. Registro del service worker e instalación
//   2. Estado de la red (en línea / sin conexión)
//   3. Hardware: GPS (Geolocation API) y cámara (input capture)
//   4. Guardar puntos en la bitácora (IndexedDB)
//   5. Sincronización: los registros "pendiente" se envían al volver la red
//   6. Exportar / importar la bitácora como JSON
// =====================================================================

const URL_SYNC = "api/bitacora";              // lo atiende server.js (node server.js)
const $ = (sel) => document.querySelector(sel);

let ultimaPosicion = null;   // última lectura del GPS
let fotoActual = null;       // Blob de la foto del formulario
let ubicacionForm = null;    // ubicación que se guardará con el punto
let datosBase = { puntos: [], emergencia: [], centro: { lat: 25.5927, lng: -99.9945, zoom: 14 } };

// ---------------------------------------------------------------------
// 1. Service worker + instalación
// ---------------------------------------------------------------------
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js")
      .then((reg) => console.log("SW registrado, alcance:", reg.scope))
      .catch((err) => console.error("Error al registrar el SW:", err));
  });
}

// Pide al navegador que no borre nuestros datos si se llena el almacenamiento
if (navigator.storage && navigator.storage.persist) navigator.storage.persist();

let eventoInstalar = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  eventoInstalar = e;
  $("#btn-instalar").hidden = false;
});
$("#btn-instalar").addEventListener("click", async () => {
  if (!eventoInstalar) return;
  eventoInstalar.prompt();
  await eventoInstalar.userChoice;
  eventoInstalar = null;
  $("#btn-instalar").hidden = true;
});
window.addEventListener("appinstalled", () => aviso("App instalada ✅"));

// ---------------------------------------------------------------------
// 2. Estado de la red
// ---------------------------------------------------------------------
function actualizarEstadoRed() {
  const enLinea = navigator.onLine;
  const el = $("#estado-red");
  el.textContent = enLinea ? "En línea" : "Sin conexión";
  el.className = "estado " + (enLinea ? "en-linea" : "sin-red");
}
window.addEventListener("online", () => {
  actualizarEstadoRed();
  aviso("Volvió la señal. Sincronizando…");
  sincronizar();                       // sincronización automática
});
window.addEventListener("offline", () => {
  actualizarEstadoRed();
  aviso("Sin señal: todo se sigue guardando en el teléfono.");
});

// ---------------------------------------------------------------------
// Navegación por pestañas
// ---------------------------------------------------------------------
document.querySelectorAll(".tabs button").forEach((boton) => {
  boton.addEventListener("click", () => mostrarVista(boton.dataset.vista));
});
function mostrarVista(id) {
  document.querySelectorAll(".vista").forEach((v) => v.classList.toggle("activa", v.id === id));
  document.querySelectorAll(".tabs button").forEach((b) => b.classList.toggle("activa", b.dataset.vista === id));
  if (id === "vista-mapa") setTimeout(Mapa.ajustarTamano, 50);   // Leaflet necesita recalcular al hacerse visible
  if (id === "vista-nuevo" && !ubicacionForm) obtenerUbicacionForm();
}

// ---------------------------------------------------------------------
// 3a. GPS (Geolocation API)
// ---------------------------------------------------------------------
const OPCIONES_GPS = { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 };

function seguirPosicion() {
  if (!("geolocation" in navigator)) return;
  // watchPosition: el navegador nos avisa cada vez que cambia la posición
  navigator.geolocation.watchPosition(
    (pos) => {
      ultimaPosicion = leerPosicion(pos);
      Mapa.mostrarPosicion(ultimaPosicion.lat, ultimaPosicion.lng, ultimaPosicion.precision);
    },
    (err) => console.warn("GPS:", err.message),
    { enableHighAccuracy: true, maximumAge: 10000 }
  );
}

function leerPosicion(pos) {
  return {
    lat: pos.coords.latitude,
    lng: pos.coords.longitude,
    precision: Math.round(pos.coords.accuracy),
    altitud: pos.coords.altitude != null ? Math.round(pos.coords.altitude) : null,
  };
}

function obtenerUbicacionForm() {
  const texto = $("#gps-texto");
  if (!("geolocation" in navigator)) { texto.textContent = "Este navegador no tiene GPS."; return; }
  texto.textContent = "Buscando satélites…";
  navigator.geolocation.getCurrentPosition(
    (pos) => { ubicacionForm = leerPosicion(pos); pintarUbicacionForm(); },
    (err) => {
      // Si falla la lectura nueva, se usa la última conocida
      if (ultimaPosicion) { ubicacionForm = { ...ultimaPosicion }; pintarUbicacionForm("(última conocida)"); }
      else texto.textContent = mensajeErrorGps(err);
    },
    OPCIONES_GPS
  );
}

function pintarUbicacionForm(extra = "") {
  const u = ubicacionForm;
  $("#gps-texto").innerHTML =
    `<b>${u.lat.toFixed(6)}, ${u.lng.toFixed(6)}</b><br>` +
    `<small>Precisión ±${u.precision} m${u.altitud != null ? ` · Altitud ${u.altitud} m` : ""} ${extra}</small>`;
}

function mensajeErrorGps(err) {
  if (err.code === 1) return "Permiso de ubicación denegado. Actívalo en el navegador.";
  if (err.code === 3) return "El GPS tardó demasiado. Sal a cielo abierto e intenta de nuevo.";
  return "No se pudo obtener la ubicación.";
}

$("#btn-gps").addEventListener("click", obtenerUbicacionForm);
$("#btn-ubicarme").addEventListener("click", () => {
  if (ultimaPosicion) Mapa.centrar(ultimaPosicion.lat, ultimaPosicion.lng);
  else aviso("Aún no hay ubicación GPS. Revisa el permiso de ubicación.");
});

// ---------------------------------------------------------------------
// 3b. Cámara: <input type="file" capture="environment">
// ---------------------------------------------------------------------
$("#input-foto").addEventListener("change", async (e) => {
  const archivo = e.target.files[0];
  if (!archivo) return;
  try {
    fotoActual = await reducirFoto(archivo, 1280, 0.8);
    const img = $("#foto-preview");
    if (img.src) URL.revokeObjectURL(img.src);
    img.src = URL.createObjectURL(fotoActual);
    img.hidden = false;
    $("#foto-texto").textContent = "📷 Cambiar foto";
  } catch {
    aviso("No se pudo leer la foto.");
  }
});

// Reduce la foto (las de un celular pesan 3-8 MB) a máx. 1280 px en JPEG
function reducirFoto(archivo, maxLado, calidad) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const escala = Math.min(1, maxLado / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * escala);
      canvas.height = Math.round(img.height * escala);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(img.src);
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject()), "image/jpeg", calidad);
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(archivo);
  });
}

// ---------------------------------------------------------------------
// 4. Guardar un punto en la bitácora
// ---------------------------------------------------------------------
Object.entries(Mapa.TIPOS).forEach(([valor, t]) => {
  $("#input-tipo").insertAdjacentHTML("beforeend", `<option value="${valor}">${t.icono} ${t.texto}</option>`);
});
$("#input-tipo").value = "mirador";

$("#form-punto").addEventListener("submit", async (e) => {
  e.preventDefault();
  const nombre = $("#input-nombre").value.trim();
  if (!nombre) { aviso("Escribe un nombre para el punto."); $("#input-nombre").focus(); return; }
  if (!ubicacionForm) { aviso("Falta la ubicación GPS. Presiona «Obtener ubicación»."); return; }

  const registro = {
    id: crypto.randomUUID ? crypto.randomUUID() : Date.now() + "-" + Math.random().toString(16).slice(2),
    nombre,
    tipo: $("#input-tipo").value,
    nota: $("#input-nota").value.trim(),
    ...ubicacionForm,                 // lat, lng, precision, altitud
    fecha: new Date().toISOString(),
    foto: fotoActual,                 // Blob o null
    estado: "pendiente",
  };

  try {
    await DB.guardar(registro);
  } catch (err) {
    aviso("No se pudo guardar: " + (err && err.name === "QuotaExceededError" ? "almacenamiento lleno." : err));
    return;
  }

  limpiarFormulario();
  await refrescarBitacora();
  aviso("Punto guardado en el teléfono ✅");
  mostrarVista("vista-mapa");
  Mapa.centrar(registro.lat, registro.lng);
  if (navigator.onLine) sincronizar();
});

function limpiarFormulario() {
  $("#form-punto").reset();
  $("#input-tipo").value = "mirador";
  fotoActual = null;
  ubicacionForm = null;
  const img = $("#foto-preview");
  if (img.src) URL.revokeObjectURL(img.src);
  img.removeAttribute("src");
  img.hidden = true;
  $("#foto-texto").textContent = "📷 Tomar foto";
  $("#gps-texto").textContent = "Sin ubicación todavía.";
}

// ---------------------------------------------------------------------
// Pintar la bitácora (lista + mapa + contadores)
// ---------------------------------------------------------------------
async function refrescarBitacora() {
  const registros = await DB.todos();
  const pendientes = registros.filter((r) => r.estado === "pendiente").length;

  $("#total-registros").textContent = registros.length;
  $("#total-pendientes").textContent = pendientes;
  $("#badge-pendientes").textContent = pendientes;
  $("#badge-pendientes").hidden = pendientes === 0;
  $("#lista-vacia").hidden = registros.length > 0;

  const lista = $("#lista-bitacora");
  lista.querySelectorAll("img").forEach((img) => URL.revokeObjectURL(img.src));
  lista.innerHTML = "";
  registros.forEach((r) => lista.appendChild(crearItem(r)));

  Mapa.pintarMios(registros);
}

function crearItem(r) {
  const t = Mapa.TIPOS[r.tipo] || Mapa.TIPOS.otro;
  const li = document.createElement("li");
  li.className = "item";
  li.innerHTML = `
    <div class="item-foto">${r.foto ? "" : t.icono}</div>
    <div class="item-info">
      <b>${Mapa.escapar(r.nombre)}</b>
      <small>${t.icono} ${t.texto} · ${new Date(r.fecha).toLocaleString("es-MX", { dateStyle: "short", timeStyle: "short" })}</small>
      <small class="mono">${r.lat.toFixed(5)}, ${r.lng.toFixed(5)} ±${r.precision} m</small>
      ${r.nota ? `<small>${Mapa.escapar(r.nota)}</small>` : ""}
      <span class="badge ${r.estado}">${r.estado === "pendiente" ? "Pendiente" : "Sincronizado"}</span>
    </div>
    <div class="item-acciones">
      <button class="btn btn-chico" data-accion="ver">Ver</button>
      <button class="btn btn-chico btn-peligro" data-accion="borrar">Borrar</button>
    </div>`;
  if (r.foto) {
    const img = document.createElement("img");
    img.src = URL.createObjectURL(r.foto);
    img.alt = "";
    li.querySelector(".item-foto").appendChild(img);
  }
  li.querySelector('[data-accion="ver"]').addEventListener("click", () => {
    mostrarVista("vista-mapa");
    Mapa.centrar(r.lat, r.lng, 17);
  });
  li.querySelector('[data-accion="borrar"]').addEventListener("click", async () => {
    if (!confirm(`¿Borrar «${r.nombre}» de la bitácora?`)) return;
    await DB.borrar(r.id);
    refrescarBitacora();
  });
  return li;
}

// ---------------------------------------------------------------------
// 5. Sincronización
// Los registros "pendiente" se envían como JSON al servidor. Si la respuesta
// es correcta, se marcan "sincronizado". Si no hay red o servidor, se quedan
// pendientes y se reintenta al volver la señal (evento "online") o al abrir la app.
// ---------------------------------------------------------------------
let sincronizando = false;

async function sincronizar(manual = false) {
  if (sincronizando) return;
  const info = $("#info-sync");
  const pendientes = await DB.pendientes();
  if (pendientes.length === 0) { if (manual) info.textContent = "Todo está sincronizado."; return; }
  if (!navigator.onLine) { info.textContent = `Sin conexión: ${pendientes.length} pendiente(s) se enviarán al volver la señal.`; return; }

  sincronizando = true;
  info.textContent = `Enviando ${pendientes.length} registro(s)…`;
  try {
    const cuerpo = await Promise.all(pendientes.map(aJSON));
    const resp = await fetch(URL_SYNC, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ registros: cuerpo }),
    });
    if (!resp.ok) throw new Error("El servidor respondió " + resp.status);
    const { ids } = await resp.json();          // el servidor confirma qué ids guardó
    for (const r of pendientes) {
      if (ids.includes(r.id)) await DB.guardar({ ...r, estado: "sincronizado", sincronizadoEn: new Date().toISOString() });
    }
    info.textContent = `✅ ${ids.length} registro(s) sincronizados (${new Date().toLocaleTimeString("es-MX")}).`;
  } catch (err) {
    info.textContent = `No se pudo sincronizar (${err.message}). Siguen guardados en el teléfono; usa «Exportar JSON» como respaldo.`;
  } finally {
    sincronizando = false;
    refrescarBitacora();
  }
}
$("#btn-sincronizar").addEventListener("click", () => sincronizar(true));

// Registro -> objeto JSON (la foto viaja como texto base64 "data URL")
async function aJSON(r) {
  return { ...r, foto: r.foto ? await blobADataURL(r.foto) : null };
}
function blobADataURL(blob) {
  return new Promise((resolve) => {
    const lector = new FileReader();
    lector.onload = () => resolve(lector.result);
    lector.readAsDataURL(blob);
  });
}

// ---------------------------------------------------------------------
// 6. Exportar / importar JSON
// ---------------------------------------------------------------------
$("#btn-exportar").addEventListener("click", async () => {
  const registros = await Promise.all((await DB.todos()).map(aJSON));
  const archivo = new Blob(
    [JSON.stringify({ app: "ruta-segura", exportado: new Date().toISOString(), registros }, null, 2)],
    { type: "application/json" }
  );
  const a = document.createElement("a");
  a.href = URL.createObjectURL(archivo);
  a.download = `bitacora-ruta-segura-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});

$("#input-importar").addEventListener("change", async (e) => {
  const archivo = e.target.files[0];
  e.target.value = "";
  if (!archivo) return;
  try {
    const datos = JSON.parse(await archivo.text());
    const lista = Array.isArray(datos) ? datos : datos.registros;
    if (!Array.isArray(lista)) throw new Error("formato no reconocido");
    let n = 0;
    for (const r of lista) {
      if (!r.id || !r.nombre || typeof r.lat !== "number" || typeof r.lng !== "number" || !r.fecha) continue;
      const foto = typeof r.foto === "string" && r.foto.startsWith("data:image/") ? await (await fetch(r.foto)).blob() : null;
      await DB.guardar({ ...r, foto, estado: r.estado === "sincronizado" ? "sincronizado" : "pendiente" });
      n++;
    }
    aviso(`${n} registro(s) importados.`);
    refrescarBitacora();
  } catch (err) {
    aviso("No se pudo importar: " + err.message);
  }
});

// ---------------------------------------------------------------------
// Mapa: guardar zona offline
// ---------------------------------------------------------------------
async function actualizarInfoMapa() {
  $("#info-mapa").textContent = `Teselas guardadas: ${await Mapa.teselasGuardadas()}`;
}
$("#btn-guardar-zona").addEventListener("click", async () => {
  if (!navigator.onLine) { aviso("Necesitas internet para descargar la zona."); return; }
  const boton = $("#btn-guardar-zona");
  boton.disabled = true;
  const { total, fallidas } = await Mapa.guardarZona((hechas, de) => {
    boton.textContent = `Descargando ${hechas}/${de}…`;
  });
  boton.disabled = false;
  boton.textContent = "⬇ Guardar esta zona para usarla sin red";
  aviso(fallidas ? `Zona guardada con ${fallidas} teselas fallidas de ${total}.` : `Zona guardada: ${total} teselas ✅`);
  actualizarInfoMapa();
});

// ---------------------------------------------------------------------
// SOS: teléfonos de emergencia y compartir ubicación
// ---------------------------------------------------------------------
function textoUbicacion() {
  if (!ultimaPosicion) return null;
  const { lat, lng, precision } = ultimaPosicion;
  return `Necesito ayuda. Mi ubicación: ${lat.toFixed(6)}, ${lng.toFixed(6)} (±${precision} m) ` +
    `https://www.openstreetmap.org/?mlat=${lat.toFixed(6)}&mlon=${lng.toFixed(6)}#map=17/${lat.toFixed(6)}/${lng.toFixed(6)}`;
}
$("#btn-sos").addEventListener("click", () => {
  const u = ultimaPosicion;
  $("#sos-ubicacion").textContent = u
    ? `Ubicación: ${u.lat.toFixed(6)}, ${u.lng.toFixed(6)} (±${u.precision} m)`
    : "Ubicación: sin lectura de GPS todavía.";
  $("#sos-telefonos").innerHTML = datosBase.emergencia
    .map((t) => `<li><a class="btn btn-sec" href="tel:${encodeURIComponent(t.telefono)}">📞 ${Mapa.escapar(t.nombre)} · ${Mapa.escapar(t.telefono)}</a></li>`)
    .join("");
  $("#dialogo-sos").showModal();
});
$("#btn-compartir-ubicacion").addEventListener("click", async () => {
  const texto = textoUbicacion();
  if (!texto) { aviso("Aún no hay ubicación GPS."); return; }
  try {
    if (navigator.share) await navigator.share({ title: "Ruta Segura · SOS", text: texto });
    else { location.href = "sms:?&body=" + encodeURIComponent(texto); }
  } catch { /* el usuario canceló */ }
});

// ---------------------------------------------------------------------
// Avisos
// ---------------------------------------------------------------------
let temporizadorAviso;
function aviso(msg) {
  const el = $("#aviso");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(temporizadorAviso);
  temporizadorAviso = setTimeout(() => (el.hidden = true), 3500);
}

// ---------------------------------------------------------------------
// Arranque
// ---------------------------------------------------------------------
async function iniciar() {
  actualizarEstadoRed();
  try {
    const resp = await fetch("data/puntos-base.json"); // Network First en el SW
    const json = await resp.json();
    if (json && Array.isArray(json.puntos)) datosBase = { ...datosBase, ...json };
  } catch (err) {
    console.warn("Sin datos base:", err);
  }
  Mapa.iniciar("mapa", datosBase.centro);
  Mapa.pintarBase(datosBase.puntos);
  await refrescarBitacora();
  seguirPosicion();
  actualizarInfoMapa();
  sincronizar();
}
iniciar();
