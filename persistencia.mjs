// Guarda en el almacenamiento del navegador (IndexedDB) el video, el procesamiento y el proyecto,
// para que no se pierdan al cerrar la app. Todo queda en este dispositivo.

const NOMBRE_DB = 'radar-editor';
const TIENDA = 'kv';
let dbPromesa = null;

function abrir() {
  if (!dbPromesa) {
    dbPromesa = new Promise((res, rej) => {
      const req = indexedDB.open(NOMBRE_DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(TIENDA);
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
  }
  return dbPromesa;
}

function transaccion(modo, fn) {
  return abrir().then((db) => new Promise((res, rej) => {
    const tx = db.transaction(TIENDA, modo);
    const store = tx.objectStore(TIENDA);
    let resultado;
    const req = fn(store);
    if (req) req.onsuccess = () => { resultado = req.result; };
    tx.oncomplete = () => res(resultado);
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error);
  }));
}

export const guardar = (clave, valor) => transaccion('readwrite', (s) => s.put(valor, clave));
export const leer = (clave) => transaccion('readonly', (s) => s.get(clave));
export const borrar = (clave) => transaccion('readwrite', (s) => s.delete(clave));
export const borrarTodo = () => transaccion('readwrite', (s) => s.clear());

// Pide al navegador que no borre estos datos cuando le falte espacio.
export async function pedirPersistencia() {
  try {
    return (await navigator.storage?.persist?.()) === true;
  } catch {
    return false;
  }
}
