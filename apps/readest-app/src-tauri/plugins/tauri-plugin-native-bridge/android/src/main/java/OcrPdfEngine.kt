package com.readest.native_bridge

import android.app.Activity
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import com.googlecode.tesseract.android.TessBaseAPI
import java.io.File
import java.io.IOException
import kotlin.math.max
import kotlin.math.roundToInt

data class OcrPdfResult(
    val text: String,
    val confidence: Double,
    val rotationDeg: Int,
    val columnsDetected: Int,
    val langHint: String,
)

object OcrPdfEngine {
    private const val TESSDATA_DIR_NAME = "tessdata"
    private const val DEFAULT_LANG = "eng"
    private const val DEFAULT_MAX_LONG_EDGE = 2200
    private val engineLock = Any()

    fun sanitizeOcrLang(langHint: String?, availableLangs: Set<String>): String {
        val raw = langHint?.trim()?.lowercase()?.substringBefore('-')?.substringBefore('_').orEmpty()
        val mapped = when (raw) {
            "", "en", "eng" -> "eng"
            "fr", "fra" -> "fra"
            "de", "deu" -> "deu"
            "es", "spa" -> "spa"
            "pt", "por" -> "por"
            "it", "ita" -> "ita"
            "ar", "ara" -> "ara"
            else -> raw
        }
        return when {
            availableLangs.contains(mapped) -> mapped
            availableLangs.contains(DEFAULT_LANG) -> DEFAULT_LANG
            availableLangs.isNotEmpty() -> availableLangs.first()
            else -> DEFAULT_LANG
        }
    }

    fun computeRenderScale(pageWidth: Int, pageHeight: Int, maxLongEdge: Int): Float {
        val safeWidth = max(1, pageWidth)
        val safeHeight = max(1, pageHeight)
        val longEdge = max(safeWidth, safeHeight).toFloat()
        val target = (if (maxLongEdge > 0) maxLongEdge else DEFAULT_MAX_LONG_EDGE)
            .coerceIn(600, 3200)
            .toFloat()
        return (target / longEdge).coerceIn(0.5f, 4.0f)
    }

    fun normalizeOcrConfidence(meanConfidence: Int): Double =
        (meanConfidence.coerceIn(0, 100) / 100.0)

    fun normalizeOcrText(rawText: String): String =
        rawText
            .replace("\r\n", "\n")
            .replace('\r', '\n')
            .lines()
            .joinToString("\n") { it.trimEnd() }
            .replace(Regex("\n{3,}"), "\n\n")
            .trim()

    fun ensureBundledTessdata(context: Context): Pair<File, Set<String>> {
        val baseDir = context.filesDir
        val tessDir = File(baseDir, TESSDATA_DIR_NAME)
        if (!tessDir.exists() && !tessDir.mkdirs()) {
            throw IOException("Failed to create tessdata directory")
        }
        val assetFiles = context.assets.list(TESSDATA_DIR_NAME).orEmpty()
            .filter { it.endsWith(".traineddata") }
        for (fileName in assetFiles) {
            val target = File(tessDir, fileName)
            if (target.isFile && target.length() > 0L) continue
            val tmp = File(tessDir, "$fileName.tmp")
            context.assets.open("$TESSDATA_DIR_NAME/$fileName").use { input ->
                tmp.outputStream().use { output -> input.copyTo(output) }
            }
            if (tmp.length() <= 0L) {
                tmp.delete()
                throw IOException("Bundled OCR model $fileName is empty")
            }
            if (!tmp.renameTo(target)) {
                tmp.copyTo(target, overwrite = true)
                tmp.delete()
            }
        }
        val installed = tessDir.listFiles()
            .orEmpty()
            .filter { it.isFile && it.length() > 0L && it.name.endsWith(".traineddata") }
            .map { it.name.removeSuffix(".traineddata") }
            .toSet()
        if (installed.isEmpty()) {
            throw IOException("No offline OCR language data installed")
        }
        return baseDir to installed
    }

    fun recognizePdfPage(
        activity: Activity,
        filePath: String,
        pageIndex: Int,
        maxLongEdge: Int,
        langHint: String?,
    ): OcrPdfResult = synchronized(engineLock) {
        val (dataParentDir, availableLangs) = ensureBundledTessdata(activity)
        val resolvedLang = sanitizeOcrLang(langHint, availableLangs)

        val descriptor = if (filePath.startsWith("content://")) {
            activity.contentResolver.openFileDescriptor(Uri.parse(filePath), "r")
                ?: throw IOException("Failed to open PDF content URI")
        } else {
            val file = File(filePath)
            if (!file.isFile) throw IOException("PDF file does not exist")
            ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        }

        val bitmap = descriptor.use { fd ->
            PdfRenderer(fd).use { renderer ->
                if (renderer.pageCount <= 0) throw IOException("PDF has no pages")
                val safeIndex = pageIndex.coerceIn(0, renderer.pageCount - 1)
                renderer.openPage(safeIndex).use { page ->
                    val scale = computeRenderScale(page.width, page.height, maxLongEdge)
                    val width = max(1, (page.width * scale).roundToInt())
                    val height = max(1, (page.height * scale).roundToInt())
                    val bmp = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
                    bmp.eraseColor(Color.WHITE)
                    page.render(
                        bmp,
                        null,
                        null,
                        PdfRenderer.Page.RENDER_MODE_FOR_PRINT,
                    )
                    bmp
                }
            }
        }

        val tess = TessBaseAPI()
        try {
            if (!tess.init(dataParentDir.absolutePath, resolvedLang)) {
                throw IOException("Failed to initialize offline OCR engine for $resolvedLang")
            }
            tess.pageSegMode = TessBaseAPI.PageSegMode.PSM_AUTO
            tess.setImage(bitmap)
            val cleaned = normalizeOcrText(tess.utF8Text.orEmpty())
            val confidence = normalizeOcrConfidence(tess.meanConfidence())
            OcrPdfResult(
                text = cleaned,
                confidence = confidence,
                rotationDeg = 0,
                columnsDetected = 1,
                langHint = resolvedLang,
            )
        } finally {
            try {
                tess.recycle()
            } finally {
                bitmap.recycle()
            }
        }
    }
}
