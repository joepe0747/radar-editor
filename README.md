# Radar Editor

PWA para editar videos en el navegador (celular o PC):

- **Recorte de persona** con el modelo RVM (ONNX Runtime Web).
- **Cambio de fondo**: 4 fondos incluidos o uno propio.
- **Brillo, contraste y nitidez**.
- **Formatos de salida:** 9:16 (Shorts, Reels, TikTok, Estados de WhatsApp) y 16:9 (YouTube).
- **Encuadre:** recortar (llena el cuadro) o encajar (se ve completo, con fondo de marca alrededor).
- **Zonas seguras:** guía en pantalla para que el texto no quede tapado por la interfaz de cada red. No se exporta.
- **Exportación** a WebM, en tiempo real (dura lo mismo que el video).

Todo corre en tu dispositivo: el video no se sube a ningún servidor.

## Uso

1. Abrí la página y elegí un video.
2. Elegí un fondo o subí uno propio.
3. Ajustá brillo, contraste y nitidez.
4. Tocá **Ver** para revisar, o **Grabar y descargar** para exportar.

Dejá la pantalla encendida y no cambies de app mientras graba.

## Publicar en GitHub Pages

Settings → Pages → Source: `main` / root. La app queda en `https://joepe0747.github.io/radar-editor/`.

## Limitaciones

- En celulares de gama baja el procesamiento puede ser más lento que el video. En PC rinde mejor.
- La grabación sale en WebM. Para MP4 hace falta convertir después.
- En Safari, la grabación puede no funcionar. Usá Chrome.
- El recorte se calcula a 768 píxeles de lado mayor, así que los bordes de la persona son menos finos que en el video original.

## Licencia

El modelo `model/rvm.onnx` es Robust Video Matting, con licencia GPL-3.0. Revisá la licencia antes de reutilizar el modelo fuera de uso personal.
