// =====================================================================
// server.js · Servidor mínimo para la demostración (sin dependencias)
//   node server.js        ->  http://localhost:8080
// - Sirve los archivos de la PWA (localhost cuenta como "seguro": SW, GPS y cámara funcionan).
// - POST /api/bitacora   recibe { registros: [...] } y los guarda en servidor/bitacora.json
// - GET  /api/bitacora   devuelve lo recibido (sin fotos) para comprobar la sincronización
// =====================================================================

const http = require("http");
const fs = require("fs");
const path = require("path");

const PUERTO = process.env.PORT || 8080;
const RAIZ = __dirname;
const ARCHIVO = path.join(RAIZ, "servidor", "bitacora.json");
const TIPOS = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon",
};

function leerBitacora() {
  try { return JSON.parse(fs.readFileSync(ARCHIVO, "utf8")); } catch { return []; }
}

function responderJSON(res, codigo, datos) {
  res.writeHead(codigo, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(datos));
}

http.createServer((req, res) => {
  const ruta = decodeURIComponent(new URL(req.url, "http://x").pathname);

  // ---------- API de sincronización ----------
  if (ruta === "/api/bitacora" && req.method === "POST") {
    let cuerpo = "";
    req.on("data", (trozo) => {
      cuerpo += trozo;
      if (cuerpo.length > 50e6) req.destroy(); // 50 MB máx.
    });
    req.on("end", () => {
      try {
        const { registros } = JSON.parse(cuerpo);
        if (!Array.isArray(registros)) throw new Error("falta 'registros'");
        const guardados = leerBitacora();
        const porId = new Map(guardados.map((r) => [r.id, r]));
        registros.forEach((r) => porId.set(r.id, { ...r, estado: "sincronizado", recibido: new Date().toISOString() }));
        fs.mkdirSync(path.dirname(ARCHIVO), { recursive: true });
        fs.writeFileSync(ARCHIVO, JSON.stringify([...porId.values()], null, 2));
        console.log(`Sincronizados ${registros.length} registro(s)`);
        responderJSON(res, 200, { ids: registros.map((r) => r.id) });
      } catch (err) {
        responderJSON(res, 400, { error: err.message });
      }
    });
    return;
  }
  if (ruta === "/api/bitacora" && req.method === "GET") {
    return responderJSON(res, 200, leerBitacora().map(({ foto, ...r }) => ({ ...r, tieneFoto: !!foto })));
  }

  // ---------- Archivos estáticos ----------
  const archivo = path.join(RAIZ, ruta === "/" ? "index.html" : ruta);
  if (!archivo.startsWith(RAIZ) || archivo.startsWith(path.join(RAIZ, "servidor"))) {
    res.writeHead(403); return res.end("Prohibido");
  }
  fs.readFile(archivo, (err, datos) => {
    if (err) { res.writeHead(404); return res.end("No encontrado"); }
    res.writeHead(200, { "Content-Type": TIPOS[path.extname(archivo)] || "application/octet-stream" });
    res.end(datos);
  });
}).listen(PUERTO, () => console.log(`Ruta Segura en http://localhost:${PUERTO}`));
