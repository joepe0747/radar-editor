// Radar Editor · recorte de persona (RVM, ONNX Runtime Web) + fondo + brillo/contraste/nitidez
// + formatos de salida (9:16 y 16:9) + encuadre + zonas seguras.
// Todo corre en el navegador. El video no se sube a ningún servidor.

const $ = (id) => document.getElementById(id);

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

const PROC_LADO_MAX = 768;    // resolución del recorte (lado mayor). Más alto = mejor borde, más lento.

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

function setEstado(t) { $('estado').textContent = t; }
function formatoActual() { return FORMATOS[$('formato').value] || FORMATOS.vertical; }
function encuadreActual() { return $('encuadre').value; }

// ---------- modelo ----------
async function asegurarModelo() {
  if (session) return;
  setEstado('Cargando modelo de recorte… (la primera vez tarda un poco)');
  session = await ort.InferenceSession.create('model/rvm.onnx', { executionProviders: ['wasm'] });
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

// ---------- video de entrada ----------
function prepararVideo() {
  vw = origen.videoWidth;
  vh = origen.videoHeight;

  const pk = PROC_LADO_MAX / Math.max(vw, vh);
  procW = Math.round((vw * pk) / 8) * 8;
  procH = Math.round((vh * pk) / 8) * 8;
  pCanvas.width = procW; pCanvas.height = procH;
  fgCanvas.width = procW; fgCanvas.height = procH;

  tieneFg = false;
  aplicarFormato();
  $('vistaPrevia').disabled = false;
  $('grabar').disabled = false;
  setEstado(`Video listo: ${vw}×${vh}. Tocá Ver o Grabar.`);
}

// ---------- un cuadro ----------
async function procesarFrame() {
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
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    f[p] = fgr[i] * 255;
    f[p + 1] = fgr[n + i] * 255;
    f[p + 2] = fgr[2 * n + i] * 255;
    f[p + 3] = pha[i] * 255;
  }
  fgCtx.putImageData(fd, 0, 0);
  tieneFg = true;
  componer();
  ajustar();
}

// fondo de marca + persona encima, en la posición que dicta el encuadre
function componer() {
  octx.globalCompositeOperation = 'source-over';
  octx.drawImage(bgCanvas, 0, 0, outW, outH);
  if (tieneFg && vw) {
    const r = rectanguloVideo();
    octx.drawImage(fgCanvas, r.dx, r.dy, r.dw, r.dh);
  }
}

// brillo, contraste y nitidez sobre el cuadro compuesto
function ajustar() {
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
}

// ---------- bucle en tiempo real ----------
function alCuadro() {
  if (!playing) return;
  if (!busy) {
    busy = true;
    procesarFrame()
      .catch((err) => { console.error(err); setEstado('Error: ' + err.message); playing = false; })
      .finally(() => { busy = false; });
  }
  if (origen.duration) {
    $('prog').hidden = false;
    $('prog').value = origen.currentTime / origen.duration;
  }
  if (origen.requestVideoFrameCallback) origen.requestVideoFrameCallback(alCuadro);
  else requestAnimationFrame(alCuadro);
}

async function reproducir(grabar) {
  if (!origen.src || !outW) return;
  if (playing) return;
  await asegurarModelo();
  estadosIniciales();

  if (!audioCtx) {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    mediaSrc = audioCtx.createMediaElementSource(origen);
    mediaDest = audioCtx.createMediaStreamDestination();
    mediaSrc.connect(mediaDest);
  }
  if (audioCtx.state === 'suspended') await audioCtx.resume();
  mediaSrc.connect(audioCtx.destination);

  origen.currentTime = 0;
  if (grabar) {
    if (typeof MediaRecorder === 'undefined') {
      setEstado('Este navegador no puede grabar video. Probá con Chrome.');
      return;
    }
    const stream = new MediaStream([
      ...canvas.captureStream(30).getVideoTracks(),
      ...mediaDest.stream.getAudioTracks(),
    ]);
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus')
      ? 'video/webm;codecs=vp9,opus' : 'video/webm';
    chunks = [];
    recorder = new MediaRecorder(stream, { mimeType: mime });
    recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    recorder.onstop = () => descargar(new Blob(chunks, { type: 'video/webm' }));
    recorder.start(500);
  }

  playing = true;
  setEstado(grabar ? 'Grabando… tocá la imagen para cortar.' : 'Reproduciendo… tocá la imagen para parar.');
  origen.onended = () => detener(true);
  await origen.play();
  alCuadro();
}

function detener(terminoSolo) {
  if (!playing && !recorder) return;
  playing = false;
  origen.pause();
  if (recorder && recorder.state !== 'inactive') {
    recorder.stop();
  }
  recorder = null;
  $('prog').hidden = true;
  if (!terminoSolo) setEstado('Parado.');
}

function descargar(blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `radar-editado-${$('formato').value}-${Date.now()}.webm`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setEstado('Listo. Se descargó el video (WebM).');
}

// ---------- eventos ----------
$('archivo').onchange = (e) => {
  const f = e.target.files[0];
  if (!f) return;
  detener(true);
  origen.src = URL.createObjectURL(f);
  origen.onloadedmetadata = () => prepararVideo();
  origen.load();
};

$('fondoPropio').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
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

$('vistaPrevia').onclick = () => reproducir(false);
$('grabar').onclick = () => reproducir(true);
canvas.onclick = () => { if (playing) detener(false); };

// ---------- arranque ----------
marcoEl.hidden = !zonaSeguraEl.checked;
aplicarFormato();
pintarFondos();
cargarFondo(FONDOS[0].src).catch((e) => setEstado(e.message));

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
