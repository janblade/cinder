package dev.cinder.phone

import org.junit.Assert.*
import org.junit.Test

class ParsersTest {
    @Test fun pairUrl() {
        val p = parsePairUrl("cinder://pair?u=http%3A%2F%2F192.168.1.20%3A8792&k=ab%2Bc%3D%26x")!!
        assertEquals("http://192.168.1.20:8792", p.baseUrl)
        assertEquals("ab+c=&x", p.key)
    }
    @Test fun pairUrlAddsSchemeAndTrimsSlash() {
        assertEquals("http://10.0.0.5:8792", parsePairUrl("cinder://pair?k=abc&u=10.0.0.5%3A8792%2F")!!.baseUrl)
    }
    @Test fun pairUrlRejects() {
        assertNull(parsePairUrl("http://example.com"))
        assertNull(parsePairUrl("cinder://pair?u=http%3A%2F%2Fa"))
        assertNull(parsePairUrl("cinder://pair"))
    }
    @Test fun normalize() {
        assertEquals("http://192.168.1.2:8792", normalizeBase(" 192.168.1.2:8792/ "))
        assertEquals("https://h", normalizeBase("https://h/"))
        assertEquals("http://192.168.31.145:47932", normalizeBase("http://192.168.31.145:47932/v1"))
        assertEquals("http://h:1", normalizeBase("h:1/cinder/v1/"))
    }

    private fun parse(text: String): List<SseEvent> {
        val out = ArrayList<SseEvent>()
        val p = SseParser { n, d -> decodeSseEvent(n, d)?.let(out::add) }
        text.split("\n").forEach { p.feedLine(it.removeSuffix("\r")) }
        p.finish()
        return out
    }

    @Test fun sseFullStream() {
        val ev = parse(
            "event: start\ndata: {\"requestId\":\"r1\"}\n\n" +
            ": keepalive\n\n" +
            "event: reasoning\ndata: {\"text\":\"hmm\"}\n\n" +
            "event: delta\ndata: {\"text\":\"Hel\"}\n\nevent: delta\ndata: {\"text\":\"lo\"}\n\n" +
            "event: done\ndata: {\"tokensOut\":12,\"tps\":34.5}\n\n"
        )
        assertEquals(listOf(
            SseEvent.Start("r1"), SseEvent.Reasoning("hmm"), SseEvent.Delta("Hel"), SseEvent.Delta("lo"), SseEvent.Done(12, 34.5)
        ), ev)
    }
    @Test fun sseCrlfAndNoTrailingBlank() {
        val ev = parse("event: delta\r\ndata: {\"text\":\"x\"}\r\n\r\nevent: error\r\ndata: {\"message\":\"boom\"}")
        assertEquals(listOf(SseEvent.Delta("x"), SseEvent.Error("boom")), ev)
    }
    @Test fun sseTypeInsideJsonAndUnknownIgnored() {
        val ev = parse("data: {\"type\":\"delta\",\"text\":\"a\"}\n\nevent: weird\ndata: {}\n\ndata: not json\n\n")
        assertEquals(listOf<SseEvent>(SseEvent.Delta("a")), ev)
    }
    @Test fun markdownBlocks() {
        val b = parseMarkdownBlocks("# T\n\ntext **b**\n\n- one\n1. two\n\n```kotlin\nval a = 1\n```\nafter")
        assertEquals(MdBlock.Heading(1, "T"), b[0])
        assertEquals(MdBlock.Para("text **b**"), b[1])
        assertEquals(MdBlock.Bullet("\u2022", "one"), b[2])
        assertEquals(MdBlock.Bullet("1.", "two"), b[3])
        assertEquals(MdBlock.Code("kotlin", "val a = 1"), b[4])
        assertEquals(MdBlock.Para("after"), b[5])
    }
    @Test fun markdownUnterminatedFence() {
        assertEquals(listOf<MdBlock>(MdBlock.Code("", "x\ny")), parseMarkdownBlocks("```\nx\ny"))
    }
}
