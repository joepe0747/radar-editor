// Pruebas del parser de guion. Ejecutar: node tests/guion.test.mjs
import assert from 'node:assert/strict';
import { parsearGuion, claveClip } from '../guion.mjs';

// 1. Párrafos de voz, cámara con y sin recorte, imagen asociada al bloque anterior
{
  const b = parsearGuion(`Hola, te cuento una estafa nueva.

[IMAGEN: celular con mensaje falso]

[CAMARA]

Así funciona.

[CAMARA recorte]`);
  assert.equal(b.length, 4);
  assert.deepEqual(b.map((x) => x.tipo), ['voz', 'camara', 'voz', 'camara']);
  assert.equal(b[0].imagenes[0].prompt, 'celular con mensaje falso');
  assert.equal(b[1].recorte, false);
  assert.equal(b[3].recorte, true);
  assert.equal(b[2].texto, 'Así funciona.');
}

// 2. Imagen al principio del guion se asocia al primer bloque que venga
{
  const b = parsearGuion(`[IMAGEN: portada]

Texto de apertura.`);
  assert.equal(b.length, 1);
  assert.equal(b[0].imagenes[0].prompt, 'portada');
}

// 3. Texto vacío y espacios extra
{
  assert.deepEqual(parsearGuion(''), []);
  assert.deepEqual(parsearGuion('   \n\n   '), []);
  assert.equal(parsearGuion('\n\n  Uno  \n\n\n\nDos\n').length, 2);
}

// 4. La clave depende del texto, no de la posición
{
  const a = parsearGuion('Uno\n\nDos');
  const b = parsearGuion('Dos\n\nUno');
  assert.equal(claveClip(a[0]), claveClip(b[1]));
  assert.notEqual(claveClip(a[0]), claveClip(a[1]));
}

console.log('guion.test.mjs: todas las pruebas pasaron');
