import { aFaststart } from './faststart.mjs';
import { guardar, leer, borrar, borrarTodo, pedirPersistencia } from './persistencia.mjs';
import { parsearGuion, claveClip, claveImagen } from './guion.mjs';
// Radar Editor · recorte de persona (RVM, ONNX Runtime Web) + fondo + capas + brillo/contraste/nitidez
// + formatos de salida (9:16 y 16:9) + encuadre + zonas seguras.
// Todo corre en el navegador. El video no se sube a ningún servidor.

const $ = (id) => document.getElementById(id);

// ---------- registro de errores y diagnóstico (se ve dentro de la app, sin consola) ----------
const registro = [];
function anotar(tipo, texto) {
  registro.push(`${new Date().toLocaleTimeString()} ${tipo}: ${texto}`);
  if (registro.length > 200) registro.shift();
  const d = document.getElementById('diag');
  if (d && !d.hidden) actualizarDiagnostico();
}
const _consoleError = console.error.bind(console);
const _consoleWarn = console.warn.bind(console);
console.error = (...a) => { anotar('ERROR', a.map(String).join(' ')); _consoleError(...a); };
console.warn = (...a) => { anotar('AVISO', a.map(String).join(' ')); _consoleWarn(...a); };
window.addEventListener('error', (e) => anotar('ERROR', `${e.message} (${e.filename || ''}:${e.lineno || ''})`));
window.addEventListener('unhandledrejection', (e) => anotar('ERROR', 'promesa: ' + ((e.reason && e.reason.message) || e.reason)));

const FONDOS = [
  { id: 'defensas-oscuro-horizontal', src: 'fondos/defensas-oscuro-horizontal.jpg', label: 'Defensas · oscuro (horizontal)' },
  { id: 'defensas-oscuro-vertical',   src: 'fondos/defensas-oscuro-vertical.jpg',   label: 'Defensas · oscuro (vertical)' },
  { id: 'pymes-claro-horizontal',     src: 'fondos/pymes-claro-horizontal.jpg',     label: 'Pymes · claro (horizontal)' },
  { id: 'pymes-claro-vertical',       src: 'fondos/pymes-claro-vertical.jpg',       label: 'Pymes · claro (vertical)' },
];

// Formatos de salida. Los vertical sirven para Shorts, Reels, TikTok y Estados de WhatsApp.
const FORMATOS = {
  vertical:   { w: 1080, h: 1920 },
  horizontal: { w: 1920, h: 1080 },
};

// Tipografías de arranque (Google Fonts, cargadas en index.html). Se pueden sumar más.
const FUENTES = ['Anton', 'Bebas Neue', 'Oswald', 'Pacifico', 'Permanent Marker', 'Special Elite', 'Bangers', 'Righteous', 'Lobster', 'Oleo Script', 'Abril Fatface', 'Caveat'];

const STICKER_MANO = 'img/stickers/mano-celular-sticker.png';
const MAX_CAPAS = 10;
const PROC_LADO_MAX = 480;    // resolución del recorte (lado mayor). Más alto = mejor borde, más lento.

const canvas = $('preview');
const octx = canvas.getContext('2d', { willReadFrequently: true });
const origen = $('origen');
const zonaSeguraEl = $('zonaSegura');
const marcoEl = $('marco');

const bgCanvas = document.createElement('canvas');
const pCanvas = document.createElement('canvas');   // frame del video en resolución de proceso
const pCtx = pCanvas.getContext('2d', { willReadFrequently: true });
const fgCanvas = document.createElement('canvas');  // persona con alfa, en resolución de proceso
const fgCtx = fgCanvas.getContext('2d');

let session = null;
let motorUsado = 'wasm';      // 'webgpu' (GPU) o 'wasm' (CPU)
let rec = null;               // estados recurrentes del modelo (r1i..r4i)
let dsTensor = null;
let bgSrc = null;
let vw = 0, vh = 0;           // tamaño del video de entrada
let outW = 0, outH = 0;       // tamaño de salida según el formato
let procW = 0, procH = 0;
let seleccionado = FONDOS[0].id;
let busy = false;
let playing = false;
let tieneFg = false;
let recorder = null;
let chunks = [];
let audioCtx = null, mediaSrc = null, mediaDest = null;
let luzIntensidad = 0;        // 0 = sin mejora; se calcula al cargar el video según qué tan oscuro esté
let luzAnalizada = false;
const muestraLuz = document.createElement('canvas');
muestraLuz.width = 64; muestraLuz.height = 36;
const mLuzCtx = muestraLuz.getContext('2d', { willReadFrequently: true });

// ---------- capas ----------
// Orden: capas[0] es la de más abajo; la última es la de arriba.
// Posición (cx, cy) en fracción del cuadro de salida, centro de la capa.
// escala: para persona, multiplicador del tamaño de encuadre; para imagen, ancho en fracción del cuadro;
// para texto, tamaño de letra en fracción del ancho del cuadro.
let capas = [];
let capaSel = -1;
let idSeq = 1;
let arrastre = null;          // { offX, offY, moved } mientras se mueve una capa
let ignorarClick = false;

function setEstado(t) { $('estado').textContent = t; anotar('ESTADO', t); }

function estadoDiagnostico() {
  const info = {
    navegador: navigator.userAgent.slice(0, 140),
    motorRecorte: motorUsado,
    webgpu: !!navigator.gpu,
    video: origen.src ? {
      readyState: origen.readyState,
      muted: origen.muted,
      volume: origen.volume,
      paused: origen.paused,
      tiempo: origen.currentTime.toFixed(2),
      error: origen.error ? `${origen.error.code} ${origen.error.message || ''}` : null,
      codecH264: origen.canPlayType('video/mp4; codecs="avc1.42E01E, mp4a.40.2"') || 'no',
    } : 'sin video',
    audioContext: audioCtx ? audioCtx.state : 'no creado',
    grabacionMime: (typeof MediaRecorder !== 'undefined') ? elegirMime() : 'sin MediaRecorder',
    capas: capas.length,
  };
  return JSON.stringify(info, null, 2);
}

function actualizarDiagnostico() {
  const d = document.getElementById('diag');
  if (!d) return;
  d.textContent = estadoDiagnostico() + '\n\n--- registro ---\n' + registro.join('\n');
}
function formatoActual() { return FORMATOS[$('formato').value] || FORMATOS.vertical; }
function encuadreActual() { return $('encuadre').value; }

// ---------- modelo ----------
// Prueba la GPU (WebGPU) si el navegador la ofrece; si no, usa la CPU (WASM).
// Si la GPU falla al crear la sesión, cae a la CPU sin romper nada.
async function asegurarModelo() {
  if (session) return;
  setEstado('Cargando modelo de recorte… (la primera vez tarda un poco)');
  const candidatos = navigator.gpu ? ['webgpu', 'wasm'] : ['wasm'];
  for (const ep of candidatos) {
    try {
      session = await ort.InferenceSession.create('model/rvm.onnx', { executionProviders: [ep] });
      motorUsado = ep;
      break;
    } catch (err) {
      console.warn(`No se pudo usar ${ep}:`, err);
    }
  }
  if (!session) throw new Error('No se pudo cargar el modelo de recorte en este navegador');
  dsTensor = new ort.Tensor('float32', new Float32Array([1.0]), [1]);
}

function estadosIniciales() {
  const z = () => new ort.Tensor('float32', new Float32Array(1), [1, 1, 1, 1]);
  rec = [z(), z(), z(), z()];
}

// ---------- fondos ----------
function pintarFondos() {
  const cont = $('fondos');
  cont.innerHTML = '';
  FONDOS.forEach((f) => {
    const b = document.createElement('button');
    b.className = f.id === seleccionado ? 'sel' : '';
    b.title = f.label;
    const im = document.createElement('img');
    im.src = f.src;
    im.alt = f.label;
    b.appendChild(im);
    b.onclick = async () => {
      seleccionado = f.id;
      fondoPropioActivo = false;
      await cargarFondo(f.src);
      pintarFondos();
      refrescarVista();
    };
    cont.appendChild(b);
  });
}

function cargarFondo(src) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.crossOrigin = 'anonymous';
    im.onload = () => { bgSrc = im; prepararFondo(); resolve(); };
    im.onerror = () => reject(new Error('No pude cargar el fondo'));
    im.src = src;
  });
}

// Recorta el fondo al tamaño de salida (cover), sin deformarlo.
function prepararFondo() {
  if (!bgSrc || !outW) return;
  bgCanvas.width = outW;
  bgCanvas.height = outH;
  const c = bgCanvas.getContext('2d');
  const s = Math.max(outW / bgSrc.width, outH / bgSrc.height);
  const w = bgSrc.width * s, h = bgSrc.height * s;
  c.drawImage(bgSrc, (outW - w) / 2, (outH - h) / 2, w, h);
}

// ---------- formato y encuadre ----------
// Calcula dónde se dibuja el video dentro del cuadro de salida.
// recortar: cubre todo el cuadro (se pierden bordes del video).
// encajar: entra completo, y el fondo de marca llena lo que sobra.
function rectanguloVideo() {
  const modo = encuadreActual();
  const escala = modo === 'recortar'
    ? Math.max(outW / vw, outH / vh)
    : Math.min(outW / vw, outH / vh);
  const dw = vw * escala, dh = vh * escala;
  return { dx: (outW - dw) / 2, dy: (outH - dh) / 2, dw, dh };
}

function aplicarFormato() {
  const f = formatoActual();
  outW = f.w;
  outH = f.h;
  canvas.width = outW;
  canvas.height = outH;
  // La guía de zonas seguras acompaña la proporción del formato elegido.
  marcoEl.dataset.formato = $('formato').value;
  prepararFondo();
  refrescarVista();
}

// ---------- guardado del proyecto (IndexedDB) ----------
let restaurando = false;
let restauracion = null;        // datos guardados, esperando a que el video esté listo
let guardadoTimer = null;
let nombreVideo = '';
let fondoPropioActivo = false;
let modoExportado = false;      // true: se edita un MP4 ya exportado (sin capa de persona ni recorte)
const hayPersona = () => capas.some((c) => c.tipo === 'persona');

function guardarProyectoSoon() {
  if (restaurando || !vw || modoExportado) return;
  clearTimeout(guardadoTimer);
  guardadoTimer = setTimeout(guardarProyecto, 600);
}

async function guardarProyecto() {
  if (restaurando || !vw || modoExportado) return;
  const proyecto = {
    formato: $('formato').value,
    encuadre: $('encuadre').value,
    fondo: seleccionado,
    fondoPropio: fondoPropioActivo,
    luz: $('mejorarLuz').checked,
    brillo: $('brillo').value,
    contraste: $('contraste').value,
    nitidez: $('nitidez').value,
    capaSel,
    capas: capas.map((c) => ({
      tipo: c.tipo, cx: c.cx, cy: c.cy, opacidad: c.opacidad, escala: c.escala,
      texto: c.texto, fuente: c.fuente, color: c.color, nombre: c.nombre,
      claveImg: c.claveImg,
    })),
  };
  try { await guardar('proyecto', proyecto); } catch (e) { anotar('ERROR', 'guardar proyecto: ' + e.message); }
}

async function guardarCuadrosProcesados(lista) {
  try {
    await guardar('cuadros', {
      procW, procH, luz: $('mejorarLuz').checked, nombre: nombreVideo, fps: FPS_PROC, blobs: lista,
    });
    anotar('INFO', `procesamiento guardado (${lista.length} cuadros)`);
  } catch (e) {
    anotar('ERROR', 'guardar procesamiento: ' + e.message);
  }
}

// Vuelve a poner en su lugar los controles, las capas y el fondo guardados.
async function aplicarRestauracion({ proyecto, cuadros }) {
  try {
    if (proyecto) {
      $('formato').value = proyecto.formato || $('formato').value;
      $('encuadre').value = proyecto.encuadre || $('encuadre').value;
      $('mejorarLuz').checked = proyecto.luz !== false;
      $('brillo').value = proyecto.brillo ?? 0;
      $('contraste').value = proyecto.contraste ?? 0;
      $('nitidez').value = proyecto.nitidez ?? 0;
      aplicarFormato();

      capas = [];
      for (const d of proyecto.capas || []) {
        const { tipo, claveImg, ...datos } = d;
        const c = nuevaCapa(tipo, datos);
        if (!c) break;
        if (tipo === 'imagen' && claveImg) {
          const img = await leer(claveImg).catch(() => undefined);
          if (img) { c.claveImg = claveImg; cargarImagenCapa(c, URL.createObjectURL(img.blob)); }
        }
      }
      capaSel = proyecto.capaSel ?? -1;
      pintarCapas();

      if (proyecto.fondoPropio) {
        const f = await leer('fondo').catch(() => undefined);
        if (f) { fondoPropioActivo = true; await cargarFondo(URL.createObjectURL(f.blob)); }
      } else {
        const f = FONDOS.find((x) => x.id === proyecto.fondo);
        if (f) { seleccionado = f.id; await cargarFondo(f.src); }
      }
      pintarFondos();
    }

    if (cuadros && cuadros.procW === procW && cuadros.procH === procH &&
        cuadros.luz === $('mejorarLuz').checked && cuadros.nombre === nombreVideo && cuadros.fps === FPS_PROC) {
      cuadrosFg = cuadros.blobs;
      setEstado('Video y proyecto restaurados. El procesamiento guardado está listo: tocá Ver.');
    } else {
      setEstado('Video y proyecto restaurados. Tocá Ver para procesar el video.');
    }
    refrescarVista();
    actualizarBarra();
  } catch (err) {
    anotar('ERROR', 'restaurar: ' + err.message);
    setEstado('No pude restaurar el proyecto guardado.');
  } finally {
    restaurando = false;
  }
}

// Al abrir la app: si hay un video guardado, lo vuelve a cargar con su proyecto.
async function restaurarTodo() {
  modoExportado = false;
  await cargarFondo(FONDOS[0].src).catch(() => {});
  const video = await leer('video').catch(() => undefined);
  if (!video) return;
  restaurando = true;
  nombreVideo = video.nombre;
  restauracion = {
    proyecto: await leer('proyecto').catch(() => undefined),
    cuadros: await leer('cuadros').catch(() => undefined),
  };
  // los controles tienen que estar listos antes de que se cargue el video
  if (restauracion.proyecto) {
    $('formato').value = restauracion.proyecto.formato || $('formato').value;
    $('encuadre').value = restauracion.proyecto.encuadre || $('encuadre').value;
  }
  setEstado('Restaurando tu último video…');
  engancharVideo();
  origen.src = URL.createObjectURL(new Blob([video.buf], { type: video.tipo || 'video/mp4' }));
  origen.load();
}

function engancharVideo() {
  origen.onloadedmetadata = () => prepararVideo();
  origen.onloadeddata = () => { analizarLuz(); refrescarVista(); actualizarBarra(); };
  origen.onseeked = () => { refrescarVista(); actualizarBarra(); };
  origen.ontimeupdate = () => { if (!playing) actualizarBarra(); };
  origen.onpause = () => actualizarBarra();
}

// ---------- editar un video ya exportado ----------
async function cargarExportado(f) {
  detener(true);
  invalidarProceso();
  restaurando = false;
  restauracion = null;
  modoExportado = true;
  nombreVideo = f.name;
  setEstado('Cargando el video exportado…');
  try {
    const r = aFaststart(await f.arrayBuffer());
    origen.src = URL.createObjectURL(new Blob([r.buf], { type: f.type || 'video/mp4' }));
  } catch (err) {
    anotar('ERROR', 'no pude copiar el video exportado: ' + err.message);
    origen.src = URL.createObjectURL(f);
  }
  luzAnalizada = false;
  engancharVideo();
  origen.load();
}

$('btnEditarExportado').onclick = () => $('editarExportado').click();
$('editarExportado').onchange = (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) cargarExportado(f);
};

// ---------- video de entrada ----------
function prepararVideo() {
  invalidarProceso();
  vw = origen.videoWidth;
  vh = origen.videoHeight;

  const pk = PROC_LADO_MAX / Math.max(vw, vh);
  procW = Math.round((vw * pk) / 8) * 8;
  procH = Math.round((vh * pk) / 8) * 8;
  pCanvas.width = procW; pCanvas.height = procH;
  fgCanvas.width = procW; fgCanvas.height = procH;

  tieneFg = false;
  if (modoExportado) {
    // el video exportado ya trae la persona recortada: va como fondo, sin capa de persona
    capas = [];
    const base = nuevaCapa('video', { nombre: 'Video exportado' });
    if (base) { capas.splice(capas.indexOf(base), 1); capas.unshift(base); capaSel = 0; }
    pintarCapas();
  } else {
    asegurarPersona();
  }
  aplicarFormato();
  $('vistaPrevia').disabled = false;
  $('grabar').disabled = false;
  setEstado(`Video listo: ${vw}×${vh}. Tocá Ver o Grabar.`);
  if (restauracion) {
    const r = restauracion;
    restauracion = null;
    aplicarRestauracion(r);
  } else {
    restaurando = false;
  }
}

// ---------- luz de la persona ----------
// Tabla de corrección: levanta las sombras (gamma < 1). Con intensidad 0 es identidad.
function tablaLuz(intensidad) {
  const gamma = 1 - 0.35 * intensidad;
  const t = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) t[v] = 255 * Math.pow(v / 255, gamma);
  return t;
}

// Mide el brillo promedio del primer cuadro: si el video es oscuro, la intensidad sube.
function analizarLuz() {
  if (luzAnalizada || !origen.videoWidth || origen.readyState < 2) return;
  mLuzCtx.drawImage(origen, 0, 0, 64, 36);
  const d = mLuzCtx.getImageData(0, 0, 64, 36).data;
  let suma = 0;
  for (let i = 0; i < d.length; i += 4) suma += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
  const media = suma / (64 * 36) / 255;
  luzIntensidad = Math.min(1, Math.max(0.2, (0.55 - media) * 2.2));
  luzAnalizada = true;
}

// ---------- barra y botón de reproducción ----------
function formatoTiempo(seg) {
  if (!isFinite(seg)) return '0:00';
  const m = Math.floor(seg / 60), s = Math.floor(seg % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function actualizarBarra() {
  const hayVideo = !!origen.src && vw > 0;
  $('barra').hidden = !hayVideo;
  $('btnPlay').hidden = !hayVideo || playing;
  $('btnPlayBarra').textContent = playing ? '❚❚' : '▶';
  const dur = origen.duration || 0;
  if (dur && !seekArrastrando) $('seek').value = origen.currentTime / dur;
  $('tiempo').textContent = `${formatoTiempo(origen.currentTime)} / ${formatoTiempo(dur)}`;
}
let seekArrastrando = false;

function alternarReproduccion() {
  if (playing) detener(false);
  else reproducir(false);
}

// ---------- recorte de la persona ----------
const FPS_PROC = 12;          // cuadros por segundo que se recortan y se guardan
let cuadrosFg = null;         // un WebP con alfa por cuadro, cuando el video ya está procesado
let procesando = false;
let cancelarProc = false;
const bitmapsFg = new Map();  // cuadros ya decodificados, listos para dibujar
const pidiendoFg = new Set();

// Recorta la persona del cuadro actual del video y la deja en fgCanvas (no dibuja la salida).
async function recortarCuadro() {
  pCtx.drawImage(origen, 0, 0, procW, procH);
  const data = pCtx.getImageData(0, 0, procW, procH).data;
  const n = procW * procH;
  const src = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    src[i] = data[p] / 255;
    src[n + i] = data[p + 1] / 255;
    src[2 * n + i] = data[p + 2] / 255;
  }

  const out = await session.run({
    src: new ort.Tensor('float32', src, [1, 3, procH, procW]),
    r1i: rec[0], r2i: rec[1], r3i: rec[2], r4i: rec[3],
    downsample_ratio: dsTensor,
  });
  rec = [out.r1o, out.r2o, out.r3o, out.r4o];

  const fgr = out.fgr.data;
  const pha = out.pha.data;
  const fd = fgCtx.createImageData(procW, procH);
  const f = fd.data;
  const luzI = $('mejorarLuz').checked ? luzIntensidad : 0;
  const lut = tablaLuz(luzI);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    f[p] = lut[(fgr[i] * 255) | 0];
    f[p + 1] = lut[(fgr[n + i] * 255) | 0];
    f[p + 2] = lut[(fgr[2 * n + i] * 255) | 0];
    f[p + 3] = pha[i] * 255;
  }
  fgCtx.putImageData(fd, 0, 0);
  if (luzI > 0) {
    // luz cálida de relleno sobre la cara; solo donde hay persona (source-atop)
    fgCtx.globalCompositeOperation = 'source-atop';
    const g = fgCtx.createRadialGradient(procW * 0.5, procH * 0.36, 0, procW * 0.5, procH * 0.36, procW * 0.6);
    g.addColorStop(0, `rgba(255, 226, 190, ${0.32 * luzI})`);
    g.addColorStop(1, 'rgba(255, 226, 190, 0)');
    fgCtx.fillStyle = g;
    fgCtx.fillRect(0, 0, procW, procH);
    fgCtx.globalCompositeOperation = 'source-over';
  }
  tieneFg = true;
}

function invalidarProceso() {
  cuadrosFg = null;
  for (const bm of bitmapsFg.values()) bm.close();
  bitmapsFg.clear();
  pidiendoFg.clear();
}

// Mueve el video a un instante y espera a que el cuadro esté listo.
function esperarSeek(t) {
  return new Promise((res) => {
    if (Math.abs(origen.currentTime - t) < 0.001) return res();
    const fin = () => { origen.removeEventListener('seeked', fin); clearTimeout(tmo); res(); };
    const tmo = setTimeout(fin, 4000);
    origen.addEventListener('seeked', fin);
    origen.currentTime = t;
  });
}

// Recorre todo el video cuadro por cuadro y guarda cada persona recortada.
async function procesarVideo() {
  if (procesando) return false;
  if (!origen.src || !origen.duration || !outW) return false;
  procesando = true;
  cancelarProc = false;
  invalidarProceso();
  $('vistaPrevia').textContent = 'Cancelar';
  try {
    await asegurarModelo();
    if (!session) throw new Error('no se pudo cargar el modelo de recorte');
    estadosIniciales();
    origen.pause();
    const total = Math.ceil(origen.duration * FPS_PROC);
    const lista = [];
    const tm = { seek: 0, recorte: 0, codificar: 0 };
    for (let i = 0; i < total; i++) {
      if (cancelarProc) break;
      let t0 = performance.now();
      await esperarSeek(i / FPS_PROC);
      tm.seek += performance.now() - t0;
      t0 = performance.now();
      await recortarCuadro();
      tm.recorte += performance.now() - t0;
      t0 = performance.now();
      lista.push(await new Promise((res) => fgCanvas.toBlob(res, 'image/webp', 0.92)));
      tm.codificar += performance.now() - t0;
      if ((i + 1) % 10 === 0 || i + 1 === total) {
        const n = i + 1;
        anotar('MEDIDA', `cuadros ${n}/${total} · promedio ms: seek ${(tm.seek / n).toFixed(0)}, recorte ${(tm.recorte / n).toFixed(0)}, codificar ${(tm.codificar / n).toFixed(0)} · hilos ${navigator.hardwareConcurrency || '?'} · crossOriginIsolated ${self.crossOriginIsolated}`);
      }
      setEstado(`Procesando el video… ${Math.round(((i + 1) / total) * 100)}%. Tocá Cancelar para parar.`);
    }
    if (cancelarProc || lista.length < total) {
      setEstado('Procesamiento cancelado.');
      return false;
    }
    cuadrosFg = lista;
    guardarCuadrosProcesados(lista);
    origen.currentTime = 0;
    setEstado('Video procesado.');
    return true;
  } catch (err) {
    anotar('ERROR', 'procesar: ' + err.message);
    setEstado('No pude procesar el video: ' + err.message);
    return false;
  } finally {
    procesando = false;
    $('vistaPrevia').textContent = 'Ver';
  }
}

// Devuelve el cuadro recortado listo para dibujar y pide decodificar los siguientes.
function fgParaCuadro(idx) {
  for (let k = idx; k <= idx + 3 && k < cuadrosFg.length; k++) {
    if (bitmapsFg.has(k) || pidiendoFg.has(k)) continue;
    pidiendoFg.add(k);
    createImageBitmap(cuadrosFg[k])
      .then((bm) => { pidiendoFg.delete(k); if (cuadrosFg) bitmapsFg.set(k, bm); else bm.close(); })
      .catch(() => pidiendoFg.delete(k));
  }
  for (const [k, bm] of bitmapsFg) {
    if (k < idx - 2 || k > idx + 6) { bm.close(); bitmapsFg.delete(k); }
  }
  return bitmapsFg.get(idx) || null;
}

// Tamaño y caja de cada capa en el cuadro de salida (para dibujar y para tocar).
function medirCapa(c) {
  if (c.tipo === 'persona') {
    if (!vw) return null;
    const r = rectanguloVideo();
    const w = r.dw * c.escala, h = r.dh * c.escala;
    return { w, h };
  }
  if (c.tipo === 'video') {
    if (!vw) return null;
    const w = c.escala * outW;
    return { w, h: w * vh / vw };
  }
  if (c.tipo === 'imagen') {
    if (!c.img || !c.img.complete || !c.img.naturalWidth) return null;
    const w = c.escala * outW;
    return { w, h: w * c.img.naturalHeight / c.img.naturalWidth };
  }
  if (c.tipo === 'texto') {
    const px = c.escala * outW;
    octx.font = `bold ${px}px "${c.fuente}", sans-serif`;
    const w = octx.measureText(c.texto || ' ').width;
    return { w, h: px * 1.2 };
  }
  return null;
}

// fondo de marca + capas en orden (de abajo hacia arriba)
function componer() {
  octx.globalCompositeOperation = 'source-over';
  octx.globalAlpha = 1;
  octx.drawImage(bgCanvas, 0, 0, outW, outH);
  for (const c of capas) {
    const m = medirCapa(c);
    if (!m) continue;
    const x = c.cx * outW - m.w / 2;
    const y = c.cy * outH - m.h / 2;
    octx.globalAlpha = c.opacidad;
    if (c.tipo === 'persona') {
      if (!tieneFg) continue;
      octx.drawImage(fgCanvas, x, y, m.w, m.h);
    } else if (c.tipo === 'video') {
      // el video de origen, sin recorte: va debajo del sticker para simular la pantalla del celular
      if (origen.readyState >= 2) octx.drawImage(origen, x, y, m.w, m.h);
    } else if (c.tipo === 'imagen') {
      octx.drawImage(c.img, x, y, m.w, m.h);
    } else if (c.tipo === 'texto') {
      const px = c.escala * outW;
      octx.font = `bold ${px}px "${c.fuente}", sans-serif`;
      octx.textAlign = 'center';
      octx.textBaseline = 'middle';
      octx.lineJoin = 'round';
      octx.lineWidth = Math.max(2, px * 0.08);
      octx.strokeStyle = '#000';
      octx.strokeText(c.texto, c.cx * outW, c.cy * outH);
      octx.fillStyle = c.color;
      octx.fillText(c.texto, c.cx * outW, c.cy * outH);
    }
  }
  octx.globalAlpha = 1;
}

// brillo, contraste y nitidez sobre el cuadro compuesto.
// Si el navegador bloquea la lectura de píxeles (canvas contaminado), se salta el ajuste y se registra.
function ajustar() {
  try {
    ajustarPixeles();
  } catch (err) {
    anotar('ERROR', `ajustes de imagen omitidos: ${err.message}`);
  }
}

function ajustarPixeles() {
  const brillo = (+$('brillo').value) * 2.55;
  const contraste = (100 + +$('contraste').value) / 100;
  const nitidez = (+$('nitidez').value) / 100;
  if (brillo === 0 && contraste === 1 && nitidez === 0) return;

  const img = octx.getImageData(0, 0, outW, outH);
  const d = img.data;
  const w = outW, h = outH;

  for (let i = 0; i < d.length; i += 4) {
    for (let j = 0; j < 3; j++) {
      d[i + j] = (d[i + j] - 128) * contraste + 128 + brillo;
    }
  }

  if (nitidez > 0) {
    const src = new Uint8ClampedArray(d);
    const w4 = w * 4;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const p = y * w4 + x * 4;
        for (let j = 0; j < 3; j++) {
          const vecinos = src[p - 4 + j] + src[p + 4 + j] + src[p - w4 + j] + src[p + w4 + j];
          d[p + j] = src[p + j] * (1 + 4 * nitidez) - nitidez * vecinos;
        }
      }
    }
  }
  octx.putImageData(img, 0, 0);
}

function refrescarVista() {
  if (!outW || !bgCanvas.width) return;
  componer();
  ajustar();
  guardarProyectoSoon();
}

// ---------- panel de capas ----------
function etiquetaCapa(c) {
  if (c.tipo === 'persona') return 'Persona';
  if (c.tipo === 'video') return 'Video en pantalla';
  if (c.tipo === 'imagen') return c.nombre || 'Imagen';
  return `Texto: ${(c.texto || '').slice(0, 14)}`;
}

function nuevaCapa(tipo, datos) {
  if (capas.length >= MAX_CAPAS) {
    setEstado(`Llegaste al máximo de ${MAX_CAPAS} capas.`);
    return null;
  }
  const base = { id: idSeq++, tipo, cx: 0.5, cy: 0.5, opacidad: 1 };
  const defaults = {
    persona: { escala: 1 },
    video: { escala: 0.6 },
    imagen: { escala: 0.4 },
    texto: { escala: 0.08, texto: 'Tu texto', fuente: FUENTES[0], color: '#ffffff' },
  };
  const c = Object.assign(base, defaults[tipo], datos || {});
  capas.push(c);
  capaSel = capas.length - 1;
  pintarCapas();
  refrescarVista();
  return c;
}

function asegurarPersona() {
  if (capas.some((c) => c.tipo === 'persona')) return;
  nuevaCapa('persona');
  // la persona va al fondo: se mueve de la última posición a la primera
  const p = capas.pop();
  capas.unshift(p);
  capaSel = 0;
  pintarCapas();
}

function cargarImagenCapa(c, src) {
  const im = new Image();
  im.crossOrigin = 'anonymous';
  im.onload = () => refrescarVista();
  im.onerror = () => setEstado('No pude cargar esa imagen.');
  im.src = src;
  c.img = im;
}

function pintarCapas() {
  const lista = $('listaCapas');
  lista.innerHTML = '';
  capas.forEach((c, i) => {
    const b = document.createElement('button');
    b.className = 'capa' + (i === capaSel ? ' sel' : '');
    b.textContent = etiquetaCapa(c);
    b.onclick = () => { capaSel = i; pintarCapas(); };
    lista.appendChild(b);
  });
  $('nCapas').textContent = `${capas.length}/${MAX_CAPAS}`;

  const c = capas[capaSel];
  $('editorCapa').hidden = !c;
  if (!c) return;
  $('bloqueTexto').hidden = c.tipo !== 'texto';
  $('bloqueFuente').hidden = c.tipo !== 'texto';
  $('textoCapa').value = c.texto || '';
  $('fuenteCapa').value = c.fuente || FUENTES[0];
  $('colorCapa').value = c.color || '#ffffff';
  const rangos = { persona: [20, 200], video: [5, 100], imagen: [5, 100], texto: [2, 20] };
  const [mn, mx] = rangos[c.tipo];
  $('escalaCapa').min = mn;
  $('escalaCapa').max = mx;
  $('escalaCapa').value = Math.round(c.escala * 100);
  $('opacidadCapa').value = Math.round(c.opacidad * 100);
}

function capaActual() { return capas[capaSel] || null; }

function intercambiar(i, j) {
  if (j < 0 || j >= capas.length) return;
  [capas[i], capas[j]] = [capas[j], capas[i]];
  capaSel = j;
  pintarCapas();
  refrescarVista();
}

// ---------- arrastre sobre la vista previa ----------
function puntoEnCuadro(e) {
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) * outW / r.width, y: (e.clientY - r.top) * outH / r.height };
}

function capaEn(x, y) {
  for (let i = capas.length - 1; i >= 0; i--) {
    const c = capas[i];
    const m = medirCapa(c);
    if (!m) continue;
    const cx = c.cx * outW, cy = c.cy * outH;
    if (Math.abs(x - cx) <= m.w / 2 && Math.abs(y - cy) <= m.h / 2) return i;
  }
  return -1;
}

canvas.addEventListener('pointerdown', (e) => {
  if (playing || !outW) return;
  const p = puntoEnCuadro(e);
  const i = capaEn(p.x, p.y);
  if (i < 0) return;
  capaSel = i;
  const c = capas[i];
  arrastre = { offX: p.x - c.cx * outW, offY: p.y - c.cy * outH, moved: false };
  canvas.setPointerCapture(e.pointerId);
  pintarCapas();
});

canvas.addEventListener('pointermove', (e) => {
  if (!arrastre) return;
  const p = puntoEnCuadro(e);
  const c = capaActual();
  if (!c) return;
  c.cx = Math.min(1.2, Math.max(-0.2, (p.x - arrastre.offX) / outW));
  c.cy = Math.min(1.2, Math.max(-0.2, (p.y - arrastre.offY) / outH));
  arrastre.moved = true;
  refrescarVista();
});

canvas.addEventListener('pointerup', () => {
  if (arrastre && arrastre.moved) ignorarClick = true;
  arrastre = null;
});

// ---------- un fondo, video y grabación ----------
async function reproducir(grabar) {
  if (!origen.src || !outW) return;
  if (playing) return;
  if (!cuadrosFg && hayPersona()) {
    const ok = await procesarVideo();
    if (!ok) return;
  }

  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    mediaSrc = audioCtx.createMediaElementSource(origen);
    mediaDest = audioCtx.createMediaStreamDestination();
    mediaSrc.connect(mediaDest);
  }
  if (audioCtx.state === 'suspended') await audioCtx.resume();
  anotar('INFO', `audioContext: ${audioCtx.state}`);
  mediaSrc.connect(audioCtx.destination);

  origen.currentTime = 0;
  origen.muted = false;   // el audio tiene que salir por los parlantes y entrar a la grabación
  if (grabar) {
    if (typeof MediaRecorder === 'undefined') {
      setEstado('Este navegador no puede grabar video. Probá con Chrome.');
      return;
    }
    const stream = new MediaStream([
      ...canvas.captureStream(30).getVideoTracks(),
      ...mediaDest.stream.getAudioTracks(),
    ]);
    const mime = elegirMime();
    chunks = [];
    recorder = new MediaRecorder(stream, { mimeType: mime });
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    recorder.onstop = () => descargar(new Blob(chunks, { type: mime.split(';')[0] }));
    recorder.start(500);
  }

  playing = true;
  const motor = motorUsado === 'webgpu' ? 'GPU' : 'CPU';
  setEstado((grabar ? 'Grabando… tocá la imagen para cortar.' : 'Reproduciendo… tocá la imagen para parar.') + ` (recorte en ${motor})`);
  if (grabar && modoExportado) setEstado('Editando video exportado: se recomprime (segunda generación, con pérdida).');
  origen.onended = () => detener(true);
  for (let k = 0; cuadrosFg && k < 4 && k < cuadrosFg.length; k++) {
    if (!bitmapsFg.has(k)) bitmapsFg.set(k, await createImageBitmap(cuadrosFg[k]));
  }
  await origen.play();
  alCuadro();
}

// ---------- bucle en tiempo real ----------
function alCuadro() {
  if (!playing) return;
  if (cuadrosFg) {
    const idx = Math.min(cuadrosFg.length - 1, Math.round(origen.currentTime * FPS_PROC));
    const bm = fgParaCuadro(idx);
    if (bm) {
      fgCtx.clearRect(0, 0, procW, procH);
      fgCtx.drawImage(bm, 0, 0, procW, procH);
      tieneFg = true;
    }
    componer();
    ajustar();
  } else if (!hayPersona()) {
    componer();
    ajustar();
  }
  actualizarBarra();
  if (origen.requestVideoFrameCallback) origen.requestVideoFrameCallback(alCuadro);
  else requestAnimationFrame(alCuadro);
}

function detener(terminoSolo) {
  if (!playing && !recorder) return;
  playing = false;
  origen.pause();
  if (recorder && recorder.state !== 'inactive') {
    recorder.stop();
  }
  recorder = null;
  actualizarBarra();
  if (!terminoSolo) setEstado('Parado.');
}

// Prefiere MP4 (H.264 + AAC), que se reproduce en cualquier celular y en la web; WebM si el navegador no lo ofrece.
function elegirMime() {
  const candidatos = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm',
  ];
  return candidatos.find((m) => MediaRecorder.isTypeSupported(m)) || 'video/webm';
}

function descargar(blob) {
  const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `radar-editado-${$('formato').value}-${Date.now()}.${ext}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setEstado(`Listo. Se descargó el video (${ext.toUpperCase()}).`);
}

// ---------- eventos ----------
$('archivo').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  detener(true);
  invalidarProceso();
  restaurando = false;
  restauracion = null;
  modoExportado = false;
  nombreVideo = f.name;
  setEstado('Cargando el video en memoria…');
  // Copia el archivo completo: evita lecturas a demanda del selector de Android que fallan a mitad de reproducción.
  try {
    const buf = await f.arrayBuffer();
    // Si el índice del MP4 está al final, Chrome en Android no reproduce bien el audio: se mueve al inicio sin recodificar.
    const r = aFaststart(buf);
    anotar('INFO', `archivo: ${r.motivo}`);
    origen.src = URL.createObjectURL(new Blob([r.buf], { type: f.type || 'video/mp4' }));
    guardar('video', { nombre: f.name, tipo: f.type || 'video/mp4', buf: r.buf })
      .catch((err) => anotar('ERROR', 'guardar video: ' + err.message));
    borrar('cuadros').catch(() => {});
  } catch (err) {
    anotar('ERROR', 'no pude copiar el archivo en memoria: ' + err.message);
    origen.src = URL.createObjectURL(f);
  }
  luzAnalizada = false;
  engancharVideo();
  origen.load();
};

$('fondoPropio').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  fondoPropioActivo = true;
  guardar('fondo', { blob: f }).catch((err) => anotar('ERROR', 'guardar fondo: ' + err.message));
  await cargarFondo(URL.createObjectURL(f));
  refrescarVista();
  setEstado('Fondo propio cargado.');
};

$('formato').onchange = () => aplicarFormato();
$('encuadre').onchange = () => refrescarVista();

zonaSeguraEl.onchange = () => { marcoEl.hidden = !zonaSeguraEl.checked; };

for (const [id, vId] of [['brillo', 'vBrillo'], ['contraste', 'vContraste'], ['nitidez', 'vNitidez']]) {
  $(id).oninput = (e) => { $(vId).textContent = e.target.value; refrescarVista(); };
}

// capas: agregar
$('addPersona').onclick = () => {
  if (!vw) { setEstado('Primero elegí un video.'); return; }
  if (capas.some((c) => c.tipo === 'persona')) { setEstado('La persona ya está en el cuadro.'); return; }
  asegurarPersona();
  refrescarVista();
};
$('addVideo').onclick = () => {
  if (!vw) { setEstado('Primero elegí un video.'); return; }
  const c = nuevaCapa('video', { nombre: 'Video en pantalla' });
  if (!c) return;
  // el video va al fondo (debajo de la persona y del sticker) para que se vea a través de la pantalla
  capas.splice(capas.indexOf(c), 1);
  capas.unshift(c);
  capaSel = 0;
  pintarCapas();
  refrescarVista();
};
$('addSticker').onclick = () => {
  const c = nuevaCapa('imagen', { escala: 0.6, nombre: 'Sticker mano + celular' });
  if (c) cargarImagenCapa(c, STICKER_MANO);
};
$('addImagen').onclick = () => {
  if (capas.length >= MAX_CAPAS) { setEstado(`Llegaste al máximo de ${MAX_CAPAS} capas.`); return; }
  $('imagenArchivo').click();
};
$('imagenArchivo').onchange = (e) => {
  const f = e.target.files[0];
  if (!f) return;
  const c = nuevaCapa('imagen', { nombre: f.name.slice(0, 16) });
  if (c) {
    c.claveImg = 'img:' + c.id;
    guardar(c.claveImg, { blob: f }).catch((err) => anotar('ERROR', 'guardar imagen: ' + err.message));
    cargarImagenCapa(c, URL.createObjectURL(f));
  }
  e.target.value = '';
};
$('addTexto').onclick = () => {
  const c = nuevaCapa('texto');
  if (c) $('textoCapa').select();
};

// capas: editar la seleccionada
$('textoCapa').oninput = (e) => {
  const c = capaActual();
  if (!c) return;
  c.texto = e.target.value;
  pintarCapas();
  refrescarVista();
};
$('fuenteCapa').onchange = (e) => {
  const c = capaActual();
  if (!c) return;
  c.fuente = e.target.value;
  document.fonts.load(`bold 40px "${c.fuente}"`).then(refrescarVista, refrescarVista);
  refrescarVista();
};
$('colorCapa').oninput = (e) => {
  const c = capaActual();
  if (!c) return;
  c.color = e.target.value;
  refrescarVista();
};
$('escalaCapa').oninput = (e) => {
  const c = capaActual();
  if (!c) return;
  c.escala = +e.target.value / 100;
  refrescarVista();
};
$('opacidadCapa').oninput = (e) => {
  const c = capaActual();
  if (!c) return;
  c.opacidad = +e.target.value / 100;
  refrescarVista();
};
$('subirCapa').onclick = () => intercambiar(capaSel, capaSel + 1);
$('bajarCapa').onclick = () => intercambiar(capaSel, capaSel - 1);
$('borrarCapa').onclick = () => {
  if (capaSel < 0) return;
  const [borrada] = capas.splice(capaSel, 1);
  if (borrada && borrada.claveImg) borrar(borrada.claveImg).catch(() => {});
  capaSel = Math.min(capaSel, capas.length - 1);
  pintarCapas();
  refrescarVista();
};

$('vistaPrevia').onclick = () => { if (procesando) cancelarProc = true; else reproducir(false); };
$('grabar').onclick = () => (bloques.length ? finalizarBloques() : reproducir(true));

// Lo que falta para exportar: voz sin grabar, imagen sin añadir, cámara todavía no disponible.
function faltantes() {
  const f = [];
  bloques.forEach((b, i) => {
    if (b.tipo === 'voz' && !tieneClip(b)) f.push(`bloque ${i + 1}: falta grabar la voz`);
    if (b.tipo === 'imagen' && !tieneImagen(b)) f.push(`bloque ${i + 1}: falta añadir la imagen`);
    if (b.tipo === 'camara') f.push(`bloque ${i + 1}: la cámara todavía no se graba`);
  });
  return f;
}

function finalizarBloques() {
  const f = faltantes();
  if (f.length) {
    setEstado('Falta para exportar: ' + f.join('; ') + '.');
    return;
  }
  exportarBloques();
}

// Zona de la pantalla dentro del sticker de celular: la parte transparente que no toca el borde.
function agujeroPantalla(img) {
  const w = img.naturalWidth, h = img.naturalHeight;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const cx = c.getContext('2d');
  cx.drawImage(img, 0, 0);
  const d = cx.getImageData(0, 0, w, h).data;
  const transp = (i) => d[i * 4 + 3] < 16;
  const afuera = new Uint8Array(w * h);
  const cola = [];
  const marcar = (i) => { if (!afuera[i] && transp(i)) { afuera[i] = 1; cola.push(i); } };
  for (let x = 0; x < w; x++) { marcar(x); marcar((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { marcar(y * w); marcar(y * w + w - 1); }
  while (cola.length) {
    const i = cola.pop();
    const x = i % w, y = (i - x) / w;
    if (x > 0) marcar(i - 1);
    if (x < w - 1) marcar(i + 1);
    if (y > 0) marcar(i - w);
    if (y < h - 1) marcar(i + w);
  }
  let x0 = w, y0 = h, x1 = 0, y1 = 0, hay = false;
  for (let i = 0; i < w * h; i++) {
    if (transp(i) && !afuera[i]) {
      const x = i % w, y = (i - x) / w;
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      hay = true;
    }
  }
  if (!hay) return null;
  return { x: x0 / w, y: y0 / h, w: (x1 - x0 + 1) / w, h: (y1 - y0 + 1) / h };
}

const POSICION_X = { izquierda: 0.28, centro: 0.5, derecha: 0.72 };
// Primer segundo del video: la portada, que también sirve de miniatura.
const PORTADA = 1.2;

// Estilo de los títulos: degradado rojo a amarillo, contorno negro, mayúsculas (como la miniatura de referencia).
// Se puede cambiar con los colores y el degradado de la paleta.
const ESTILO_TEXTO = { desde: '#ff3b30', hasta: '#ffd60a', contorno: '#000000' };

function lineasTexto(texto, px) {
  octx.font = `900 ${px}px "Arial Black", Arial, sans-serif`;
  const palabras = texto.toUpperCase().split(/\s+/).filter(Boolean);
  const salida = [];
  let actual = '';
  for (const p of palabras) {
    const prueba = actual ? `${actual} ${p}` : p;
    if (actual && octx.measureText(prueba).width > outW * 0.9) {
      salida.push(actual);
      actual = p;
    } else {
      actual = prueba;
    }
  }
  if (actual) salida.push(actual);
  return salida;
}

function dibujarTexto(texto, grande, yCentro) {
  let px = grande ? outW * 0.13 : outW * 0.07;
  let lineas = lineasTexto(texto, px);
  while (lineas.length > 3 && px > outW * 0.04) {
    px *= 0.9;
    lineas = lineasTexto(texto, px);
  }
  const alto = px * 1.1;
  const y0 = yCentro - ((lineas.length - 1) * alto) / 2;
  octx.font = `900 ${px}px "Arial Black", Arial, sans-serif`;
  octx.textAlign = 'center';
  octx.textBaseline = 'middle';
  const grad = octx.createLinearGradient(0, y0 - alto / 2, 0, y0 + lineas.length * alto);
  grad.addColorStop(0, ESTILO_TEXTO.desde);
  grad.addColorStop(1, ESTILO_TEXTO.hasta);
  octx.lineJoin = 'round';
  octx.lineWidth = px * 0.18;
  octx.strokeStyle = ESTILO_TEXTO.contorno;
  lineas.forEach((l, i) => octx.strokeText(l, outW / 2, y0 + i * alto));
  octx.fillStyle = grad;
  lineas.forEach((l, i) => octx.fillText(l, outW / 2, y0 + i * alto));
}

// Exporta el video armando los bloques de voz en orden, con sus imágenes en la palabra indicada.
async function exportarBloques() {
  if (typeof MediaRecorder === 'undefined') {
    setEstado('Este navegador no puede exportar video. Probá con Chrome.');
    return;
  }
  if (!outW) aplicarFormato();
  setEstado('Armando el video por bloques… no cierres la app.');

  const actx = new (window.AudioContext || window.webkitAudioContext)();
  await actx.resume();
  const destino = actx.createMediaStreamDestination();

  // 1. Plan: cada bloque de voz con su audio recortado y sus imágenes
  const plan = [];
  const porPadre = new Map();
  let t = PORTADA;
  for (const [i, b] of bloques.entries()) {
    if (b.tipo !== 'voz') continue;
    const clave = claveClip(b);
    const blob = clipsBloque.get(clave);
    const r = recortesBloque.get(clave);
    const buf = await actx.decodeAudioData(await blob.arrayBuffer());
    const entrada = { t0: t, dur: r ? r.fin - r.inicio : buf.duration, off: r ? r.inicio : 0, buf, imgs: [], textos: [], palabras: palabrasDe(b.texto) };
    plan.push(entrada);
    porPadre.set(i, entrada);
    t += entrada.dur;
  }
  const total = t;

  // Textos de pantalla: el primero es el título (arriba, también en la portada); cada uno siguiente va al bloque de voz que le toca
  const textosGuion = bloques.filter((b) => b.tipo === 'texto');
  const titulo = textosGuion.length ? textosGuion[0].texto : null;
  if (plan.length) {
    textosGuion.forEach((tx, k) => {
      plan[Math.min(k, plan.length - 1)].textos.push({ texto: tx.texto, grande: k === 0 });
    });
  }

  for (const [k, b] of bloques.entries()) {
    if (b.tipo !== 'imagen') continue;
    const padre = vozPadreDe(k);
    const entrada = padre && porPadre.get(bloques.indexOf(padre));
    if (!entrada) continue;
    const clave = claveImagen(b);
    const archivo = clipsBloque.get(clave);
    const url = URL.createObjectURL(archivo);
    const img = new Image();
    img.src = url;
    await img.decode();
    const pos = posicionDe(b);
    const momento = entrada.palabras ? Math.min(pos.momento, entrada.palabras - 1) / entrada.palabras : 0;
    const inicio = entrada.t0 + momento * entrada.dur;
    entrada.imgs.push({
      img,
      pos,
      t0: inicio,
      t1: Math.min(inicio + pos.duracion, entrada.t0 + entrada.dur),
    });
  }

  // 3. Grabación: el canvas se dibuja a la vez que suena el audio, así quedan sincronizados
  const mime = elegirMime();
  const stream = new MediaStream([
    ...canvas.captureStream(30).getVideoTracks(),
    ...destino.stream.getAudioTracks(),
  ]);
  chunks = [];
  const grabacion = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8000000, audioBitsPerSecond: 192000 });
  grabacion.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  grabacion.onstop = () => {
    descargar(new Blob(chunks, { type: mime.split(';')[0] }));
    actx.close();
    setEstado('Listo. Se descargó el video por bloques.');
  };

  const inicioAudio = actx.currentTime + 0.2;
  for (const e of plan) {
    const src = actx.createBufferSource();
    src.buffer = e.buf;
    src.connect(destino);
    src.start(inicioAudio + e.t0, e.off, e.dur);
  }

  // 4. Música de fondo: fade in al empezar, nivel fijo bajo la narración (la voz ocupa todo el video) y fade out al final
  if ($('chkMusica').checked && musicaBlob) {
    const mus = await actx.decodeAudioData(await musicaBlob.arrayBuffer());
    const src = actx.createBufferSource();
    src.buffer = mus;
    src.loop = true;
    const g = actx.createGain();
    const nivel = Number($('rangoMusica').value) / 100;
    const entra = Math.min(1.5, total / 3);
    const sale = Math.min(2, total / 3);
    g.gain.setValueAtTime(0, inicioAudio);
    g.gain.linearRampToValueAtTime(nivel, inicioAudio + entra);
    g.gain.setValueAtTime(nivel, inicioAudio + total - sale);
    g.gain.linearRampToValueAtTime(0, inicioAudio + total);
    src.connect(g);
    g.connect(destino);
    src.start(inicioAudio);
    src.stop(inicioAudio + total + 0.2);
  }

  grabacion.start(500);
  const dibujar = () => {
    const seg = actx.currentTime - inicioAudio;
    if (seg >= total + 0.1) {
      grabacion.stop();
      return;
    }
    octx.globalAlpha = 1;
    octx.drawImage(bgCanvas, 0, 0, outW, outH);
    if (seg < PORTADA && titulo) dibujarTexto(titulo, true, outH * 0.45);
    for (const e of plan) {
      for (const tx of e.textos) {
        if (seg < e.t0 || seg > e.t0 + e.dur) continue;
        dibujarTexto(tx.texto, tx.grande, tx.grande ? outH * 0.16 : outH * 0.8);
      }
      for (const im of e.imgs) {
        if (seg < im.t0 || seg > im.t1) continue;
        dibujarImagenBloque(im);
      }
    }
    setEstado(`Armando el video… ${Math.min(seg, total).toFixed(0)} de ${total.toFixed(0)} s`);
    requestAnimationFrame(dibujar);
  };
  requestAnimationFrame(dibujar);
}

// Las imágenes rectangulares o cuadradas se dibujan tal cual. El sticker del celular lo pone el usuario a mano.
function dibujarImagenBloque(im) {
  const { pos, img } = im;
  const cx = (POSICION_X[pos.posicion] || 0.5) * outW;
  const cy = outH * 0.42;
  const w = outW * 0.6;
  const h = w * img.naturalHeight / img.naturalWidth;
  octx.drawImage(img, cx - w / 2, cy - h / 2, w, h);
}

// ---------- modo voz: teleprompter con audio, sin video ----------
// Graba el fondo + capas (pegatinas, texto, imágenes) con el micrófono como audio.
// El guión se muestra solo en pantalla mientras se graba; no se incorpora al archivo.
let grabandoVoz = false;
let recVoz = null, chunksVoz = [], streamVoz = null, rafVoz = 0, tInicioVoz = 0;

function dibujarVoz() {
  if (!grabandoVoz) return;
  componer();
  ajustar();
  const seg = (performance.now() - tInicioVoz) / 1000;
  $('teleTexto').style.transform = `translateY(${-seg * Number($('velTele').value)}px)`;
  setEstado(`Grabando voz… ${Math.floor(seg)} s. Tocá "Parar" para terminar.`);
  rafVoz = requestAnimationFrame(dibujarVoz);
}

async function grabarVoz() {
  if (grabandoVoz) return pararVoz();
  if (typeof MediaRecorder === 'undefined') {
    setEstado('Este navegador no puede grabar. Probá con Chrome.');
    return;
  }
  if (playing) detener(true);
  if (!outW) aplicarFormato();

  let mic;
  try {
    mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (err) {
    anotar('ERROR', `micrófono: ${err.name}`);
    setEstado('No hay permiso para el micrófono. Permitilo en el navegador y volvé a intentar.');
    return;
  }
  streamVoz = mic;
  const video = canvas.captureStream(30).getVideoTracks();
  const stream = new MediaStream([...video, ...mic.getAudioTracks()]);
  const mime = elegirMime();
  chunksVoz = [];
  recVoz = new MediaRecorder(stream, { mimeType: mime });
  recVoz.ondataavailable = (e) => { if (e.data && e.data.size) chunksVoz.push(e.data); };
  recVoz.onstop = () => {
    // se liberan los dispositivos recién al terminar: así no se corta el último trozo de audio
    streamVoz.getTracks().forEach((t) => t.stop());
    descargar(new Blob(chunksVoz, { type: mime.split(';')[0] }));
    recVoz = null;
  };

  $('teleTexto').textContent = $('guion').value;
  $('teleTexto').style.top = '100%';
  $('teleTexto').style.transform = 'translateY(0)';
  $('teleOverlay').hidden = false;
  recVoz.start(500);
  grabandoVoz = true;
  tInicioVoz = performance.now();
  $('btnVoz').textContent = 'Parar';
  dibujarVoz();
}

function pararVoz() {
  if (!grabandoVoz) return;
  grabandoVoz = false;
  cancelAnimationFrame(rafVoz);
  $('teleOverlay').hidden = true;
  $('btnVoz').textContent = 'Grabar voz';
  if (recVoz && recVoz.state !== 'inactive') recVoz.stop();
  setEstado('Listo. Se descargó el video con tu voz.');
}

$('btnVoz').onclick = () => grabarVoz();
$('velTele').oninput = () => { $('velTeleTxt').textContent = $('velTele').value; };

// ---------- bloques del guion: grabación de voz por bloque ----------
// Cada bloque de voz guarda su audio en el dispositivo (IndexedDB). Los de cámara todavía no se graban.
let bloques = [];
let bloqueIdx = 0;
let grabandoBloque = false;
let recBloque = null, chunksBloque = [], streamBloque = null;
let urlAudioBloque = null;
const clipsBloque = new Map();   // clave -> Blob
const recortesBloque = new Map(); // clave de voz -> { inicio, fin, duracion } en segundos (silencios recortados)
const posicionesImagen = new Map(); // clave de imagen -> { presentacion, posicion, momento, duracion }
const copiadoPrompt = new Set();    // claves de imagen cuyo prompt ya se copió y abrió en Gemini
const palabrasDe = (t) => t.split(/\s+/).filter(Boolean).length;

// Estilo que Radar agrega a todo prompt de imagen (mismo texto que usa la pantalla Crear).
const PROMPT_ESTILO = ' Formato vertical 9:16. Sin texto, letras, números ni logos dentro de la imagen; sin personas reales ni marcas reales.';
let imagenPendienteIdx = -1;

function etiquetaBloque(b) {
  if (b.tipo === 'camara') return b.recorte ? 'Cámara con recorte' : 'Cámara sin recorte';
  if (b.tipo === 'imagen') return `Imagen${b.sugerida ? ' sugerida' : ''}: ${b.prompt.slice(0, 22)}…`;
  if (b.tipo === 'nota') return `Nota: ${b.texto.slice(0, 22)}…`;
  if (b.tipo === 'texto') return `Texto en pantalla${textoNumero(bloques.indexOf(b)) === 0 ? ' (título)' : ''}`;
  return (b.seccion ? `${b.seccion}: ` : '') + b.texto.slice(0, 26) + (b.texto.length > 26 ? '…' : '');
}

function tieneClip(b) {
  return b.tipo === 'voz' && clipsBloque.has(claveClip(b));
}

function tieneImagen(b) {
  return b.tipo === 'imagen' && clipsBloque.has(claveImagen(b));
}

// Número de orden del bloque de texto (0 = título).
function textoNumero(i) {
  let n = 0;
  for (let k = 0; k < i; k++) if (bloques[k].tipo === 'texto') n++;
  return n;
}

function botonFila(texto, accion) {
  const btn = document.createElement('button');
  btn.textContent = texto;
  btn.onclick = accion;
  return btn;
}

function pintarBloques() {
  const lista = $('listaBloques');
  lista.innerHTML = '';
  bloques.forEach((b, i) => {
    const fila = document.createElement('div');
    fila.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px;align-items:center';
    const btn = document.createElement('button');
    btn.className = 'capa' + (i === bloqueIdx ? ' sel' : '');
    btn.style.flex = '1 1 180px';
    btn.textContent = `${i + 1}. ${etiquetaBloque(b)}${tieneClip(b) || tieneImagen(b) ? ' ✓' : ''}`;
    btn.onclick = () => { if (!grabandoBloque) { bloqueIdx = i; pintarBloques(); } };
    fila.appendChild(btn);
    if (b.tipo === 'texto') {
      // el texto se puede corregir aquí mismo; el cambio se guarda en el dispositivo
      const campo = document.createElement('input');
      campo.type = 'text';
      campo.value = b.texto;
      campo.style.cssText = 'flex:1 1 100%;';
      campo.onchange = () => {
        b.texto = campo.value.trim();
        guardar('txtedit:' + textoNumero(i), b.texto).catch(() => {});
        pintarBloques();
      };
      fila.appendChild(campo);
    }
    if (b.tipo === 'imagen') {
      fila.appendChild(botonFila(tieneImagen(b) ? 'Cambiar imagen' : 'Añadir imagen', () => elegirImagen(i)));
      const copiar = botonFila('Copiar prompt y abrir Gemini', () => generarConGemini(i));
      if (copiadoPrompt.has(claveImagen(b))) copiar.style.background = '#b3261e';
      fila.appendChild(copiar);
      const api = botonFila('Generar con API (próximamente)', () => {});
      api.disabled = true;
      fila.appendChild(api);
    }
    lista.appendChild(fila);
  });

  const b = bloques[bloqueIdx];
  $('bloqueTexto').textContent = !b ? '' : b.tipo === 'camara'
    ? 'Bloque de cámara: se graba en la próxima fase. Pasá al siguiente.'
    : b.tipo === 'imagen' ? `Imagen: ${b.prompt}`
    : b.tipo === 'nota' ? `Nota de producción (no se lee): ${b.texto}`
    : b.texto;
  $('bloqueImagenes').textContent = b && b.tipo === 'imagen'
    ? (tieneImagen(b) ? 'Imagen guardada en este bloque.' : 'Falta la imagen: añadila o generala con Gemini.')
    : '';

  const panel = $('panelImagen');
  panel.hidden = !(b && b.tipo === 'imagen');
  if (b && b.tipo === 'imagen') {
    const p = posicionDe(b);
    $('imgPresentacion').value = p.presentacion;
    $('imgPosicion').value = p.posicion;
    $('imgMomento').value = p.momento;
    $('imgDuracion').value = p.duracion;
    const padre = vozPadreDe(bloqueIdx);
    $('imgMomento').max = padre ? Math.max(0, palabrasDe(padre.texto) - 1) : 0;
  }

  $('grabar').disabled = bloques.length === 0 || faltantes().length > 0;

  const grabable = Boolean(b) && b.tipo === 'voz';
  $('btnGrabarBloque').disabled = !grabable;
  $('btnGrabarBloque').textContent = grabandoBloque ? 'Parar bloque' : (tieneClip(b) ? 'Regrabar bloque' : 'Grabar bloque');
  $('btnEscuchar').disabled = !tieneClip(b) || grabandoBloque;
  $('btnSiguiente').disabled = !b || grabandoBloque || bloqueIdx >= bloques.length - 1;
}

function elegirImagen(i) {
  imagenPendienteIdx = i;
  $('inputImagenBloque').value = '';
  $('inputImagenBloque').click();
}

async function alElegirImagen(e) {
  const archivo = e.target.files && e.target.files[0];
  const b = bloques[imagenPendienteIdx];
  if (!archivo || !b || b.tipo !== 'imagen') return;
  const clave = claveImagen(b);
  clipsBloque.set(clave, archivo);
  try {
    await guardar(clave, archivo);
    setEstado('Imagen guardada en el bloque.');
  } catch (err) {
    anotar('ERROR', `guardar imagen: ${err.message}`);
    setEstado('No pude guardar la imagen. Probá de nuevo.');
  }
  pintarBloques();
}

async function generarConGemini(i) {
  const b = bloques[i];
  if (!b || b.tipo !== 'imagen') return;
  try {
    await navigator.clipboard.writeText(b.prompt + PROMPT_ESTILO);
  } catch (err) {
    anotar('ERROR', `portapapeles: ${err.message}`);
  }
  window.open('https://gemini.google.com/app', '_blank', 'noopener');
  // se marca en rojo para ver de un vistazo qué prompts ya se usaron
  const clave = claveImagen(b);
  copiadoPrompt.add(clave);
  guardar('copiado:' + clave, true).catch(() => {});
  setEstado('Prompt copiado. Generá la imagen en Gemini, descargála y volvé para tocar "Añadir imagen" en este bloque.');
  pintarBloques();
}

async function prepararBloques() {
  if (grabandoBloque) return;
  bloques = parsearGuion($('guion').value);
  bloqueIdx = 0;
  clipsBloque.clear();
  for (const b of bloques) {
    if (b.tipo !== 'voz' && b.tipo !== 'imagen') continue;
    const clave = b.tipo === 'voz' ? claveClip(b) : claveImagen(b);
    const blob = await leer(clave).catch(() => null);
    if (blob) clipsBloque.set(clave, blob);
    if (b.tipo === 'voz') {
      const rec = await leer('rec:' + clave).catch(() => null);
      if (rec) recortesBloque.set(clave, rec);
    } else {
      const pos = await leer('pos:' + clave).catch(() => null);
      if (pos) posicionesImagen.set(clave, pos);
      if (await leer('copiado:' + clave).catch(() => null)) copiadoPrompt.add(clave);
    }
  }
  pintarBloques();
  for (const [i, b] of bloques.entries()) {
    if (b.tipo !== 'texto') continue;
    const editado = await leer('txtedit:' + textoNumero(i)).catch(() => null);
    if (editado) b.texto = editado;
  }
  const grabados = bloques.filter(tieneClip).length;
  const voces = bloques.filter((b) => b.tipo === 'voz').length;
  setEstado(`Guion listo: ${bloques.length} bloques (${voces} de voz, ${grabados} ya grabados).`);
}

function elegirMimeAudio() {
  const candidatos = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'];
  return candidatos.find((m) => MediaRecorder.isTypeSupported(m)) || 'audio/webm';
}

async function grabarBloque() {
  if (grabandoBloque) return pararBloque();
  const b = bloques[bloqueIdx];
  if (!b || b.tipo !== 'voz') return;
  if (typeof MediaRecorder === 'undefined') {
    setEstado('Este navegador no puede grabar audio. Probá con Chrome.');
    return;
  }

  let mic;
  try {
    mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (err) {
    anotar('ERROR', `micrófono: ${err.name}`);
    setEstado('No hay permiso para el micrófono. Permitilo en el navegador y volvé a intentar.');
    return;
  }

  const clave = claveClip(b);
  const mime = elegirMimeAudio();
  streamBloque = mic;
  chunksBloque = [];
  recBloque = new MediaRecorder(mic, { mimeType: mime });
  recBloque.ondataavailable = (e) => { if (e.data && e.data.size) chunksBloque.push(e.data); };
  recBloque.onstop = async () => {
    mic.getTracks().forEach((t) => t.stop());
    const blob = new Blob(chunksBloque, { type: mime.split(';')[0] });
    clipsBloque.set(clave, blob);
    const recorte = await medirRecorte(blob);
    if (recorte) {
      recortesBloque.set(clave, recorte);
      guardar('rec:' + clave, recorte).catch(() => {});
    }
    try {
      await guardar(clave, blob);
      const esperada = duracionEsperada;
      const real = recorte ? recorte.fin - recorte.inicio : 0;
      const aviso = recorte && esperada && Math.abs(real - esperada) / esperada > 0.15
        ? ` Tu lectura dura ${real.toFixed(1)} s y el bloque espera ${esperada.toFixed(1)} s. Podés regrabar.`
        : '';
      setEstado(`Bloque ${bloqueIdx + 1} grabado y guardado.${aviso}`);
    } catch (err) {
      anotar('ERROR', `guardar bloque: ${err.message}`);
      setEstado('No pude guardar el audio del bloque. Probá de nuevo.');
    }
    pintarBloques();
  };

  prepararKaraoke(b);
  $('teleOverlay').hidden = false;
  $('btnPararOverlay').hidden = false;
  // sube la vista previa para leer el bloque sin tener que buscarla
  canvas.scrollIntoView({ behavior: 'smooth', block: 'center' });
  recBloque.start(500);
  grabandoBloque = true;
  inicioGrabacion = performance.now();
  dibujarBloque();
  pintarBloques();
}

// ---------- resaltado tipo karaoke al leer un bloque ----------
let rafBloque = 0;
let palabrasBloque = [];
let duracionEsperada = 0;
let inicioGrabacion = 0;

function segundos(t) {
  const [m, s] = t.split(':').map(Number);
  return m * 60 + s;
}

function prepararKaraoke(b) {
  const t = $('teleTexto');
  t.innerHTML = '';
  t.style.top = '12%';
  t.style.transform = 'none';
  palabrasBloque = b.texto.split(/\s+/).filter(Boolean);
  for (const p of palabrasBloque) {
    const s = document.createElement('span');
    s.textContent = p + ' ';
    s.style.color = '#fff';
    t.appendChild(s);
  }
  // Si el guion trae tiempo, se usa; si no, a unas 2,5 palabras por segundo.
  duracionEsperada = b.inicio && b.fin
    ? segundos(b.fin) - segundos(b.inicio)
    : palabrasBloque.length / 2.5;
}

function actualizarKaraoke(seg) {
  const spans = $('teleTexto').children;
  if (!palabrasBloque.length || !duracionEsperada) return;
  const actual = Math.min(palabrasBloque.length - 1, Math.floor((seg / duracionEsperada) * palabrasBloque.length));
  for (let i = 0; i < spans.length; i++) {
    spans[i].style.color = i <= actual ? '#ff3b30' : '#fff';
    spans[i].style.fontWeight = i === actual ? '700' : '400';
  }
}

function dibujarBloque() {
  if (!grabandoBloque) return;
  const seg = (performance.now() - inicioGrabacion) / 1000;
  actualizarKaraoke(seg);
  setEstado(`Grabando bloque ${bloqueIdx + 1}: ${seg.toFixed(1)} s de ${duracionEsperada.toFixed(1)} s esperados.`);
  rafBloque = requestAnimationFrame(dibujarBloque);
}

// Detecta el silencio al principio y al final del audio. No recodifica: guarda los tiempos y se usan al reproducir.
async function medirRecorte(blob) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  try {
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    const datos = buf.getChannelData(0);
    const umbral = 0.02;
    let i0 = 0, i1 = datos.length - 1;
    while (i0 < i1 && Math.abs(datos[i0]) < umbral) i0++;
    while (i1 > i0 && Math.abs(datos[i1]) < umbral) i1--;
    const margen = 0.1;
    return {
      inicio: Math.max(0, i0 / buf.sampleRate - margen),
      fin: Math.min(buf.duration, i1 / buf.sampleRate + margen),
      duracion: buf.duration,
    };
  } catch (err) {
    anotar('ERROR', `recorte: ${err.message}`);
    return null;
  } finally {
    ctx.close();
  }
}

// ---------- posición de cada imagen dentro de su bloque de voz ----------
const POSICION_DEFAULT = { presentacion: 'libre', posicion: 'centro', momento: 0, duracion: 2.5 };

function posicionDe(b) {
  return posicionesImagen.get(claveImagen(b)) || { ...POSICION_DEFAULT };
}

function cambiarPosicion(cambios) {
  const b = bloques[bloqueIdx];
  if (!b || b.tipo !== 'imagen') return;
  const clave = claveImagen(b);
  const nueva = Object.assign(posicionDe(b), cambios);
  posicionesImagen.set(clave, nueva);
  guardar('pos:' + clave, nueva).catch(() => {});
}

// La voz a la que pertenece la imagen: el bloque de voz anterior más cercano.
function vozPadreDe(i) {
  for (let k = i - 1; k >= 0; k--) if (bloques[k].tipo === 'voz') return bloques[k];
  return null;
}

function pararBloque() {
  if (!grabandoBloque) return;
  grabandoBloque = false;
  cancelAnimationFrame(rafBloque);
  $('teleOverlay').hidden = true;
  $('btnPararOverlay').hidden = true;
  if (recBloque && recBloque.state !== 'inactive') recBloque.stop();
  pintarBloques();
}

function siguienteBloque() {
  if (grabandoBloque || bloqueIdx >= bloques.length - 1) return;
  bloqueIdx++;
  pintarBloques();
}

function escucharBloque() {
  const b = bloques[bloqueIdx];
  const clave = b && claveClip(b);
  const blob = clave && clipsBloque.get(clave);
  if (!blob) return;
  if (urlAudioBloque) URL.revokeObjectURL(urlAudioBloque);
  urlAudioBloque = URL.createObjectURL(blob);
  const r = recortesBloque.get(clave);
  const a = $('audioBloque');
  a.hidden = false;
  a.src = urlAudioBloque;
  // reproduce solo la parte recortada, sin los silencios de los costados
  a.onloadedmetadata = () => { if (r) a.currentTime = r.inicio; };
  a.ontimeupdate = () => { if (r && a.currentTime >= r.fin) a.pause(); };
  a.play().catch(() => setEstado('Tocá el reproductor para escuchar el bloque.'));
}

$('btnParsear').onclick = () => prepararBloques();
$('btnGrabarBloque').onclick = () => grabarBloque();
$('btnPararOverlay').onclick = () => grabarBloque();
$('btnEscuchar').onclick = () => escucharBloque();
$('btnSiguiente').onclick = () => siguienteBloque();
$('inputImagenBloque').onchange = (e) => alElegirImagen(e);
// Música de fondo: una pista que elige el usuario (no se incluye ninguna por defecto, por los derechos de uso).
let musicaBlob = null;
function actualizarNotaMusica() {
  $('notaMusica').textContent = musicaBlob
    ? `Pista cargada: ${musicaBlob.name || 'pista'}.`
    : 'Sin pista cargada: el video sale sin música. Subí una pista libre o tuya.';
}
leer('musica').then((b) => { musicaBlob = b || null; actualizarNotaMusica(); }).catch(() => actualizarNotaMusica());
$('inputMusica').onchange = async (e) => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  musicaBlob = f;
  await guardar('musica', f).catch(() => {});
  actualizarNotaMusica();
};
$('btnQuitarMusica').onclick = async () => {
  musicaBlob = null;
  await borrar('musica').catch(() => {});
  actualizarNotaMusica();
};
$('rangoMusica').oninput = (e) => { $('volMusicaTxt').textContent = e.target.value; };
$('btnPixabay').onclick = () => window.open('https://pixabay.com/es/music/', '_blank', 'noopener');

$('imgPresentacion').onchange = (e) => cambiarPosicion({ presentacion: e.target.value });
$('imgPosicion').onchange = (e) => cambiarPosicion({ posicion: e.target.value });
$('imgMomento').onchange = (e) => cambiarPosicion({ momento: Math.max(0, Number(e.target.value) || 0) });
$('imgDuracion').onchange = (e) => cambiarPosicion({ duracion: Number(e.target.value) || 2.5 });
$('btnDiag').onclick = () => {
  const d = $('diag');
  d.hidden = !d.hidden;
  if (!d.hidden) actualizarDiagnostico();
};
$('btnCopiarDiag').onclick = async () => {
  actualizarDiagnostico();
  try {
    await navigator.clipboard.writeText($('diag').textContent);
    setEstado('Diagnóstico copiado. Pegalo en el chat.');
  } catch (e) {
    $('diag').hidden = false;
    setEstado('No pude copiar. Seleccioná el texto del diagnóstico a mano.');
  }
};
origen.addEventListener('error', () => {
  anotar('ERROR', `video: ${origen.error ? origen.error.code + ' ' + (origen.error.message || '') : 'desconocido'}`);
  playing = false;
  setEstado('Este video no se puede leer en tu navegador. Probá con otro archivo (por ejemplo, un video grabado con la cámara) y mandame el diagnóstico.');
});
$('btnPlay').onclick = () => alternarReproduccion();
$('btnPlayBarra').onclick = () => alternarReproduccion();
$('seek').onpointerdown = () => { seekArrastrando = true; };
$('seek').oninput = (e) => {
  if (!origen.duration) return;
  origen.currentTime = (+e.target.value) * origen.duration;
  $('tiempo').textContent = `${formatoTiempo(origen.currentTime)} / ${formatoTiempo(origen.duration)}`;
};
$('seek').onchange = () => { seekArrastrando = false; refrescarVista(); };
$('mejorarLuz').onchange = () => { invalidarProceso(); borrar('cuadros').catch(() => {}); setEstado('Cambiaste la luz: al tocar Ver se vuelve a procesar el video.'); refrescarVista(); };

canvas.onclick = () => {
  if (ignorarClick) { ignorarClick = false; return; }
  if (playing) detener(false);
};

// ---------- modo de interfaz: simple (por defecto) o avanzado ----------
// Simple: video, fondo, formato, capas básicas y exportar.
// Avanzado: además encuadre, zonas seguras, ajustes de imagen y edición detallada de capas.
function aplicarModo(modo) {
  const simple = modo !== 'avanzado';
  document.body.classList.toggle('simple', simple);
  $('modoSimple').classList.toggle('sel', simple);
  $('modoAvanzado').classList.toggle('sel', !simple);
  try { localStorage.setItem('radar-editor-modo', simple ? 'simple' : 'avanzado'); } catch (e) { /* sin almacenamiento */ }
}
$('modoSimple').onclick = () => aplicarModo('simple');
$('modoAvanzado').onclick = () => aplicarModo('avanzado');
let modoGuardado = 'simple';
try { modoGuardado = localStorage.getItem('radar-editor-modo') || 'simple'; } catch (e) { /* sin almacenamiento */ }
aplicarModo(modoGuardado);

// ---------- diseño de la pantalla: clásica, tarjetas o pestañas ----------
const VISTAS = ['clasica', 'tarjetas', 'pestanas'];
const NOMBRES_VISTA = { clasica: 'Clásica', tarjetas: 'Tarjetas', pestanas: 'Pestañas' };
let panelActivo = 'video';

function mostrarPanel(nombre) {
  panelActivo = nombre;
  document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('activo', p.dataset.panel === nombre));
  document.querySelectorAll('#pestanas button').forEach((b) => b.classList.toggle('sel', b.dataset.panel === nombre));
}

function aplicarVista(vista) {
  const v = VISTAS.includes(vista) ? vista : 'clasica';
  VISTAS.forEach((x) => document.body.classList.remove('vista-' + x));
  document.body.classList.add('vista-' + v);
  $('vistaSel').value = v;
  $('cambiarVista').textContent = `▶ ${NOMBRES_VISTA[v].toUpperCase()}`;
  mostrarPanel(panelActivo);
  try { localStorage.setItem('radar-editor-vista', v); } catch (e) { /* sin almacenamiento */ }
}

document.querySelectorAll('#pestanas button').forEach((b) => {
  b.onclick = () => mostrarPanel(b.dataset.panel);
});
$('vistaSel').onchange = (e) => aplicarVista(e.target.value);
// botón flotante: pasa a la siguiente vista (Clásica → Tarjetas → Pestañas → Clásica)
$('cambiarVista').onclick = () => {
  const actual = VISTAS.findIndex((v) => document.body.classList.contains('vista-' + v));
  aplicarVista(VISTAS[(actual + 1) % VISTAS.length]);
};

let vistaGuardada = 'clasica';
try { vistaGuardada = localStorage.getItem('radar-editor-vista') || 'clasica'; } catch (e) { /* sin almacenamiento */ }
aplicarVista(vistaGuardada);

// ---------- arranque ----------
marcoEl.hidden = !zonaSeguraEl.checked;
FUENTES.forEach((f) => {
  const o = document.createElement('option');
  o.value = f;
  o.textContent = f;
  $('fuenteCapa').appendChild(o);
});
aplicarFormato();
pintarFondos();
pintarCapas();
pedirPersistencia();
restaurarTodo().catch((e) => anotar('ERROR', 'restaurar: ' + e.message));
$('descartar').onclick = async () => {
  if (!confirm('¿Borrar el video, el procesamiento y el proyecto guardados?')) return;
  await borrarTodo();
  location.reload();
};

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
