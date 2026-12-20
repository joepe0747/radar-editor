// Reordena un MP4/MOV para que el índice (moov) quede antes de los datos (mdat).
// No recodifica nada: solo mueve cajas y corrige los desplazamientos (stco/co64).
// Sin pérdida de calidad: los bytes de audio y video son los mismos.

function leerCajas(view, ini, fin) {
  const cajas = [];
  let pos = ini;
  while (pos + 8 <= fin) {
    let size = view.getUint32(pos);
    const tipo = String.fromCharCode(view.getUint8(pos + 4), view.getUint8(pos + 5), view.getUint8(pos + 6), view.getUint8(pos + 7));
    let cab = 8;
    if (size === 1) { size = Number(view.getBigUint64(pos + 8)); cab = 16; }
    else if (size === 0) size = fin - pos;
    if (size < cab || pos + size > fin) break;
    cajas.push({ tipo, inicio: pos, ini: pos + cab, fin: pos + size });
    pos += size;
  }
  return cajas;
}

// Suma `delta` a cada desplazamiento de datos dentro del índice.
function ajustarDesplazamientos(view, ini, fin, delta) {
  for (const c of leerCajas(view, ini, fin)) {
    if (c.tipo === 'trak' || c.tipo === 'mdia' || c.tipo === 'minf' || c.tipo === 'stbl') {
      ajustarDesplazamientos(view, c.ini, c.fin, delta);
    } else if (c.tipo === 'stco') {
      const n = view.getUint32(c.ini + 4);
      for (let i = 0; i < n; i++) {
        const p = c.ini + 8 + 4 * i;
        view.setUint32(p, view.getUint32(p) + delta);
      }
    } else if (c.tipo === 'co64') {
      const n = view.getUint32(c.ini + 4);
      for (let i = 0; i < n; i++) {
        const p = c.ini + 8 + 8 * i;
        view.setBigUint64(p, view.getBigUint64(p) + BigInt(delta));
      }
    }
  }
}

// Devuelve { buf, cambio, motivo }. Si el archivo ya está bien, devuelve el mismo buffer.
export function aFaststart(buf) {
  const view = new DataView(buf);
  const cajas = leerCajas(view, 0, buf.byteLength);
  const moov = cajas.find((c) => c.tipo === 'moov');
  const mdat = cajas.find((c) => c.tipo === 'mdat');
  if (!moov || !mdat) return { buf, cambio: false, motivo: 'sin moov o mdat (no es MP4 clásico)' };
  if (moov.inicio < mdat.inicio) return { buf, cambio: false, motivo: 'el índice ya está al inicio' };

  const copiaMoov = new Uint8Array(buf.slice(moov.inicio, moov.fin));
  const vistaMoov = new DataView(copiaMoov.buffer);
  const delta = copiaMoov.byteLength;
  // Los datos se corren hacia atrás porque el moov se inserta antes que ellos.
  // Los desplazamientos apuntan a posiciones absolutas: se suma el tamaño del moov.
  ajustarDesplazamientos(vistaMoov, 8, copiaMoov.byteLength, delta);

  const ftyp = cajas.find((c) => c.tipo === 'ftyp');
  const inicioDatos = ftyp ? ftyp.fin : 0;
  const salida = new Uint8Array(buf.byteLength);
  let p = 0;
  if (ftyp) { salida.set(new Uint8Array(buf, 0, ftyp.fin), 0); p = ftyp.fin; }
  salida.set(copiaMoov, p); p += copiaMoov.byteLength;
  for (const c of cajas) {
    if (c.tipo === 'moov' || c.tipo === 'ftyp') continue;
    salida.set(new Uint8Array(buf, c.inicio, c.fin - c.inicio), p);
    p += c.fin - c.inicio;
  }
  if (p !== salida.byteLength) return { buf, cambio: false, motivo: 'tamaño inesperado; se conserva el original' };
  void inicioDatos;
  return { buf: salida.buffer, cambio: true, motivo: 'índice movido al inicio (sin recodificar)' };
}
