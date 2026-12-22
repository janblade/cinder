package dev.cinder.phone

import android.app.Application
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import android.util.Base64
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.exifinterface.media.ExifInterface
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream

sealed class Screen {
    object Connect : Screen()
    object Chats : Screen()
    object Chat : Screen()
    object Video : Screen()
}

data class UiMsg(
    val role: String, val text: String, val reasoning: String = "",
    val images: List<String> = emptyList(), val streaming: Boolean = false,
)

val ThinkingLevels = listOf("off", "low", "medium", "high")

class AppVm(app: Application) : AndroidViewModel(app) {
    private val settings = Settings(app)
    private var client: CinderClient? = null
    val video = VideoModel({ client }, viewModelScope, app)
    var hint by mutableStateOf<String?>(null)
    private var videoFromChat = false

    var screen by mutableStateOf<Screen>(Screen.Connect)
    var address by mutableStateOf(settings.baseUrl)
    var key by mutableStateOf(settings.key)
    var connectStatus by mutableStateOf("")
    var connectIsError by mutableStateOf(false)
    var testing by mutableStateOf(false)

    var hello by mutableStateOf<HelloInfo?>(null)
    var chats by mutableStateOf<List<ChatSummary>>(emptyList())
    var refreshing by mutableStateOf(false)
    var chatsError by mutableStateOf("")

    var chatId by mutableStateOf("")
    var chatTitle by mutableStateOf("")
    val messages = mutableStateListOf<UiMsg>()
    var streaming by mutableStateOf(false)
    var answeringOnPc by mutableStateOf(false)
    private var pollJob: Job? = null
    var chatError by mutableStateOf("")
    var model by mutableStateOf(settings.model)
    var thinking by mutableStateOf(settings.thinking)
    val pendingImages = mutableStateListOf<String>()

    private var streamJob: Job? = null
    private var wasInterrupted = false

    init {
        if (address.isNotBlank() && key.isNotBlank()) {
            client = CinderClient(address, key)
            screen = Screen.Chats
            refreshChats()
        }
    }

    // ---- connect ----
    fun applyPairing(p: Pairing) { address = p.baseUrl; key = p.key; testConnection() }

    fun testConnection() {
        val c = CinderClient(address, key)
        if (address.isBlank() || key.isBlank()) { connectStatus = "Enter the address and the key (or scan the QR code)."; connectIsError = true; return }
        testing = true; connectStatus = "Testing..."; connectIsError = false
        viewModelScope.launch {
            try {
                val h = c.hello()
                client = c; hello = h
                address = c.base
                settings.baseUrl = c.base; settings.key = key
                if (model.isEmpty() || h.models.none { it.id == model }) model = h.models.firstOrNull { it.loaded }?.id ?: h.models.firstOrNull()?.id ?: ""
                settings.model = model
                connectStatus = "Connected to Cinder ${h.version} (${h.models.size} models)."; connectIsError = false
                screen = Screen.Chats
                refreshChats()
            } catch (e: ApiException) {
                connectStatus = e.message ?: "Failed"; connectIsError = true
            } catch (e: Exception) {
                connectStatus = "Unexpected answer from ${c.base}: ${e.message}"; connectIsError = true
            } finally { testing = false }
        }
    }

    fun openSettings() { connectStatus = ""; screen = Screen.Connect }

    // ---- chats ----
    fun refreshChats() {
        val c = client ?: return
        refreshing = true
        viewModelScope.launch {
            try {
                if (hello == null) hello = c.hello()
                chats = c.chats(); chatsError = ""
                if (model.isEmpty()) model = hello?.models?.firstOrNull { it.loaded }?.id ?: hello?.models?.firstOrNull()?.id ?: ""
            } catch (e: Exception) { chatsError = e.message ?: "Failed" } finally { refreshing = false }
        }
    }

    fun newChat() {
        val c = client ?: return
        viewModelScope.launch {
            try {
                val id = c.newChat(model)
                openChat(id)
            } catch (e: Exception) { chatsError = e.message ?: "Failed" }
        }
    }

    fun openChat(id: String) {
        chatId = id; chatTitle = ""; messages.clear(); chatError = ""; pendingImages.clear()
        chats.firstOrNull { it.id == id }?.let { chatTitle = it.title; if (it.model.isNotEmpty()) pickModel(it.model) }
        screen = Screen.Chat
        reloadChat()
    }

    fun closeChat() {
        streamJob?.cancel(); streaming = false; pollJob?.cancel(); pollJob = null; answeringOnPc = false
        screen = Screen.Chats; refreshChats()
    }

    fun reloadChat() {
        val c = client ?: return
        val id = chatId
        if (id.isEmpty() || streaming) return
        viewModelScope.launch {
            try {
                val d = c.chat(id)
                if (id != chatId || streaming) return@launch
                chatTitle = d.title
                messages.clear()
                d.messages.forEach { messages += UiMsg(it.role, it.text, it.reasoning, it.images) }
                if (d.model.isNotEmpty() && hello?.models?.any { it.id == d.model } == true) pickModel(d.model)
                chatError = ""
                setAnswering(d.answering)
            } catch (e: Exception) { chatError = e.message ?: "Failed" }
        }
    }

    /** The PC keeps generating after the phone dropped: poll every 2 s until it is finished. */
    private fun setAnswering(on: Boolean) {
        answeringOnPc = on
        if (!on) { pollJob?.cancel(); pollJob = null; return }
        if (pollJob?.isActive == true) return
        val c = client ?: return
        pollJob = viewModelScope.launch {
            while (true) {
                delay(2000)
                if (streaming) continue
                try {
                    val d = c.chat(chatId)
                    messages.clear(); d.messages.forEach { messages += UiMsg(it.role, it.text, it.reasoning, it.images) }
                    chatTitle = d.title
                    if (!d.answering) { answeringOnPc = false; break }
                } catch (_: Exception) { }
            }
            pollJob = null
        }
    }

    fun openVideo(fromChat: Boolean) {
        videoFromChat = fromChat
        video.reset(if (fromChat) chatId.ifEmpty { null } else null)
        screen = Screen.Video
    }

    fun closeVideo() { screen = if (videoFromChat && chatId.isNotEmpty()) Screen.Chat else Screen.Chats; if (screen == Screen.Chats) refreshChats() else reloadChat() }

    fun pickModel(id: String) { model = id; settings.model = id }
    fun pickThinking(t: String) { thinking = t; settings.thinking = t }

    // ---- lifecycle ----
    /** Phone went to the background: the socket will die, so end the stream cleanly and reload on return. */
    fun onAppStopped() {
        if (streaming) { wasInterrupted = true; streamJob?.cancel() }
    }

    fun onAppStarted() {
        if (screen == Screen.Chat && !streaming) { wasInterrupted = false; reloadChat() }
    }

    // ---- send / stop ----
    fun send(text: String, forceHint: String? = null) {
        val c = client ?: return
        if (streaming || answeringOnPc || (text.isBlank() && pendingImages.isEmpty())) return
        val imgs = pendingImages.toList(); pendingImages.clear()
        val sendHint = forceHint ?: hint; hint = null
        val id = chatId
        messages += UiMsg("user", text, images = imgs)
        messages += UiMsg("assistant", "", streaming = true)
        streaming = true; chatError = ""
        streamJob = viewModelScope.launch {
            try {
                c.send(id, text, model, thinking, imgs, sendHint).collect { ev ->
                    val i = messages.lastIndex
                    val cur = messages[i]
                    when (ev) {
                        is SseEvent.Reasoning -> messages[i] = cur.copy(reasoning = cur.reasoning + ev.text)
                        is SseEvent.Delta -> messages[i] = cur.copy(text = cur.text + ev.text)
                        is SseEvent.Error -> if (!ev.message.startsWith("Stopped")) chatError = ev.message
                        else -> {}
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                chatError = e.message ?: "Failed"
                if ((e as? ApiException)?.code == 409) answeringOnPc = true
            } finally {
                withContext(NonCancellable) {
                    streaming = false
                    if (id == chatId) {
                        val keep = chatError
                        try { val d = c.chat(id)
                            chatTitle = d.title; messages.clear()
                            d.messages.forEach { messages += UiMsg(it.role, it.text, it.reasoning, it.images) }
                            setAnswering(d.answering)
                        } catch (_: Exception) { if (messages.isNotEmpty() && messages.last().streaming) messages[messages.lastIndex] = messages.last().copy(streaming = false) }
                        chatError = keep
                    }
                }
            }
        }
    }

    fun stop() {
        val c = client ?: return
        val id = chatId
        val job = streamJob
        viewModelScope.launch {
            try { c.stop(id) } catch (_: Exception) {}
            delay(2500)
            job?.cancel()    // no-op when the server already ended the stream
        }
    }

    // ---- photos ----
    fun attachPhoto(uri: Uri) {
        if (pendingImages.size >= 4) return
        viewModelScope.launch {
            try {
                val url = withContext(Dispatchers.IO) { photoToDataUrl(getApplication<Application>(), uri) }
                pendingImages += url
            } catch (e: Exception) { chatError = "Could not read that photo: ${e.message}" }
        }
    }
}

fun photoToDataUrl(app: Application, uri: Uri, maxSide: Int = 1600): String {
    val cr = app.contentResolver
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    cr.openInputStream(uri)!!.use { BitmapFactory.decodeStream(it, null, bounds) }
    var sample = 1
    while (maxOf(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxSide) sample *= 2
    var bmp = cr.openInputStream(uri)!!.use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) }
        ?: throw IllegalStateException("not an image")
    val rot = cr.openInputStream(uri)!!.use {
        when (ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
            ExifInterface.ORIENTATION_ROTATE_90 -> 90f
            ExifInterface.ORIENTATION_ROTATE_180 -> 180f
            ExifInterface.ORIENTATION_ROTATE_270 -> 270f
            else -> 0f
        }
    }
    val scale = maxSide.toFloat() / maxOf(bmp.width, bmp.height)
    if (scale < 1f || rot != 0f) {
        val m = Matrix().apply { if (scale < 1f) postScale(scale, scale); if (rot != 0f) postRotate(rot) }
        bmp = Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, m, true)
    }
    val bos = ByteArrayOutputStream()
    bmp.compress(Bitmap.CompressFormat.JPEG, 85, bos)
    return "data:image/jpeg;base64," + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP)
}
