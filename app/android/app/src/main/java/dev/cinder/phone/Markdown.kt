package dev.cinder.phone

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

sealed class MdBlock {
    data class Code(val lang: String, val text: String) : MdBlock()
    data class Heading(val level: Int, val text: String) : MdBlock()
    data class Bullet(val marker: String, val text: String) : MdBlock()
    data class Quote(val text: String) : MdBlock()
    data class Para(val text: String) : MdBlock()
}

/** Small block parser: fenced code, headings, bullets, numbered lists, quotes, paragraphs. */
fun parseMarkdownBlocks(src: String): List<MdBlock> {
    val out = ArrayList<MdBlock>()
    val lines = src.replace("\r\n", "\n").split('\n')
    var i = 0
    val para = StringBuilder()
    fun flush() { if (para.isNotEmpty()) { out += MdBlock.Para(para.toString()); para.setLength(0) } }
    while (i < lines.size) {
        val line = lines[i]
        val t = line.trimStart()
        if (t.startsWith("```")) {
            flush()
            val lang = t.removePrefix("```").trim()
            val code = StringBuilder()
            i++
            while (i < lines.size && !lines[i].trimStart().startsWith("```")) {
                if (code.isNotEmpty()) code.append('\n')
                code.append(lines[i]); i++
            }
            out += MdBlock.Code(lang, code.toString())
            i++; continue   // unterminated fences (streaming) simply run to the end
        }
        val h = Regex("^(#{1,6})\\s+(.*)$").find(t)
        val b = Regex("^([-*+])\\s+(.*)$").find(t)
        val n = Regex("^(\\d{1,3}[.)])\\s+(.*)$").find(t)
        when {
            line.isBlank() -> flush()
            h != null -> { flush(); out += MdBlock.Heading(h.groupValues[1].length, h.groupValues[2]) }
            b != null -> { flush(); out += MdBlock.Bullet("\u2022", b.groupValues[2]) }
            n != null -> { flush(); out += MdBlock.Bullet(n.groupValues[1], n.groupValues[2]) }
            t.startsWith(">") -> { flush(); out += MdBlock.Quote(t.removePrefix(">").trim()) }
            else -> { if (para.isNotEmpty()) para.append('\n'); para.append(line) }
        }
        i++
    }
    flush()
    return out
}

private val inlineRe = Regex("""`([^`\n]+)`|\*\*([^*\n]+)\*\*|__([^_\n]+)__|\*([^*\n]+)\*|\[([^\]\n]+)]\(([^)\s]+)\)""")

fun inlineMarkdown(text: String, codeBg: Color, linkColor: Color): AnnotatedString = buildAnnotatedString {
    var pos = 0
    for (m in inlineRe.findAll(text)) {
        append(text.substring(pos, m.range.first))
        val g = m.groupValues
        when {
            g[1].isNotEmpty() -> withStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = codeBg)) { append(g[1]) }
            g[2].isNotEmpty() -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(g[2]) }
            g[3].isNotEmpty() -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(g[3]) }
            g[4].isNotEmpty() -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(g[4]) }
            else -> withStyle(SpanStyle(color = linkColor)) { append(g[5]) }
        }
        pos = m.range.last + 1
    }
    append(text.substring(pos))
}

@Composable
fun Markdown(text: String, modifier: Modifier = Modifier) {
    val blocks = remember(text) { parseMarkdownBlocks(text) }
    val codeBg = MaterialTheme.colorScheme.surfaceVariant
    val accent = MaterialTheme.colorScheme.primary
    Column(modifier) {
        for (b in blocks) when (b) {
            is MdBlock.Code -> Column(
                Modifier.padding(vertical = 4.dp).fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(Color(0xFF101012)).padding(10.dp)
            ) {
                if (b.lang.isNotEmpty()) Text(b.lang, color = accent, fontSize = 11.sp)
                Text(
                    b.text, fontFamily = FontFamily.Monospace, fontSize = 13.sp, softWrap = false,
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                )
            }
            is MdBlock.Heading -> Text(
                inlineMarkdown(b.text, codeBg, accent), fontWeight = FontWeight.Bold,
                fontSize = when (b.level) { 1 -> 22.sp; 2 -> 19.sp; else -> 17.sp },
                modifier = Modifier.padding(top = 8.dp, bottom = 2.dp),
            )
            is MdBlock.Bullet -> Row(Modifier.padding(start = 6.dp, top = 1.dp)) {
                Text(b.marker + " ", color = accent)
                Text(inlineMarkdown(b.text, codeBg, accent))
            }
            is MdBlock.Quote -> Text(
                inlineMarkdown(b.text, codeBg, accent), fontStyle = FontStyle.Italic,
                color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(start = 10.dp, top = 2.dp),
            )
            is MdBlock.Para -> Text(inlineMarkdown(b.text, codeBg, accent), modifier = Modifier.padding(vertical = 2.dp))
        }
    }
}
