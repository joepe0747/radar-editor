// Convierte el guión pegado en bloques.
// Reglas (cada marca va en su propio párrafo, separado por una línea en blanco):
//   [CAMARA]            bloque de cámara sin recorte
//   [CAMARA recorte]    bloque de cámara con recorte de la persona
//   [IMAGEN: texto]     imagen asociada al bloque anterior (o al siguiente si es el primero)
//   cualquier otro párrafo: bloque de voz con ese texto

const MARCA_CAMARA = /^\[CAMARA(\s+recorte)?\]$/i;
const MARCA_IMAGEN = /^\[IMAGEN:\s*(.+?)\]$/i;

function nuevoBloque(tipo, datos) {
  return Object.assign({ tipo, texto: '', recorte: false, imagenes: [] }, datos);
}

export function parsearGuion(texto) {
  const parrafos = String(texto || '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  const bloques = [];
  let imagenesPendientes = [];

  for (const p of parrafos) {
    const cam = p.match(MARCA_CAMARA);
    if (cam) {
      const b = nuevoBloque('camara', { recorte: Boolean(cam[1]) });
      b.imagenes.push(...imagenesPendientes);
      imagenesPendientes = [];
      bloques.push(b);
      continue;
    }

    const img = p.match(MARCA_IMAGEN);
    if (img) {
      const imagen = { prompt: img[1].trim() };
      const previo = bloques[bloques.length - 1];
      if (previo) previo.imagenes.push(imagen);
      else imagenesPendientes.push(imagen);
      continue;
    }

    const b = nuevoBloque('voz', { texto: p });
    b.imagenes.push(...imagenesPendientes);
    imagenesPendientes = [];
    bloques.push(b);
  }

  return bloques;
}

// Clave de almacenamiento del audio de un bloque de voz.
// Depende del texto, no de la posición: si reordenás el guion, la grabación sigue asociada.
export function claveClip(bloque) {
  let h = 5381;
  for (let i = 0; i < bloque.texto.length; i++) {
    h = ((h << 5) + h + bloque.texto.charCodeAt(i)) | 0;
  }
  return `voz:${(h >>> 0).toString(36)}`;
}
