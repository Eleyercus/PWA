# PWA12 · Ruta Segura (Opción A)

Proyecto final — Certificación de Producción PWA. Senderismo en montaña **sin señal**:
puntos de interés con **foto** y **GPS**, **mapa offline** y **bitácora sincronizable**.

## Cómo correrla

```bash
cd PWA12
node server.js
```

Abrir `http://localhost:8080`. `localhost` cuenta como contexto seguro, así que el service worker, el GPS y la cámara funcionan. El servidor también recibe la sincronización (`POST /api/bitacora`) y la guarda en `servidor/bitacora.json`.

En GitHub Pages (HTTPS) todo funciona igual **menos el envío al servidor**: los registros se quedan como «Pendiente» y se pueden respaldar con «Exportar JSON».

## Los cuatro pilares y dónde están

| Pilar | Qué pide la rúbrica | Dónde está |
|---|---|---|
| 1. Instalabilidad | manifest sin errores: `display: "standalone"`, `short_name`, colores, íconos | `manifest.json`, `icons/` (192, 512 y 512 *maskable*) |
| 2. Service Worker | precarga en `install`, limpieza en `activate`, **Cache First** y **Network First** en `fetch` | `sw.js` |
| 3. Persistencia y red | datos JSON con sincronización local | `js/db.js` (IndexedDB), `sincronizar()` en `js/app.js`, `data/puntos-base.json` |
| 4. API de hardware | sensor nativo real | **Geolocation** (GPS, `watchPosition` / `getCurrentPosition`) y **cámara** (`<input capture="environment">`) en `js/app.js` |

### Estrategias de caché (`sw.js`)
- **Cache First** → App Shell (HTML, CSS, JS, Leaflet, íconos) y **teselas del mapa**. Lo que no cambia se sirve del caché al instante, con o sin red.
- **Network First** → `data/puntos-base.json` (puntos base y teléfonos de emergencia). Se prefiere la versión más nueva; sin red se usa la última guardada.
- `POST /api/bitacora` no se cachea: va directo a la red.

### Flujo de sincronización
1. Al guardar un punto se crea un objeto JSON con `estado: "pendiente"` en IndexedDB.
2. Al volver la red (evento `online`), al abrir la app o con el botón «Sincronizar», se envían los pendientes por `fetch POST` (la foto viaja como *data URL*).
3. El servidor responde con los `ids` que guardó y solo esos pasan a `"sincronizado"`. Si algo falla, nada se pierde: siguen pendientes.

## Prueba de Fuego (cómo demostrarla)
1. **Instalación** — DevTools › Application › Manifest: sin errores; aparece el botón «Instalar».
2. **Modo avión** — Antes de la demo abre el mapa en la zona y presiona «Guardar esta zona». Luego Network › *Offline* y **F5**: la app abre, se ve el mapa guardado, los puntos base y la bitácora. En Application › Cache Storage se ven `ruta-shell-v1`, `ruta-datos-v1` y `ruta-mapa`.
3. **Persistencia** — Sin conexión, crea un punto (foto + GPS), cierra la pestaña y vuelve a abrir: el punto sigue ahí (Application › IndexedDB › `ruta-segura` › `bitacora`). Quita *Offline*: el estado pasa a «Sincronizado» y aparece en `http://localhost:8080/api/bitacora`.
4. **Defensa oral** — ver preguntas abajo.

> En una laptop sin GPS, Chrome usa la ubicación por Wi-Fi; también se puede simular en DevTools › ⋮ › More tools › **Sensors** › Location.

## Preguntas probables de la defensa
- **¿Por qué IndexedDB y no localStorage?** localStorage solo guarda texto (~5 MB) y es síncrono; las fotos lo llenan. IndexedDB guarda Blobs y objetos, es asíncrono y tiene mucho más espacio.
- **¿Qué hace `skipWaiting()` y `clients.claim()`?** El SW nuevo se activa sin esperar a que se cierren las pestañas y toma el control de las ya abiertas.
- **¿Por qué las teselas van en una caché sin versión?** Para que al publicar una versión nueva (v2) el `activate` no borre el mapa que el usuario ya descargó.
- **¿Por qué `crossOrigin: true` en Leaflet?** Así la respuesta de OpenStreetMap es CORS y no «opaca»; Chrome cuenta cada respuesta opaca como ~7 MB de cuota.
- **¿Qué pasa si no hay señal al sincronizar?** El `fetch` falla, el `catch` deja los registros como «pendiente» y se reintenta en el siguiente evento `online`.
- **¿Cómo se obtiene la ubicación?** `navigator.geolocation.getCurrentPosition` con `enableHighAccuracy: true` (usa el GPS del teléfono). Se guardan lat, lng, precisión en metros y altitud.
- **¿Por qué se reduce la foto?** Una foto de celular pesa 3–8 MB; con `<canvas>` se baja a máx. 1280 px en JPEG 80 % (~200 KB).

## Límites conocidos
- El mapa sin red solo muestra lo que ya se vio o se descargó con «Guardar zona» (máx. 250 teselas por descarga, por la política de uso de OpenStreetMap).
- Los puntos de `data/puntos-base.json` son de **ejemplo**; hay que poner los de la ruta real.
- Background Sync no se usa porque solo existe en Chromium; la sincronización ocurre con la app abierta.
