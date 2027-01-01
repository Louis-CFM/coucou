package com.coucou.android.ui

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.core.content.FileProvider
import com.coucou.android.R
import com.coucou.android.core.RecapStory
import com.coucou.android.core.YearTotals
import java.io.File

/**
 * The year's recap as a picture, drawn here and handed to Android's share sheet: counts, the type and the agent's name, nothing else.
 * It is written to the app's cache (one file, replaced each time) and only the app the person picks may read it.
 */
internal object RecapShare {
    private const val W = 1080
    private const val H = 1920

    fun share(context: Context, t: YearTotals, nameOf: (String) -> String, bg: Color, ink: Color, accent: Color) {
        runCatching {
            val dir = File(context.cacheDir, "recap").apply { mkdirs() }
            val file = File(dir, "coucou-${t.year}.png")
            val picture = draw(context, t, nameOf, bg.toArgb(), ink.toArgb(), accent.toArgb())
            file.outputStream().use { picture.compress(Bitmap.CompressFormat.PNG, 100, it) }
            picture.recycle()
            val uri = FileProvider.getUriForFile(context, context.packageName + ".share", file)
            val send = Intent(Intent.ACTION_SEND).setType("image/png").putExtra(Intent.EXTRA_STREAM, uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            send.clipData = ClipData.newRawUri(null, uri)
            context.startActivity(Intent.createChooser(send, context.getString(R.string.recap_share)))
        }
    }

    private fun draw(context: Context, t: YearTotals, nameOf: (String) -> String, bg: Int, ink: Int, accent: Int): Bitmap {
        val bitmap = Bitmap.createBitmap(W, H, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(bg)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        val bold = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)

        /** A centred line, made smaller until it fits the width. */
        fun line(text: String, y: Float, size: Float, colour: Int, face: Typeface = Typeface.DEFAULT) {
            paint.color = colour
            paint.typeface = face
            paint.textAlign = Paint.Align.CENTER
            paint.textSize = size
            val wide = paint.measureText(text)
            if (wide > W - 120f) paint.textSize = size * (W - 120f) / wide
            canvas.drawText(text, W / 2f, y, paint)
        }

        line("coucou · ${t.year}", 140f, 48f, ink, bold)
        // Mochi, simply: the soft white body, two eyes and two cheeks.
        paint.color = 0xFFFFFFFF.toInt()
        canvas.drawRoundRect(RectF(360f, 250f, 720f, 540f), 160f, 140f, paint)
        paint.color = 0xFF1A1A1A.toInt()
        canvas.drawRoundRect(RectF(455f, 365f, 490f, 420f), 17f, 17f, paint)
        canvas.drawRoundRect(RectF(590f, 365f, 625f, 420f), 17f, 17f, paint)
        paint.color = 0x55FF6B9D
        canvas.drawOval(RectF(400f, 430f, 455f, 462f), paint)
        canvas.drawOval(RectF(625f, 430f, 680f, 462f), paint)

        line(context.getString(R.string.ny_title, t.year), 690f, 72f, ink, bold)
        line(recapPersonaName(context, RecapStory.persona(t)), 810f, 88f, accent, bold)
        var y = 960f
        for ((label, value) in yearRecapWords(context, t, nameOf).rows) {
            line(label, y, 44f, ink)
            line(value, y + 100f, 80f, accent, bold)
            y += 220f
        }
        line(yearRecapWords(context, t, nameOf).since, H - 90f, 36f, ink)
        return bitmap
    }
}
