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
import java.net.HttpURLConnection
import java.net.URL
import kotlin.math.max
import kotlin.math.roundToInt

data class OcrPdfResult(
    val text: String,
    val confidence: Double,
    val rotationDeg: Int,
    val columnsDetected: Int,
    val langHint: String,
)

data class OcrLangPackInfo(
    val code: String,
    val sizeBytes: Long,
    val bundled: Boolean,
)

object OcrPdfEngine {
    private const val TESSDATA_DIR_NAME = "tessdata"
    private const val DEFAULT_LANG = "eng"
    private const val DEFAULT_MAX_LONG_EDGE = 2200
    private const val MIN_PACK_BYTES = 100_000L
    private const val TESSDATA_FAST_BASE = "https://github.com/tesseract-ocr/tessdata_fast/raw/main"
    private val engineLock = Any()

    val ALLOWED_OCR_LANGS: Set<String> = setOf(
        "eng", "fra", "spa", "deu", "por", "ita", "ara",
        "chi_sim", "jpn", "kor", "rus", "nld", "pol", "tur",
        "hin", "vie", "ukr", "swe", "yor", "ibo", "hau",
    )

    private fun mapIsoLang(raw: String): String = when (raw) {
        "", "en", "eng" -> "eng"
        "fr", "fra" -> "fra"
        "de", "deu" -> "deu"
        "es", "spa" -> "spa"
        "pt", "por" -> "por"
        "it", "ita" -> "ita"
        "ar", "ara" -> "ara"
        "zh", "chi_sim", "zho" -> "chi_sim"
        "ja", "jpn" -> "jpn"
        "ko", "kor" -> "kor"
        "ru", "rus" -> "rus"
        "nl", "nld" -> "nld"
        "pl", "pol" -> "pol"
        "tr", "tur" -> "tur"
        "hi", "hin" -> "hin"
        "vi", "vie" -> "vie"
        "uk", "ukr" -> "ukr"
        "sv", "swe" -> "swe"
        "yo", "yor" -> "yor"
        "ig", "ibo" -> "ibo"
        "ha", "hau" -> "hau"
        else -> raw
    }

    fun sanitizeOcrLang(langHint: String?, availableLangs: Set<String>): String {
        val parts = langHint
            ?.split('+', ',')
            ?.map { it.trim().lowercase().substringBefore('-').substringBefore('_') }
            ?.filter { it.isNotEmpty() }
            .orEmpty()
        val resolved = LinkedHashSet<String>()
        for (part in parts) {
            val mapped = mapIsoLang(part)
            if (availableLangs.contains(mapped)) {
                resolved.add(mapped)
            }
        }
        if (resolved.isNotEmpty()) {
            return resolved.joinToString("+")
        }
        return when {
            availableLangs.contains(DEFAULT_LANG) -> DEFAULT_LANG
            availableLangs.isNotEmpty() -> availableLangs.first()
            else -> DEFAULT_LANG
        }
    }

    fun listInstalledLanguagePacks(context: Context): List<OcrLangPackInfo> = synchronized(engineLock) {
        val (baseDir, _) = ensureBundledTessdata(context)
        val tessDir = File(baseDir, TESSDATA_DIR_NAME)
        val bundledSet = context.assets.list(TESSDATA_DIR_NAME).orEmpty()
            .filter { it.endsWith(".traineddata") }
            .map { it.removeSuffix(".traineddata") }
            .toSet()
        tessDir.listFiles()
            .orEmpty()
            .filter { it.isFile && it.length() > 0L && it.name.endsWith(".traineddata") }
            .sortedBy { it.name }
            .map { file ->
                val code = file.name.removeSuffix(".traineddata")
                OcrLangPackInfo(
                    code = code,
                    sizeBytes = file.length(),
                    bundled = bundledSet.contains(code),
                )
            }
    }

    fun downloadLanguagePack(context: Context, langCode: String): OcrLangPackInfo {
        val code = mapIsoLang(langCode.trim().lowercase())
        if (!ALLOWED_OCR_LANGS.contains(code)) {
            throw IllegalArgumentException("Unsupported OCR language pack: $langCode")
        }
        val (baseDir, _) = synchronized(engineLock) { ensureBundledTessdata(context) }
        val tessDir = File(baseDir, TESSDATA_DIR_NAME)
        val target = File(tessDir, "$code.traineddata")
        val tmp = File(tessDir, "$code.traineddata.part")
        val url = URL("$TESSDATA_FAST_BASE/$code.traineddata")
        val conn = (url.openConnection() as HttpURLConnection).apply {
            connectTimeout = 30_000
            readTimeout = 60_000
            instanceFollowRedirects = true
            setRequestProperty("User-Agent", "Beta-E-Reader-Android")
        }
        try {
            val status = conn.responseCode
            if (status !in 200..299) {
                throw IOException("Failed to download $code OCR pack (HTTP $status)")
            }
            conn.inputStream.use { input ->
                tmp.outputStream().use { output -> input.copyTo(output) }
            }
            val size = tmp.length()
            if (size < MIN_PACK_BYTES) {
                tmp.delete()
                throw IOException("Downloaded $code OCR pack is incomplete ($size bytes)")
            }
            val header = ByteArray(16)
            val readCount = tmp.inputStream().use { it.read(header) }
            if (readCount > 0) {
                val headText = String(header, 0, readCount, Charsets.UTF_8).trimStart().lowercase()
                if (headText.startsWith("<html") || headText.startsWith("<!doc")) {
                    tmp.delete()
                    throw IOException("Unexpected HTML response while downloading $code OCR pack")
                }
            }
            synchronized(engineLock) {
                if (!tmp.renameTo(target)) {
                    tmp.copyTo(target, overwrite = true)
                    tmp.delete()
                }
            }
            return OcrLangPackInfo(code = code, sizeBytes = target.length(), bundled = code == DEFAULT_LANG)
        } finally {
            conn.disconnect()
            if (tmp.exists() && tmp != target) tmp.delete()
        }
    }

    fun deleteLanguagePack(context: Context, langCode: String): Boolean = synchronized(engineLock) {
        val code = mapIsoLang(langCode.trim().lowercase())
        if (code == DEFAULT_LANG) {
            throw IllegalArgumentException("The default English OCR pack cannot be removed")
        }
        if (!ALLOWED_OCR_LANGS.contains(code)) {
            throw IllegalArgumentException("Unsupported OCR language pack: $langCode")
        }
        val tessDir = File(context.filesDir, TESSDATA_DIR_NAME)
        val target = File(tessDir, "$code.traineddata")
        if (!target.exists()) return@synchronized false
        target.delete()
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
