package dev.cinder.phone

import java.net.URLDecoder

data class Pairing(val baseUrl: String, val key: String)

/** Make "192.168.1.20:8792" into "http://192.168.1.20:8792" (no trailing slash). */
fun normalizeBase(raw: String): String {
    var s = raw.trim()
    if (s.isEmpty()) return s
    if (!s.contains("://")) s = "http://$s"
    s = s.trimEnd('/')
    // People copy the API address the Serving page shows (".../v1"); the app adds its own paths.
    for (suffix in listOf("/cinder/v1", "/v1")) if (s.endsWith(suffix, ignoreCase = true)) { s = s.dropLast(suffix.length).trimEnd('/'); break }
    return s
}

/**
 * Parses cinder://pair?u=<url-encoded base url>&k=<url-encoded key>.
 * Returns null when the text is not a pairing link.
 */
fun parsePairUrl(text: String): Pairing? {
    val t = text.trim()
    if (!t.startsWith("cinder://pair", ignoreCase = true)) return null
    val q = t.indexOf('?')
    if (q < 0) return null
    var u: String? = null
    var k: String? = null
    for (part in t.substring(q + 1).substringBefore('#').split('&')) {
        val eq = part.indexOf('=')
        if (eq < 0) continue
        val name = part.substring(0, eq)
        val value = try { URLDecoder.decode(part.substring(eq + 1), "UTF-8") } catch (e: Exception) { continue }
        if (name == "u") u = value else if (name == "k") k = value
    }
    if (u.isNullOrBlank() || k.isNullOrBlank()) return null
    return Pairing(normalizeBase(u), k)
}
