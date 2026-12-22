package dev.cinder.phone

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.SocketTimeoutException
import java.util.concurrent.TimeUnit

data class ModelInfo(val id: String, val name: String, val loaded: Boolean)
data class HelloInfo(val version: String, val models: List<ModelInfo>, val video: Boolean = false)
data class ChatSummary(val id: String, val title: String, val updatedAt: Long?, val model: String)
data class ChatMessage(val role: String, val text: String, val reasoning: String, val images: List<String>, val at: Long?)
data class ChatDetail(val id: String, val title: String, val model: String, val messages: List<ChatMessage>, val answering: Boolean = false)

/** [code] 0 = could not reach the PC, 401 = wrong key, other = HTTP status. */
class ApiException(val code: Int, message: String) : IOException(message)

/** Epoch ms from a number (ms or s) or an ISO string; null when unknown. */
fun parseTime(v: Any?): Long? = when (v) {
    is Number -> { val l = v.toLong(); if (l in 1..99_999_999_999L) l * 1000 else l.takeIf { it > 0 } }
    is String -> v.toLongOrNull()?.let { parseTime(it) }
        ?: try { java.time.Instant.parse(v).toEpochMilli() } catch (e: Exception) { null }
    else -> null
}

fun parseModels(arr: JSONArray?): List<ModelInfo> {
    if (arr == null) return emptyList()
    val out = ArrayList<ModelInfo>()
    for (i in 0 until arr.length()) {
        when (val o = arr.get(i)) {
            is String -> out += ModelInfo(o, o, false)
            is JSONObject -> {
                val id = o.optString("id", o.optString("name", ""))
                if (id.isNotEmpty()) out += ModelInfo(id, o.optString("name", id).ifEmpty { id }, o.optBoolean("loaded", false))
            }
        }
    }
    return out
}

class CinderClient(baseUrl: String, private val key: String) {
    val base = normalizeBase(baseUrl)
    private val http = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS).writeTimeout(60, TimeUnit.SECONDS).build()
    private val streamHttp = http.newBuilder().readTimeout(10, TimeUnit.MINUTES).build()
    private val json = "application/json".toMediaType()

    private fun req(path: String) = Request.Builder().url("$base/cinder/v1$path").header("Authorization", "Bearer $key")

    private fun fail(e: Exception): ApiException = when (e) {
        is ApiException -> e
        is SocketTimeoutException -> ApiException(0, "No answer from the PC at $base. Check that the phone is on the same Wi-Fi and that Windows Firewall allows Cinder on private networks.")
        else -> ApiException(0, "Cannot reach the PC at $base. Check that the phone is on the same Wi-Fi and that Windows Firewall allows Cinder on private networks.")
    }

    private fun httpError(code: Int, body: String): ApiException {
        val msg = try { JSONObject(body).optJSONObject("error")?.optString("message") ?: JSONObject(body).optString("error") } catch (e: Exception) { "" }
        return when (code) {
            401, 403 -> ApiException(401, "Wrong key (the PC answered $code). Check the key in Cinder's Serving page.")
            409 -> ApiException(409, "This chat is still answering")
            413 -> ApiException(413, "That message or photo is too large for the PC to accept")
            else -> ApiException(code, "The PC answered HTTP $code" + if (msg.isNullOrBlank()) "" else ": $msg")
        }
    }

    private suspend fun exec(request: Request, client: OkHttpClient = http): String = withContext(Dispatchers.IO) {
        val call = client.newCall(request)
        val handle = currentCoroutineContext()[Job]?.invokeOnCompletion { if (it != null) call.cancel() }
        try {
            call.execute().use { r ->
                val body = r.body?.string() ?: ""
                if (!r.isSuccessful) throw httpError(r.code, body)
                body
            }
        } catch (e: ApiException) { throw e
        } catch (e: IOException) { currentCoroutineContext().ensureActive(); throw fail(e)
        } finally { handle?.dispose() }
    }

    suspend fun hello(): HelloInfo {
        val j = JSONObject(exec(req("/hello").get().build()))
        if (j.optString("app") != "cinder") throw ApiException(0, "That address answered, but it is not Cinder.")
        return HelloInfo(j.optString("version"), parseModels(j.optJSONArray("models")), j.optBoolean("video", false))
    }

    suspend fun chats(): List<ChatSummary> {
        val a = JSONArray(exec(req("/chats").get().build()))
        return (0 until a.length()).map {
            val o = a.getJSONObject(it)
            ChatSummary(o.getString("id"), o.optString("title").ifEmpty { "New chat" }, parseTime(o.opt("updatedAt")), o.optString("model"))
        }
    }

    suspend fun chat(id: String): ChatDetail {
        val j = JSONObject(exec(req("/chats/${enc(id)}").get().build()))
        val ms = j.optJSONArray("messages") ?: JSONArray()
        val msgs = (0 until ms.length()).map {
            val m = ms.getJSONObject(it)
            val imgs = m.optJSONArray("images")
            ChatMessage(
                m.optString("role"), m.optString("text"), m.optString("reasoning"),
                if (imgs == null) emptyList() else (0 until imgs.length()).map { i -> imgs.optString(i) },
                parseTime(m.opt("at")),
            )
        }
        return ChatDetail(j.optString("id", id), j.optString("title").ifEmpty { "New chat" }, j.optString("model"), msgs, j.optBoolean("answering", false))
    }

    suspend fun newChat(model: String): String {
        val body = JSONObject().put("model", model).toString().toRequestBody(json)
        return JSONObject(exec(req("/chats").post(body).build())).getString("id")
    }

    suspend fun stop(id: String) {
        exec(req("/chats/${enc(id)}/stop").post("{}".toRequestBody(json)).build())
    }

    fun send(id: String, message: String, model: String, thinking: String, images: List<String>, hint: String? = null): Flow<SseEvent> = flow {
        val bj = JSONObject().put("message", message).put("model", model).put("thinking", thinking).put("images", JSONArray(images))
        if (hint != null) bj.put("hint", hint)
        val b = bj.toString().toRequestBody(json)
        val request = req("/chats/${enc(id)}/send").header("Accept", "text/event-stream").post(b).build()
        val call = streamHttp.newCall(request)
        val handle = currentCoroutineContext()[Job]?.invokeOnCompletion { if (it != null) call.cancel() }
        try {
            val r = try { call.execute() } catch (e: IOException) { currentCoroutineContext().ensureActive(); throw fail(e) }
            r.use {
                if (!it.isSuccessful) throw httpError(it.code, it.body?.string() ?: "")
                val src = it.body!!.source()
                val pending = ArrayDeque<SseEvent>()
                val parser = SseParser { n, d -> decodeSseEvent(n, d)?.let(pending::addLast) }
                try {
                    while (true) {
                        val line = src.readUtf8Line() ?: break
                        parser.feedLine(line)
                        while (pending.isNotEmpty()) emit(pending.removeFirst())
                    }
                } catch (e: IOException) { currentCoroutineContext().ensureActive(); throw fail(e) }
                parser.finish()
                while (pending.isNotEmpty()) emit(pending.removeFirst())
            }
        } finally { handle?.dispose() }
    }.flowOn(Dispatchers.IO)

    // ---------------------------------------------------------------- video
    private val videoHttp = http.newBuilder().readTimeout(10, TimeUnit.MINUTES).writeTimeout(10, TimeUnit.MINUTES).build()

    private fun videoErr(e: Exception): ApiException = if (e is ApiException) e else fail(e)

    /** Streams the content URI to the PC; [onProgress] gets 0..1 (or -1 when the size is unknown). */
    suspend fun videoUpload(open: () -> java.io.InputStream, size: Long, name: String, mime: String, onProgress: (Float) -> Unit): VideoFile = withContext(Dispatchers.IO) {
        val body = object : okhttp3.RequestBody() {
            override fun contentType() = mime.toMediaType()
            override fun contentLength() = size
            override fun writeTo(sink: okio.BufferedSink) {
                open().use { ins ->
                    val buf = ByteArray(64 * 1024); var sent = 0L; var last = 0L
                    while (true) {
                        val n = ins.read(buf); if (n < 0) break
                        sink.write(buf, 0, n); sent += n
                        if (sent - last > 256 * 1024) { last = sent; onProgress(if (size > 0) sent.toFloat() / size else -1f) }
                    }
                }
            }
        }
        val request = req("/video/upload").header("X-File-Name", java.net.URLEncoder.encode(name, "UTF-8")).post(body).build()
        val call = videoHttp.newCall(request)
        val handle = currentCoroutineContext()[Job]?.invokeOnCompletion { if (it != null) call.cancel() }
        try {
            call.execute().use { r ->
                val t = r.body?.string() ?: ""
                if (!r.isSuccessful) throw httpError(r.code, t)
                parseVideoFile(JSONObject(t))
            }
        } catch (e: IOException) { currentCoroutineContext().ensureActive(); throw videoErr(e)
        } finally { handle?.dispose() }
    }

    private fun parseVideoFile(j: JSONObject) = VideoFile(
        j.getString("fileId"), j.optString("name"), j.optDouble("durationS", 0.0), j.optInt("width"), j.optInt("height"),
        j.optDouble("fps", 0.0), j.optBoolean("hasAudio", false), j.optLong("sizeBytes"),
    )

    suspend fun videoPlan(fileId: String, request: String, model: String, chatId: String?): VideoPlan {
        val b = JSONObject().put("fileId", fileId).put("request", request).put("model", model)
        if (!chatId.isNullOrEmpty()) b.put("chatId", chatId)
        val j = JSONObject(exec(req("/video/plan").post(b.toString().toRequestBody(json)).build(), videoHttp))
        return VideoPlan(j.getJSONObject("plan"), j.optString("summary"))
    }

    suspend fun videoRender(fileId: String, plan: JSONObject): String {
        val b = JSONObject().put("fileId", fileId).put("plan", plan)
        return JSONObject(exec(req("/video/render").post(b.toString().toRequestBody(json)).build())).getString("jobId")
    }

    suspend fun videoJob(id: String): VideoJob {
        val j = JSONObject(exec(req("/video/jobs/${enc(id)}").get().build()))
        return VideoJob(j.optString("state"), j.optDouble("progress", 0.0).toFloat(), if (j.has("etaS")) j.optDouble("etaS") else null, j.optString("error"), j.optString("outputId"))
    }

    suspend fun videoCancel(id: String) { exec(req("/video/jobs/${enc(id)}/cancel").post("{}".toRequestBody(json)).build()) }
    suspend fun videoDelete(fileId: String) { exec(req("/video/files/${enc(fileId)}").delete().build()) }

    fun videoFileUrl(fileId: String) = "$base/cinder/v1/video/files/${enc(fileId)}"
    val authHeader: String get() = "Bearer $key"

    suspend fun videoThumb(fileId: String, t: Double): ByteArray = withContext(Dispatchers.IO) {
        val call = http.newCall(req("/video/files/${enc(fileId)}/thumb?t=$t").get().build())
        try { call.execute().use { r -> if (!r.isSuccessful) throw httpError(r.code, ""); r.body!!.bytes() } }
        catch (e: IOException) { throw videoErr(e) }
    }

    /** Copies the result to [out] (the gallery); [onProgress] 0..1. */
    suspend fun videoDownload(fileId: String, out: java.io.OutputStream, onProgress: (Float) -> Unit) = withContext(Dispatchers.IO) {
        val call = videoHttp.newCall(req("/video/files/${enc(fileId)}").get().build())
        val handle = currentCoroutineContext()[Job]?.invokeOnCompletion { if (it != null) call.cancel() }
        try {
            call.execute().use { r ->
                if (!r.isSuccessful) throw httpError(r.code, "")
                val total = r.body!!.contentLength(); var got = 0L
                val src = r.body!!.byteStream(); val buf = ByteArray(64 * 1024)
                while (true) { val n = src.read(buf); if (n < 0) break; out.write(buf, 0, n); got += n; if (total > 0) onProgress(got.toFloat() / total) }
            }
        } catch (e: IOException) { currentCoroutineContext().ensureActive(); throw videoErr(e)
        } finally { handle?.dispose() }
    }

    private fun enc(id: String) = java.net.URLEncoder.encode(id, "UTF-8")
}

data class VideoFile(val fileId: String, val name: String, val durationS: Double, val width: Int, val height: Int, val fps: Double, val hasAudio: Boolean, val sizeBytes: Long)
data class VideoPlan(val plan: JSONObject, val summary: String)
data class VideoJob(val state: String, val progress: Float, val etaS: Double?, val error: String, val outputId: String)
