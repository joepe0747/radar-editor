package com.joedev.radareditor

import android.os.Bundle
import android.widget.Button
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.media3.common.MediaItem
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView

/**
 * Radar Editor (Android, primera versión).
 * Paso 1: elegir un video del dispositivo y reproducirlo.
 * Los pasos siguientes (recorte, fondo, ajustes, exportación) se suman acá.
 */
class MainActivity : ComponentActivity() {

    private lateinit var player: ExoPlayer

    private val elegirVideo = registerForActivityResult(
        ActivityResultContracts.GetContent()
    ) { uri ->
        if (uri != null) {
            player.setMediaItem(MediaItem.fromUri(uri))
            player.prepare()
            player.play()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        player = ExoPlayer.Builder(this).build()
        findViewById<PlayerView>(R.id.player).player = player

        findViewById<Button>(R.id.elegir).setOnClickListener {
            elegirVideo.launch("video/*")
        }
    }

    override fun onStop() {
        super.onStop()
        player.pause()
    }

    override fun onDestroy() {
        player.release()
        super.onDestroy()
    }
}
