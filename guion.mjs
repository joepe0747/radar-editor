// Convierte el guión pegado en bloques: voz, cámara, imagen y nota (texto de producción que no se lee).
//
// Reglas, en este orden:
//   [CAMARA] / [CAMARA recorte]   bloque de cámara (sin / con recorte)
//   [IMAGEN: descripción]         bloque de imagen en esa posición
//   Título de la nota o hashtags  nota
//   TEXTO EN PANTALLA:, PLAN DE TOMAS:, COPY DEL POSTEO:, etc.
//                                 nota, y todos los párrafos siguientes también son nota
//                                 hasta la próxima sección con tiempo o nombre
//   GANCHO (0:00–0:03): texto     voz con inicio y fin
//   CIERRE / CTA: texto           voz con nombre de sección
//   Cualquier otro párrafo        voz
//
// Imágenes sugeridas: dentro de un bloque de voz, cada frase que empieza con
// "Muestra", "Mostrar", "Se ve" o "En pantalla" genera un bloque de imagen sugerido
// justo después, con esa frase como prompt. Se puede editar o borrar.

const MARCA_CAMARA = /^\[CAMARA(\s+recorte)?\]$/i;
const MARCA_IMAGEN = /^\[IMAGEN:\s*([\s\S]+?)\]$/i;
const TITULO_NOTA = /vertical\s+9:16|~\s*\d+\s*s\b/i;
const SECCION_PRODUCCION = /^(PLAN DE TOMAS|TEXTO EN PANTALLA|COPY DEL POSTEO|T[ÍI]TULO|HASHTAGS?|DESCRIPCI[ÓO]N)\b/i;
const TIEMPO = /^([A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ /]*?)\s*:?\s*[([]?\s*(\d+:\d{2})\s*[–-]\s*(\d+:\d{2})\s*[)\]]?\s*:?\s*([\s\S]*)$/;
const SECCION_NOMBRE = /^([A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ /]{2,}?)\s*:\s*([\s\S]*)$/;
const PISTA_IMAGEN = /^(Muestra|Mostr[áa]|Se ve|En pantalla)\b/i;

function nuevoBloque(tipo, datos) {
  return Object.assign(
    { tipo, texto: '', recorte: false, prompt: '', sugerida: false, seccion: null, inicio: null, fin: null },
    datos,
  );
}

function frasesConPista(texto) {
  return texto
    .split(/(?<=[.!?])\s+/)
    .map((f) => f.trim())
    .filter((f) => PISTA_IMAGEN.test(f));
}

export function parsearGuion(texto) {
  const parrafos = String(texto || '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  const bloques = [];
  let enProduccion = false;

  for (const [indice, p] of parrafos.entries()) {
    const cam = p.match(MARCA_CAMARA);
    if (cam) {
      bloques.push(nuevoBloque('camara', { recorte: Boolean(cam[1]) }));
      enProduccion = false;
      continue;
    }

    const img = p.match(MARCA_IMAGEN);
    if (img) {
      bloques.push(nuevoBloque('imagen', { prompt: img[1].trim() }));
      continue;
    }

    // Solo el primer párrafo puede ser título: un prompt de imagen también dice "vertical 9:16".
    if ((indice === 0 && TITULO_NOTA.test(p.split('\n')[0])) || p.startsWith('#')) {
      bloques.push(nuevoBloque('nota', { texto: p }));
      continue;
    }

    if (SECCION_PRODUCCION.test(p)) {
      const seccion = p.split(':')[0].trim();
      // Las viñetas de TEXTO EN PANTALLA se convierten en bloques de texto, que se muestran sobre el video.
      if (/^TEXTO EN PANTALLA/i.test(seccion)) {
        for (const linea of p.split('\n')) {
          const m = linea.match(/^\s*[·•-]\s*(.+)$/);
          if (m) bloques.push(nuevoBloque('texto', { texto: m[1].trim() }));
        }
      }
      bloques.push(nuevoBloque('nota', { texto: p, seccion }));
      enProduccion = true;
      continue;
    }

    const tiempo = p.match(TIEMPO);
    const nombre = !tiempo && p.match(SECCION_NOMBRE);
    if (tiempo || nombre) {
      const seccion = tiempo ? tiempo[1].trim() : nombre[1].trim();
      const cuerpo = tiempo ? tiempo[4].trim() : nombre[2].trim();
      enProduccion = false;
      bloques.push(nuevoBloque('voz', {
        texto: cuerpo,
        seccion,
        inicio: tiempo ? tiempo[2] : null,
        fin: tiempo ? tiempo[3] : null,
      }));
      agregarImagenesSugeridas(bloques, cuerpo);
      continue;
    }

    if (enProduccion) {
      bloques.push(nuevoBloque('nota', { texto: p }));
      continue;
    }

    bloques.push(nuevoBloque('voz', { texto: p }));
    agregarImagenesSugeridas(bloques, p);
  }

  return bloques;
}

function agregarImagenesSugeridas(bloques, texto) {
  for (const frase of frasesConPista(texto)) {
    bloques.push(nuevoBloque('imagen', { prompt: frase, sugerida: true }));
  }
}

// Clave de almacenamiento. Depende del contenido, no de la posición:
// si reordenás el guion, las grabaciones e imágenes siguen asociadas.
export function claveDe(prefijo, texto) {
  let h = 5381;
  for (let i = 0; i < texto.length; i++) {
    h = ((h << 5) + h + texto.charCodeAt(i)) | 0;
  }
  return `${prefijo}:${(h >>> 0).toString(36)}`;
}

export function claveClip(bloque) {
  return claveDe('voz', bloque.texto);
}

export function claveImagen(bloque) {
  return claveDe('img-guion', bloque.prompt);
}
