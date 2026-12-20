# Prototipo técnico de video: evaluación y decisiones

Ruta: `prototipo/index.html` (en Pages: `https://joepe0747.github.io/radar-editor/prototipo/`).

## Objetivo del prototipo (primer entregable)
1. Importar videos y **identificar** contenedor, codecs, resolución, fps, audio e índice (`moov`).
2. **Medir** la capacidad real del dispositivo (núcleos, WebCodecs, codificación por hardware o software).
3. Generar una **exportación de prueba** y decir con honestidad qué tipo de conversión fue.

La edición multipista viene después, sobre esta base.

## Qué se implementó
- `prototipo/probe.mjs`: lee las cajas MP4/MOV sin decodificar nada. Probado en Node con el video de muestra: detecta H.264 High 1280×720, 30 fps, AAC mono 48 kHz, y que el índice está al final del archivo. Coincide con lo que dice `ffprobe`.
- `prototipo/index.html`: importa, muestra la identificación, mide el codificador (720p H.264, con preferencia de hardware y de software) y exporta 10 segundos recodificados con `mp4-muxer` 5.2.2 (verificado en npm: exporta `Muxer` y `ArrayBufferTarget`).

**No verificado todavía:** la página no se probó en un navegador ni en el celular. Solo se comprobó la sintaxis y el análisis de archivos.

## Opciones evaluadas

| Opción | Calidad | Velocidad en el celular | Formatos | Costo | Decisión |
|---|---|---|---|---|---|
| Copiar el flujo sin recodificar (remux con `mp4box.js` + `mp4-muxer`) | Idéntica | Muy rápida (no decodifica) | Solo MP4/MOV con H.264/AAC | Bajo | **Siguiente paso** |
| Recodificar con WebCodecs (`VideoEncoder`) | Con pérdida | Depende del codificador del equipo | Cualquiera que el navegador decodifique | Medio | **Prototipo actual** |
| `ffmpeg.wasm` para cualquier formato | Con pérdida (o copia si se pide) | Lenta: un solo hilo, librería de ~30 MB | Casi todos | Alto | Solo como respaldo para importar |
| Codificación en la nube o en PC | Según configuración | Rápida | Todos | Alto; contradice "el video no sale del celular" | Descartada por ahora |
| App nativa (Media3 Transformer / MediaCodec) | Según configuración | La mejor del grupo en Android | Todos los que Android soporte | Alto: reescritura en Android Studio | Destino para competir en Play Store |

## Regla de etiquetado (obligatoria en la app)
- **Flujo original:** el video se copia sin tocar nada. Se muestra como "Flujo original".
- **Sin pérdida de video:** cambia solo el contenedor y el códec se mantiene. Se muestra como "Sin pérdida de video". Solo se usa si el flujo de video es idéntico, comprobado por la lectura del archivo.
- **Recomprimido:** se vuelve a codificar. Se muestra como "Recomprimido (con pérdida)".

Nunca se llama "sin pérdida" a una conversión que descarta información. La función `clasificarSalida` en `probe.mjs` aplica esta regla.

## Límites conocidos del prototipo
- Sin audio en la exportación de prueba.
- Sin copia directa del flujo (remux): pendiente.
- Los cuadros que el codificador no alcanza se descartan. El panel lo informa.
- Las mediciones de hardware dependen de cada celular. Chrome no informa si usó el codificador de hardware, solo si lo acepta.

## Próximos pasos
1. Probar `prototipo/` en el A04 con 3 videos distintos (celular, WhatsApp, descarga de web) y registrar los resultados.
2. Si el remux funciona, agregar la copia del flujo original para MP4/MOV con H.264/AAC.
3. Recién después: edición multipista sobre esta base.
