// Pruebas del parser de guion. Ejecutar: node tests/guion.test.mjs
import assert from 'node:assert/strict';
import { parsearGuion, claveClip, claveImagen } from '../guion.mjs';

// 1. Marcas explícitas: cámara y [IMAGEN] como bloque propio en su posición
{
  const b = parsearGuion(`Hola, te cuento una estafa nueva.

[IMAGEN: celular con mensaje falso]

[CAMARA]

Así funciona.

[CAMARA recorte]`);
  assert.deepEqual(b.map((x) => x.tipo), ['voz', 'imagen', 'camara', 'voz', 'camara']);
  assert.equal(b[1].prompt, 'celular con mensaje falso');
  assert.equal(b[1].sugerida, false);
  assert.equal(b[2].recorte, false);
  assert.equal(b[4].recorte, true);
}

// 2. Guion de Radar: título y hashtags son nota, secciones con tiempo son voz
{
  const b = parsearGuion(`Defensas Digitales — La estafa de la semana (~45s, vertical 9:16)

GANCHO (0:00–0:03): Nueva estafa por WhatsApp.

DESARROLLO: [0:03–0:13] Muestra cómo llega el mensaje falso. Después te piden los datos.

TEXTO EN PANTALLA: · ⚠️ La nueva estafa

COPY DEL POSTEO: Nueva estafa.

No esperes a que te pase.

#estafas #seguridaddigital`);
  assert.deepEqual(b.map((x) => x.tipo), [
    'nota', // título
    'voz', // GANCHO
    'voz', // DESARROLLO
    'imagen', // sugerida por "Muestra cómo llega..."
    'nota', // TEXTO EN PANTALLA
    'nota', // COPY DEL POSTEO
    'nota', // continuación del copy
    'nota', // hashtags
  ]);
  assert.equal(b[1].seccion, 'GANCHO');
  assert.equal(b[1].inicio, '0:00');
  assert.equal(b[1].fin, '0:03');
  assert.equal(b[1].texto, 'Nueva estafa por WhatsApp.');
  assert.equal(b[2].inicio, '0:03');
  assert.equal(b[2].texto, 'Muestra cómo llega el mensaje falso. Después te piden los datos.');
  assert.equal(b[3].prompt, 'Muestra cómo llega el mensaje falso.');
  assert.equal(b[3].sugerida, true);
}

// 2b. Un prompt de imagen que dice "vertical 9:16" no se toma como título
{
  const b = parsearGuion('Hola a todos.\n\nUn escudo sobre un celular. Formato vertical 9:16. Sin texto.');
  assert.equal(b[0].tipo, 'voz');
  assert.equal(b[1].tipo, 'voz');
}

// 2c. Viñetas de TEXTO EN PANTALLA se convierten en bloques de texto
{
  const b = parsearGuion(`GANCHO (0:00–0:03): Hola.

TEXTO EN PANTALLA:
· ⚠️ Nueva estafa
· NO des tu clave`);
  const textos = b.filter((x) => x.tipo === 'texto').map((x) => x.texto);
  assert.deepEqual(textos, ['⚠️ Nueva estafa', 'NO des tu clave']);
}

// 3. Sección con nombre sin tiempos
{
  const b = parsearGuion('CIERRE / CTA: Compartilo con tu familia.');
  assert.equal(b[0].tipo, 'voz');
  assert.equal(b[0].seccion, 'CIERRE / CTA');
  assert.equal(b[0].texto, 'Compartilo con tu familia.');
}

// 4. Texto vacío y espacios extra
{
  assert.deepEqual(parsearGuion(''), []);
  assert.deepEqual(parsearGuion('   \n\n   '), []);
  assert.equal(parsearGuion('\n\n  Uno  \n\n\n\nDos\n').length, 2);
}

// 5. Las claves dependen del contenido, no de la posición
{
  const a = parsearGuion('Uno\n\nDos');
  const b = parsearGuion('Dos\n\nUno');
  assert.equal(claveClip(a[0]), claveClip(b[1]));
  assert.notEqual(claveClip(a[0]), claveClip(a[1]));
  assert.match(claveImagen({ prompt: 'x' }), /^img-guion:/);
}

console.log('guion.test.mjs: todas las pruebas pasaron');
