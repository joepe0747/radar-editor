// Identifica el contenido de un archivo de video leyendo sus cajas MP4/MOV.
// No decodifica nada: solo lee metadatos. Pensado para correr en el navegador y en Node.

const txt = (view, pos) => String.fromCharCode(view.getUint8(pos), view.getUint8(pos + 1), view.getUint8(pos + 2), view.getUint8(pos + 3));
const hex2 = (n) => n.toString(16).toUpperCase().padStart(2, '0');

export function leerCajas(view, inicio, fin) {
  const cajas = [];
  let pos = inicio;
  while (pos + 8 <= fin) {
    let size = view.getUint32(pos);
    const tipo = txt(view, pos + 4);
    let cab = 8;
    if (size === 1) { size = Number(view.getBigUint64(pos + 8)); cab = 16; }
    else if (size === 0) size = fin - pos;
    if (size < cab || pos + size > fin) break;
    cajas.push({ tipo, inicio: pos, ini: pos + cab, fin: pos + size });
    pos += size;
  }
  return cajas;
}

const hijo = (view, caja, tipo) => (caja ? leerCajas(view, caja.ini, caja.fin).find((c) => c.tipo === tipo) : undefined);

function analizarPista(view, trak) {
  const mdia = hijo(view, trak, 'mdia');
  const mdhd = hijo(view, mdia, 'mdhd');
  const hdlr = hijo(view, mdia, 'hdlr');
  const stbl = hijo(view, hijo(view, mdia, 'minf'), 'stbl');
  const stsd = hijo(view, stbl, 'stsd');
  const stsz = hijo(view, stbl, 'stsz');
  if (!mdhd || !hdlr || !stsd) return null;

  const tipoPista = txt(view, hdlr.ini + 8);       // 'vide', 'soun', ...
  const ver = view.getUint8(mdhd.ini);
  const escala = ver === 1 ? view.getUint32(mdhd.ini + 20) : view.getUint32(mdhd.ini + 12);
  const duracionTicks = ver === 1 ? Number(view.getBigUint64(mdhd.ini + 24)) : view.getUint32(mdhd.ini + 16);
  const duracion = escala ? duracionTicks / escala : 0;
  const muestras = stsz ? view.getUint32(stsz.ini + 8) : 0;

  const entrada = leerCajas(view, stsd.ini + 8, stsd.fin)[0];
  if (!entrada) return null;
  const codigo = entrada.tipo;                      // avc1, hvc1, mp4a, ...
  const pista = { tipo: tipoPista, codigo, duracion, muestras };

  if (tipoPista === 'vide') {
    pista.ancho = view.getUint16(entrada.ini + 24);
    pista.alto = view.getUint16(entrada.ini + 26);
    pista.fps = duracion ? +(muestras / duracion).toFixed(2) : 0;
    const avcC = hijo(view, { ini: entrada.ini + 78, fin: entrada.fin }, 'avcC');
    if (codigo === 'avc1' && avcC) {
      const p = view.getUint8(avcC.ini + 1), c = view.getUint8(avcC.ini + 2), l = view.getUint8(avcC.ini + 3);
      pista.codecWeb = `avc1.${hex2(p)}${hex2(c)}${hex2(l)}`;
      pista.nombreCodec = 'H.264 (AVC)';
    } else if (codigo === 'hvc1' || codigo === 'hev1') {
      pista.nombreCodec = 'H.265 (HEVC)';
    } else {
      pista.nombreCodec = codigo;
    }
  } else if (tipoPista === 'soun') {
    pista.canales = view.getUint16(entrada.ini + 16);
    pista.frecuencia = view.getUint32(entrada.ini + 24) / 65536;
    pista.nombreCodec = codigo === 'mp4a' ? 'AAC' : codigo;
    pista.codecWeb = codigo === 'mp4a' ? 'mp4a.40.2' : null;
  } else {
    pista.nombreCodec = codigo;
  }
  return pista;
}

// Analiza un ArrayBuffer con el archivo completo.
export function analizarMp4(buf) {
  const view = new DataView(buf);
  const top = leerCajas(view, 0, buf.byteLength);
  const ftyp = top.find((c) => c.tipo === 'ftyp');
  const moov = top.find((c) => c.tipo === 'moov');
  const mdat = top.find((c) => c.tipo === 'mdat');
  if (!ftyp || !moov) return { contenedor: 'desconocido', nota: 'No tiene cajas ftyp/moov: no es MP4 o MOV.' };

  const marca = txt(view, ftyp.ini);
  const pistas = leerCajas(view, moov.ini, moov.fin)
    .filter((c) => c.tipo === 'trak')
    .map((t) => analizarPista(view, t))
    .filter(Boolean);
  return {
    contenedor: marca.startsWith('qt') ? 'MOV (QuickTime)' : 'MP4',
    marca,
    bytes: buf.byteLength,
    duracion: Math.max(0, ...pistas.map((p) => p.duracion)),
    bitrateMbps: +((buf.byteLength * 8) / Math.max(0.001, Math.max(0, ...pistas.map((p) => p.duracion))) / 1e6).toFixed(2),
    // Si moov viene después de mdat, el navegador puede fallar al leer archivos grandes.
    indiceAlInicio: !mdat || moov.inicio < mdat.inicio,
    pistas,
  };
}

// Qué pasa con el video al exportarlo a MP4 H.264. Es la regla que muestra la app.
// ORIGINAL: el flujo se copia tal cual (sin tocar nada).
// SIN_PERDIDA: cambia solo el contenedor; el flujo de video es el mismo.
// RECOMPRIMIDO: se vuelve a codificar; hay pérdida de información.
export function clasificarSalida(info) {
  const v = info.pistas.find((p) => p.tipo === 'vide');
  if (!v) return { nivel: 'RECOMPRIMIDO', texto: 'No hay video identificado: se recodifica.' };
  const esH264 = v.codecWeb && v.codecWeb.startsWith('avc1');
  if (esH264 && info.contenedor === 'MP4') {
    return { nivel: 'ORIGINAL', texto: 'Flujo original: se copia sin recodificar.' };
  }
  if (esH264) {
    return { nivel: 'SIN_PERDIDA', texto: 'Sin pérdida de video: cambia solo el contenedor (H.264 se mantiene).' };
  }
  return { nivel: 'RECOMPRIMIDO', texto: `Recomprimido: ${v.nombreCodec} se convierte a H.264. Hay pérdida de información.` };
}
