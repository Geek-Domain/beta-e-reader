package com.readest.native_bridge

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class OcrPdfEngineTest {
    @Test
    fun sanitizeOcrLangMapsLocaleAndFallsBackToEng() {
        val available = setOf("eng", "fra")
        assertEquals("eng", OcrPdfEngine.sanitizeOcrLang("en-US", available))
        assertEquals("fra", OcrPdfEngine.sanitizeOcrLang("fr_FR", available))
        assertEquals("eng", OcrPdfEngine.sanitizeOcrLang("de-DE", available))
        assertEquals("eng", OcrPdfEngine.sanitizeOcrLang(null, available))
    }

    @Test
    fun computeRenderScaleUpscalesSmallPdfPagesAndClampsLargeOnes() {
        val smallScale = OcrPdfEngine.computeRenderScale(612, 792, 2200)
        assertTrue("expected upscale > 2.5, got $smallScale", smallScale > 2.5f && smallScale <= 4.0f)
        val hugeScale = OcrPdfEngine.computeRenderScale(6000, 8000, 2200)
        assertEquals(0.5f, hugeScale, 0.001f)
    }

    @Test
    fun normalizeConfidenceClampsToUnitInterval() {
        assertEquals(0.0, OcrPdfEngine.normalizeOcrConfidence(-10), 0.0001)
        assertEquals(0.84, OcrPdfEngine.normalizeOcrConfidence(84), 0.0001)
        assertEquals(1.0, OcrPdfEngine.normalizeOcrConfidence(120), 0.0001)
    }

    @Test
    fun normalizeOcrTextCleansWindowsLineEndingsAndExtraBlankLines() {
        val raw = "  Line one  \r\n\r\n\r\nLine two\rLine three   \n\n\n"
        assertEquals("Line one\n\nLine two\nLine three", OcrPdfEngine.normalizeOcrText(raw))
    }
}
