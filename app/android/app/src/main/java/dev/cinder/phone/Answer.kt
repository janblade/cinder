package dev.cinder.phone

/** One piece of an assistant answer: plain text, an ABC music block or an SVG picture. */
sealed class Part {
    data class Text(val text: String) : Part()
    data class Abc(val src: String) : Part()
    data class Svg(val src: String) : Part()
}

private val bareSvg = Regex("<svg\\b[\\s\\S]*?</svg\\s*>", RegexOption.IGNORE_CASE)

/**
 * Splits an answer into text / ```abc / ```svg / bare <svg> parts. A fence that is not closed yet
 * (still streaming) stays plain text, so half an ABC tune is never drawn.
 */
fun splitAnswer(text: String): List<Part> {
    val out = ArrayList<Part>()
    val lines = text.replace("\r\n", "\n").split('\n')
    val plain = StringBuilder()
    fun flushPlain() {
        if (plain.isEmpty()) return
        val s = plain.toString(); plain.setLength(0)
        var pos = 0
        for (m in bareSvg.findAll(s)) {
            if (m.range.first > pos) out += Part.Text(s.substring(pos, m.range.first))
            out += Part.Svg(m.value); pos = m.range.last + 1
        }
        if (pos < s.length) out += Part.Text(s.substring(pos))
    }
    var i = 0
    while (i < lines.size) {
        val t = lines[i].trim()
        val lang = if (t.startsWith("```")) t.removePrefix("```").trim().lowercase() else null
        if (lang == "abc" || lang == "svg") {
            var j = i + 1
            while (j < lines.size && !lines[j].trim().startsWith("```")) j++
            if (j < lines.size) {   // closed
                flushPlain()
                val body = lines.subList(i + 1, j).joinToString("\n")
                out += if (lang == "abc") Part.Abc(body) else Part.Svg(body)
                i = j + 1; continue
            }
        }
        if (plain.isNotEmpty()) plain.append('\n')
        plain.append(lines[i]); i++
    }
    flushPlain()
    return out.filter { !(it is Part.Text && it.text.isBlank()) }
}
