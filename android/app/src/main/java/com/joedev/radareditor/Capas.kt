package com.joedev.radareditor

// Modelo de capas del editor (sin dependencias de Android, así se puede probar en JVM).
// Mismo criterio que la versión web: hasta 10 capas, orden de abajo hacia arriba,
// posición en fracción del cuadro de salida (0..1) y escala según el tipo.

enum class TipoCapa { PERSONA, IMAGEN, TEXTO }

enum class ModoInterfaz { SIMPLE, AVANZADO }

data class Capa(
    val id: Int,
    val tipo: TipoCapa,
    val cx: Float = 0.5f,
    val cy: Float = 0.5f,
    // persona: multiplicador del encuadre · imagen: ancho en fracción del cuadro · texto: tamaño de letra en fracción del ancho
    val escala: Float,
    val opacidad: Float = 1f,
    val texto: String = "",
    val fuente: String = "Anton",
    val colorHex: String = "#FFFFFF",
    val uri: String? = null,
    val nombre: String = "",
)

class EditorCapas(val maximo: Int = MAX_CAPAS) {

    private val lista = mutableListOf<Capa>()
    private var siguienteId = 1

    var seleccion: Int = -1
        private set

    val capas: List<Capa> get() = lista.toList()

    val cantidad: Int get() = lista.size

    fun capaSeleccionada(): Capa? = lista.getOrNull(seleccion)

    fun agregar(
        tipo: TipoCapa,
        escala: Float,
        texto: String = "",
        fuente: String = "Anton",
        uri: String? = null,
        nombre: String = "",
    ): Result<Capa> {
        if (lista.size >= maximo) {
            return Result.failure(IllegalStateException("Llegaste al máximo de $maximo capas"))
        }
        val capa = Capa(
            id = siguienteId++,
            tipo = tipo,
            escala = escala,
            texto = texto,
            fuente = fuente,
            uri = uri,
            nombre = nombre,
        )
        lista.add(capa)
        seleccion = lista.lastIndex
        return Result.success(capa)
    }

    // La persona va siempre al fondo. Solo puede haber una.
    fun agregarPersona(): Result<Capa> {
        if (lista.any { it.tipo == TipoCapa.PERSONA }) {
            return Result.failure(IllegalStateException("La persona ya está en el cuadro"))
        }
        if (lista.size >= maximo) {
            return Result.failure(IllegalStateException("Llegaste al máximo de $maximo capas"))
        }
        val capa = Capa(id = siguienteId++, tipo = TipoCapa.PERSONA, escala = 1f)
        lista.add(0, capa)
        seleccion = 0
        return Result.success(capa)
    }

    fun seleccionar(indice: Int) {
        if (indice in lista.indices) seleccion = indice
    }

    // Mueve una capa de un lugar a otro de la lista (0 = fondo, último = arriba).
    fun mover(desde: Int, hacia: Int): Boolean {
        if (desde !in lista.indices || hacia !in lista.indices) return false
        val capa = lista.removeAt(desde)
        lista.add(hacia, capa)
        seleccion = hacia
        return true
    }

    fun borrarSeleccion(): Boolean {
        if (seleccion !in lista.indices) return false
        lista.removeAt(seleccion)
        seleccion = minOf(seleccion, lista.lastIndex)
        return true
    }

    fun actualizar(indice: Int, cambio: (Capa) -> Capa) {
        if (indice in lista.indices) lista[indice] = cambio(lista[indice])
    }

    // Posición entre -0.2 y 1.2 para permitir arrastrar un poco fuera del cuadro.
    fun posicionar(indice: Int, cx: Float, cy: Float) {
        actualizar(indice) { it.copy(cx = cx.coerceIn(-0.2f, 1.2f), cy = cy.coerceIn(-0.2f, 1.2f)) }
    }

    companion object {
        const val MAX_CAPAS = 10
    }
}
