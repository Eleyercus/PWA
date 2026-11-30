// =====================================================================
// db.js · Persistencia local con IndexedDB
// Por qué IndexedDB y no localStorage:
//   - localStorage solo guarda texto y ~5 MB; unas cuantas fotos lo llenan.
//   - IndexedDB guarda objetos y Blobs (las fotos tal cual) y su límite es mucho mayor.
// Cada registro de la bitácora es un objeto JSON:
//   { id, nombre, tipo, nota, lat, lng, precision, altitud, fecha, foto (Blob), estado }
//   estado = "pendiente" (solo en el teléfono) | "sincronizado" (ya se envió al servidor)
// =====================================================================

const DB = (() => {
  const NOMBRE = "ruta-segura";
  const VERSION = 1;
  const TABLA = "bitacora";
  let conexion = null;

  function abrir() {
    if (conexion) return Promise.resolve(conexion);
    return new Promise((resolve, reject) => {
      const peticion = indexedDB.open(NOMBRE, VERSION);
      // Se ejecuta la primera vez (o al subir VERSION): crea la "tabla"
      peticion.onupgradeneeded = () => {
        const db = peticion.result;
        if (!db.objectStoreNames.contains(TABLA)) {
          const tabla = db.createObjectStore(TABLA, { keyPath: "id" });
          tabla.createIndex("estado", "estado");
        }
      };
      peticion.onsuccess = () => { conexion = peticion.result; resolve(conexion); };
      peticion.onerror = () => reject(peticion.error);
    });
  }

  // Ejecuta una operación sobre la tabla y devuelve su resultado como promesa
  async function operar(modo, fn) {
    const db = await abrir();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(TABLA, modo);
      const resultado = fn(tx.objectStore(TABLA));
      tx.oncomplete = () => resolve(resultado && resultado.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("Transacción cancelada"));
    });
  }

  return {
    guardar: (registro) => operar("readwrite", (t) => t.put(registro)),
    obtener: (id) => operar("readonly", (t) => t.get(id)),
    borrar: (id) => operar("readwrite", (t) => t.delete(id)),
    async todos() {
      const lista = await operar("readonly", (t) => t.getAll());
      return lista.sort((a, b) => b.fecha.localeCompare(a.fecha)); // más recientes primero
    },
    async pendientes() {
      return (await this.todos()).filter((r) => r.estado === "pendiente");
    },
  };
})();
