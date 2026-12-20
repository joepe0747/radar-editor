# Radar Editor · Estado del avance

Última actualización: 2026-12-20

Este archivo es el punto de retoma. Cada sesión de trabajo debe actualizarlo: qué se hizo, qué quedó pendiente y dónde.

## Versión web (PWA, GitHub Pages)

Hecho:
- Recorte de persona con RVM (ONNX Runtime Web), fondos de marca, brillo, contraste y nitidez.
- Formatos 9:16 y 16:9, encuadre recortar/encajar, zonas seguras en pantalla.
- Motor de capas: persona, imagen/sticker y texto, hasta 10 capas, arrastre sobre la vista previa, orden, tipografías de Google Fonts.
- Modo Simple (por defecto) y Avanzado, guardado en el navegador.
- Caché del service worker: `radar-editor-v4`.

Sin probar todavía en navegador real (solo se verificó la sintaxis con `node --check`):
- Arrastre de capas y grabación con capas.
- Modo Simple/Avanzado en pantalla chica.

Pendiente:
- Mockup de celular: video detrás de la pantalla del sticker.
- Más tipografías (lista `FUENTES` en `app.js` y enlace en `index.html`).
- Características propias: verificador de estafas, modo marca, subtítulos alineados al guion.

## Versión Android (nativa, `android/`)

Hecho:
- Proyecto Gradle con reproductor Media3 y botón para elegir video. El workflow `Android APK` compiló la versión de arranque (run 50631861199, success).
- `Capas.kt`: modelo de capas sin dependencias de Android (`EditorCapas`, máximo 10, `TipoCapa`, `ModoInterfaz`). Se agregó en la misma sesión que este archivo y **no está compilado todavía**.

Pendiente, en orden:
1. Compilar `Capas.kt` con el workflow y corregir si falla.
2. Render de capas sobre el video (Compose Canvas o overlay de Media3).
3. Selector Simple/Avanzado en la pantalla.
4. Recorte de persona (ML Kit Selfie Segmentation u otro modelo ONNX).
5. Exportación con Media3 Transformer.

## Decisiones

- Dos interfaces (Simple y Avanzado) en web y Android. Las dos comparten el modelo de capas.
- Futuro: Windows (desktop) y Play Store. No se arranca esa parte hasta que la versión web esté probada.
- Las capas se mantienen simples de agregar: un botón por tipo, sin paneles de configuración largos.
