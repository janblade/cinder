package dev.cinder.phone

import org.json.JSONObject

sealed class SseEvent {
    data class Start(val requestId: String) : SseEvent()
    data class Reasoning(val text: String) : SseEvent()
    data class Delta(val text: String) : SseEvent()
    data class Done(val tokensOut: Int, val tps: Double) : SseEvent()
    data class Error(val message: String) : SseEvent()
}

/** Line based text/event-stream parser. Feed lines (without the line break); events come out via [onEvent]. */
class SseParser(private val onEvent: (name: String, data: String) -> Unit) {
    private var name: String? = null
    private val data = StringBuilder()
    private var hasData = false

    fun feedLine(line: String) {
        if (line.isEmpty()) { dispatch(); return }
        if (line.startsWith(":")) return
        val colon = line.indexOf(':')
        val field = if (colon < 0) line else line.substring(0, colon)
        var value = if (colon < 0) "" else line.substring(colon + 1)
        if (value.startsWith(" ")) value = value.substring(1)
        when (field) {
            "event" -> name = value
            "data" -> { if (hasData) data.append('\n'); data.append(value); hasData = true }
        }
    }

    /** Call at end of stream so a last event without a blank line is not lost. */
    fun finish() = dispatch()

    private fun dispatch() {
        if (hasData) onEvent(name ?: "", data.toString())
        name = null; data.setLength(0); hasData = false
    }
}

/** Turns one SSE event into a typed one; unknown events give null. */
fun decodeSseEvent(name: String, data: String): SseEvent? {
    val j = try { JSONObject(data) } catch (e: Exception) { return null }
    val type = name.ifEmpty { j.optString("type") }
    fun text() = j.optString("text", j.optString("delta", j.optString("content", "")))
    return when (type) {
        "start" -> SseEvent.Start(j.optString("requestId"))
        "reasoning" -> SseEvent.Reasoning(text())
        "delta" -> SseEvent.Delta(text())
        "done" -> SseEvent.Done(j.optInt("tokensOut"), j.optDouble("tps", 0.0))
        "error" -> SseEvent.Error(j.optString("message", "Error"))
        else -> null
    }
}
