package dev.cinder.phone

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import com.caverock.androidsvg.SVG

const val SVG_MAX_BYTES = 2_000_000
const val SVG_MAX_PX = 4096

private val reDoctype = Regex("<!(DOCTYPE|ENTITY)[^>]*(\\[[\\s\\S]*?]\\s*)?>", RegexOption.IGNORE_CASE)
private val reScript = Regex("<script\\b[\\s\\S]*?(</script\\s*>|$)", RegexOption.IGNORE_CASE)
private val reForeign = Regex("<foreignObject\\b[\\s\\S]*?(</foreignObject\\s*>|$)", RegexOption.IGNORE_CASE)
private val reOnAttr = Regex("\\s+on[a-z]+\\s*=\\s*(\"[^\"]*\"|'[^']*'|[^\\s>]+)", RegexOption.IGNORE_CASE)
private val reHref = Regex("\\s+(xlink:)?href\\s*=\\s*(\"([^\"]*)\"|'([^']*)')", RegexOption.IGNORE_CASE)
private val reExtUrl = Regex("url\\(\\s*['\"]?\\s*(?!#)[^)]*\\)", RegexOption.IGNORE_CASE)
private val reImport = Regex("@import[^;]*;?", RegexOption.IGNORE_CASE)
private val reJsUri = Regex("javascript:", RegexOption.IGNORE_CASE)

/**
 * Makes model-written SVG safe to draw: no scripts, foreignObject, event attributes, DOCTYPE/entities,
 * external references (only "#id" hrefs and url(#id) stay). Returns null when it is not a usable <svg> or too large.
 */
fun sanitizeSvg(src: String): String? {
    if (src.length > SVG_MAX_BYTES) return null
    var s = src.trim()
    val start = s.indexOf("<svg", ignoreCase = true)
    if (start < 0) return null
    s = s.substring(start)
    s = reDoctype.replace(s, "")
    s = reScript.replace(s, "")
    s = reForeign.replace(s, "")
    s = reOnAttr.replace(s, "")
    s = reHref.replace(s) { m ->
        val v = (m.groups[3]?.value ?: m.groups[4]?.value ?: "").trim()
        if (v.startsWith("#")) m.value else ""
    }
    s = reImport.replace(s, "")
    s = reExtUrl.replace(s, "none")
    s = reJsUri.replace(s, "")
    s = Regex("<(image|use)\\b[^>]*>", RegexOption.IGNORE_CASE).replace(s) { m ->
        // an <image> left without any href draws nothing; an <use> with #id is fine
        if (m.value.startsWith("<image", ignoreCase = true)) "" else m.value
    }
    if (!s.contains("</svg", ignoreCase = true) && !s.trimEnd().endsWith("/>")) return null
    return s
}

/** Rasterises sanitised SVG on a white-less (transparent) canvas, longest side capped at [maxPx]. */
fun renderSvg(src: String, maxPx: Int = 1600, background: Int = Color.TRANSPARENT): Bitmap? {
    val clean = sanitizeSvg(src) ?: return null
    return try {
        val svg = SVG.getFromString(clean)
        var w = svg.documentWidth; var h = svg.documentHeight
        val vb = svg.documentViewBox
        if (w <= 0f || h <= 0f) { if (vb != null) { w = vb.width(); h = vb.height() } }
        if (w <= 0f || h <= 0f) { w = 512f; h = 512f }
        val cap = maxPx.coerceIn(64, SVG_MAX_PX).toFloat()
        val scale = cap / maxOf(w, h)
        val bw = (w * scale).toInt().coerceIn(1, SVG_MAX_PX); val bh = (h * scale).toInt().coerceIn(1, SVG_MAX_PX)
        svg.setDocumentWidth(bw.toFloat()); svg.setDocumentHeight(bh.toFloat())
        if (vb == null) svg.setDocumentViewBox(0f, 0f, w, h)
        val bmp = Bitmap.createBitmap(bw, bh, Bitmap.Config.ARGB_8888)
        val c = Canvas(bmp); c.drawColor(background)
        svg.renderToCanvas(c)
        bmp
    } catch (e: Throwable) { null }
}
