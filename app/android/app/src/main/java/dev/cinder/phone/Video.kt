package dev.cinder.phone

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.provider.OpenableColumns
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.Image
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.MediaItem
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.ui.PlayerView
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

// ------------------------------------------------------------------ editable plan
data class ClipE(val start: String = "", val end: String = "", val speed: String = "1")
data class TextE(val text: String = "", val start: String = "0", val end: String = "3", val position: String = "bottom", val size: String = "m")

class PlanEdit {
    val clips = mutableStateListOf<ClipE>()
    val texts = mutableStateListOf<TextE>()
    var mute by mutableStateOf(false); var volume by mutableStateOf("1"); var aFadeIn by mutableStateOf(""); var aFadeOut by mutableStateOf("")
    var crop by mutableStateOf("source"); var rotate by mutableStateOf("0")
    var brightness by mutableStateOf("0"); var contrast by mutableStateOf("1"); var saturation by mutableStateOf("1")
    var vFadeIn by mutableStateOf(""); var vFadeOut by mutableStateOf(""); var reverse by mutableStateOf(false)
    var height by mutableStateOf("source"); var fps by mutableStateOf("source")

    fun load(p: JSONObject) {
        clips.clear(); texts.clear()
        p.optJSONArray("clips")?.let { for (i in 0 until it.length()) it.getJSONObject(i).let { c -> clips += ClipE(num(c, "start"), num(c, "end"), num(c, "speed", "1")) } }
        p.optJSONArray("text")?.let { for (i in 0 until it.length()) it.getJSONObject(i).let { c -> texts += TextE(c.optString("text"), num(c, "start", "0"), num(c, "end", "3"), c.optString("position", "bottom"), c.optString("size", "m")) } }
        p.optJSONObject("audio")?.let { mute = it.optBoolean("mute"); volume = num(it, "volume", "1"); aFadeIn = num(it, "fadeIn"); aFadeOut = num(it, "fadeOut") }
        p.optJSONObject("video")?.let {
            crop = it.optString("crop", "source"); rotate = num(it, "rotate", "0"); brightness = num(it, "brightness", "0"); contrast = num(it, "contrast", "1")
            saturation = num(it, "saturation", "1"); vFadeIn = num(it, "fadeIn"); vFadeOut = num(it, "fadeOut"); reverse = it.optBoolean("reverse")
        }
        p.optJSONObject("output")?.let { height = it.opt("height")?.toString() ?: "source"; fps = it.opt("fps")?.toString() ?: "source" }
    }

    private fun num(o: JSONObject, k: String, d: String = ""): String = if (o.has(k)) o.get(k).toString().removeSuffix(".0") else d
    private fun JSONObject.putNum(k: String, v: String) { v.trim().toDoubleOrNull()?.let { put(k, it) } }
    private fun JSONObject.putNumOrWord(k: String, v: String) { val d = v.trim().toDoubleOrNull(); if (d != null) put(k, d.toInt()) else if (v.isNotBlank()) put(k, v.trim()) }

    fun toJson(): JSONObject {
        val o = JSONObject().put("version", 1)
        val cl = JSONArray(); clips.forEach { c -> if (c.start.isNotBlank() || c.end.isNotBlank()) cl.put(JSONObject().apply { putNum("start", c.start); putNum("end", c.end); putNum("speed", c.speed) }) }
        if (cl.length() > 0) o.put("clips", cl)
        val tx = JSONArray(); texts.forEach { t -> if (t.text.isNotBlank()) tx.put(JSONObject().put("text", t.text).put("position", t.position).put("size", t.size).apply { putNum("start", t.start); putNum("end", t.end) }) }
        if (tx.length() > 0) o.put("text", tx)
        o.put("audio", JSONObject().put("mute", mute).apply { putNum("volume", volume); putNum("fadeIn", aFadeIn); putNum("fadeOut", aFadeOut) })
        o.put("video", JSONObject().put("crop", crop).put("reverse", reverse).apply {
            putNum("rotate", rotate); putNum("brightness", brightness); putNum("contrast", contrast); putNum("saturation", saturation); putNum("fadeIn", vFadeIn); putNum("fadeOut", vFadeOut)
            put("rotate", rotate.trim().toIntOrNull() ?: 0)
        })
        o.put("output", JSONObject().apply { putNumOrWord("height", height); putNumOrWord("fps", fps) })
        return o
    }
}

// ------------------------------------------------------------------ model
enum class VStage { Pick, Uploading, Plan, Rendering, Done }

class VideoModel(private val client: () -> CinderClient?, private val scope: kotlinx.coroutines.CoroutineScope, private val app: android.app.Application) {
    var stage by mutableStateOf(VStage.Pick)
    var file by mutableStateOf<VideoFile?>(null)
    var thumb by mutableStateOf<Bitmap?>(null)
    var uploadProgress by mutableFloatStateOf(0f)
    var request by mutableStateOf("")
    var planning by mutableStateOf(false)
    var summary by mutableStateOf("")
    val plan = PlanEdit()
    var hasPlan by mutableStateOf(false)
    var progress by mutableFloatStateOf(0f)
    var eta by mutableStateOf<Double?>(null)
    var queued by mutableStateOf(false)
    var outputId by mutableStateOf("")
    var error by mutableStateOf("")
    var info by mutableStateOf("")
    var linkedChatId: String? = null
    private var job: Job? = null
    private var jobId = ""

    fun reset(chatId: String?) { job?.cancel(); stage = VStage.Pick; file = null; thumb = null; request = ""; summary = ""; hasPlan = false; error = ""; info = ""; outputId = ""; linkedChatId = chatId }

    fun upload(uri: Uri) {
        val c = client() ?: return
        error = ""; stage = VStage.Uploading; uploadProgress = 0f
        job = scope.launch {
            try {
                val cr = app.contentResolver
                var name = "video.mp4"; var size = -1L
                cr.query(uri, null, null, null, null)?.use { q -> if (q.moveToFirst()) { q.getColumnIndex(OpenableColumns.DISPLAY_NAME).let { if (it >= 0) name = q.getString(it) }; q.getColumnIndex(OpenableColumns.SIZE).let { if (it >= 0) size = q.getLong(it) } } }
                val mime = cr.getType(uri) ?: "video/mp4"
                val f = c.videoUpload({ cr.openInputStream(uri)!! }, size, name, mime) { uploadProgress = it }
                file = f; stage = VStage.Plan
                runCatching { c.videoThumb(f.fileId, (f.durationS / 2).coerceAtLeast(0.0)) }.getOrNull()?.let { thumb = BitmapFactory.decodeByteArray(it, 0, it.size) }
            } catch (e: CancellationException) { stage = VStage.Pick; throw e
            } catch (e: Exception) { error = e.message ?: "Upload failed"; stage = VStage.Pick }
        }
    }

    fun cancelUpload() { job?.cancel() }

    fun makePlan(model: String) {
        val c = client() ?: return; val f = file ?: return
        if (request.isBlank()) return
        planning = true; error = ""
        job = scope.launch {
            try {
                val p = c.videoPlan(f.fileId, request.trim(), model, linkedChatId)
                summary = p.summary; plan.load(p.plan); hasPlan = true
            } catch (e: CancellationException) { throw e
            } catch (e: Exception) { error = e.message ?: "Planning failed" } finally { planning = false }
        }
    }

    fun render() {
        val c = client() ?: return; val f = file ?: return
        error = ""; progress = 0f; eta = null; queued = true; stage = VStage.Rendering
        job = scope.launch {
            try {
                jobId = c.videoRender(f.fileId, plan.toJson())
                while (true) {
                    val j = c.videoJob(jobId)
                    progress = j.progress; eta = j.etaS; queued = j.state == "queued"
                    when (j.state) {
                        "done" -> { outputId = j.outputId; stage = VStage.Done; return@launch }
                        "failed" -> { error = j.error.ifBlank { "Render failed" }; stage = VStage.Plan; return@launch }
                        "cancelled" -> { error = "Render cancelled"; stage = VStage.Plan; return@launch }
                    }
                    delay(1000)
                }
            } catch (e: CancellationException) { throw e
            } catch (e: Exception) { error = e.message ?: "Render failed"; stage = VStage.Plan }
        }
    }

    fun cancelRender() {
        val c = client() ?: return; val id = jobId
        scope.launch { runCatching { c.videoCancel(id) } }
    }

    fun backToPlan() { stage = VStage.Plan; outputId = ""; info = "" }

    fun saveToGallery() {
        val c = client() ?: return; val id = outputId
        if (Build.VERSION.SDK_INT < 29) { info = "Saving to the gallery needs Android 10 or newer; use Share instead."; return }
        info = "Saving..."
        scope.launch {
            try {
                val v = ContentValues().apply {
                    put(MediaStore.Video.Media.DISPLAY_NAME, "cinder-${System.currentTimeMillis()}.mp4"); put(MediaStore.Video.Media.MIME_TYPE, "video/mp4")
                    put(MediaStore.Video.Media.RELATIVE_PATH, "Movies/Cinder"); put(MediaStore.Video.Media.IS_PENDING, 1)
                }
                val uri = app.contentResolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, v) ?: throw IllegalStateException("gallery refused")
                app.contentResolver.openOutputStream(uri)!!.use { out -> c.videoDownload(id, out) { info = "Saving ${(it * 100).toInt()}%" } }
                app.contentResolver.update(uri, ContentValues().apply { put(MediaStore.Video.Media.IS_PENDING, 0) }, null, null)
                info = "Saved to Movies/Cinder"
            } catch (e: Exception) { info = "Could not save: ${e.message}" }
        }
    }

    fun share(ctx: Context) {
        val c = client() ?: return; val id = outputId
        info = "Preparing..."
        scope.launch {
            try {
                val f = File(ctx.cacheDir, "share/cinder-video.mp4"); f.parentFile?.mkdirs()
                f.outputStream().use { out -> c.videoDownload(id, out) { info = "Preparing ${(it * 100).toInt()}%" } }
                info = ""; shareFile(ctx, f, "video/mp4")
            } catch (e: Exception) { info = "Could not share: ${e.message}" }
        }
    }

    fun player(ctx: Context, fileId: String): ExoPlayer? {
        val c = client() ?: return null
        val ds = DefaultHttpDataSource.Factory().setDefaultRequestProperties(mapOf("Authorization" to c.authHeader))
        return ExoPlayer.Builder(ctx).build().apply {
            setMediaSource(ProgressiveMediaSource.Factory(ds).createMediaSource(MediaItem.fromUri(c.videoFileUrl(fileId)))); prepare()
        }
    }
}

// ------------------------------------------------------------------ screen
@Composable
fun NumField(label: String, v: String, modifier: Modifier = Modifier, suffix: String? = null, onChange: (String) -> Unit) {
    OutlinedTextField(v, onChange, modifier, label = { Text(label, fontSize = 11.sp, maxLines = 1) }, suffix = suffix?.let { { Text(it, fontSize = 12.sp) } }, singleLine = true, textStyle = androidx.compose.ui.text.TextStyle(fontSize = 14.sp), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
}

@Composable
fun Choice(label: String, value: String, options: List<String>, onPick: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box { AssistChip(onClick = { open = true }, label = { Text("$label: $value") })
        DropdownMenu(open, { open = false }) { options.forEach { o -> DropdownMenuItem(text = { Text(o) }, onClick = { open = false; onPick(o) }) } } }
}

@Composable
fun VideoScreen(vm: AppVm, onPick: () -> Unit) {
    val v = vm.video
    val ctx = LocalContext.current
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { vm.closeVideo() }) { Text("< Back") }
            Text("Edit a video on your PC", fontSize = 17.sp)
        }
        if (v.error.isNotEmpty()) Text(v.error, color = MaterialTheme.colorScheme.error)
        when (v.stage) {
            VStage.Pick -> {
                Text("Pick a clip. It is sent to your PC over the home network and edited there; nothing leaves your network.", color = MaterialTheme.colorScheme.onSurfaceVariant)
                Button(onClick = onPick, modifier = Modifier.fillMaxWidth()) { Text("Pick a video") }
            }
            VStage.Uploading -> {
                Text("Sending to your PC...")
                if (v.uploadProgress > 0f) LinearProgressIndicator(progress = { v.uploadProgress }, Modifier.fillMaxWidth()) else LinearProgressIndicator(Modifier.fillMaxWidth())
                Text("${(v.uploadProgress * 100).toInt()}%", fontSize = 12.sp)
                OutlinedButton(onClick = { v.cancelUpload() }) { Text("Cancel") }
            }
            VStage.Plan -> PlanPane(vm)
            VStage.Rendering -> {
                Text(if (v.queued) "Waiting for the PC (one render at a time)..." else "Rendering on your PC...")
                LinearProgressIndicator(progress = { v.progress }, Modifier.fillMaxWidth())
                Text("${(v.progress * 100).toInt()}%" + (v.eta?.let { "  -  about ${it.toInt()} s left" } ?: ""), fontSize = 12.sp)
                OutlinedButton(onClick = { v.cancelRender() }) { Text("Cancel render") }
            }
            VStage.Done -> {
                Text("Done. Result:", color = MaterialTheme.colorScheme.primary)
                val player = remember(v.outputId) { v.player(ctx, v.outputId) }
                DisposableEffect(player) { onDispose { player?.release() } }
                if (player != null) AndroidView(
                    modifier = Modifier.fillMaxWidth().height(260.dp).clip(RoundedCornerShape(8.dp)).background(androidx.compose.ui.graphics.Color.Black),
                    factory = { c -> PlayerView(c).apply { this.player = player } },
                )
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Button(onClick = { v.saveToGallery() }) { Text("Save to gallery") }
                    OutlinedButton(onClick = { v.share(ctx) }) { Text("Share") }
                }
                if (v.info.isNotEmpty()) Text(v.info, fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    OutlinedButton(onClick = { v.backToPlan() }) { Text("Try again") }
                    TextButton(onClick = { vm.video.reset(v.linkedChatId); }) { Text("New video") }
                }
            }
        }
    }
}

@Composable
private fun PlanPane(vm: AppVm) {
    val v = vm.video; val p = v.plan
    v.file?.let { f ->
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            v.thumb?.let { Image(it.asImageBitmap(), null, Modifier.size(96.dp, 64.dp).clip(RoundedCornerShape(6.dp)), contentScale = ContentScale.Crop) }
            Text("${f.name}\n${"%.1f".format(f.durationS)} s, ${f.width}x${f.height}, ${f.fps.toInt()} fps" + if (f.hasAudio) ", audio" else ", no audio", fontSize = 13.sp)
        }
    }
    OutlinedTextField(v.request, { v.request = it }, Modifier.fillMaxWidth(), label = { Text("What should change?") }, placeholder = { Text("e.g. cut the first 5 seconds, add the title Summer, slow motion at the end") }, minLines = 2, maxLines = 5)
    Button(onClick = { v.makePlan(vm.model) }, enabled = !v.planning && v.request.isNotBlank(), modifier = Modifier.fillMaxWidth()) { Text(if (v.planning) "Asking the model..." else if (v.hasPlan) "Make a new plan" else "Make a plan") }
    if (!v.hasPlan) return
    Text(v.summary, color = MaterialTheme.colorScheme.primary)
    Section("Clips (source seconds)") {
        p.clips.forEachIndexed { i, c ->
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                NumField("start", c.start, Modifier.weight(1f)) { p.clips[i] = c.copy(start = it) }
                NumField("end", c.end, Modifier.weight(1f)) { p.clips[i] = c.copy(end = it) }
                NumField("speed", c.speed, Modifier.weight(1f)) { p.clips[i] = c.copy(speed = it) }
                TextButton(onClick = { p.clips.removeAt(i) }) { Text("x") }
            }
        }
        TextButton(onClick = { p.clips += ClipE() }) { Text("Add clip") }
    }
    Section("Text") {
        p.texts.forEachIndexed { i, t ->
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                OutlinedTextField(t.text, { p.texts[i] = t.copy(text = it) }, Modifier.fillMaxWidth(), label = { Text("text (max 200)") }, maxLines = 2)
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                    NumField("from", t.start, Modifier.weight(1f), "s") { p.texts[i] = t.copy(start = it) }
                    NumField("to", t.end, Modifier.weight(1f), "s") { p.texts[i] = t.copy(end = it) }
                    Choice("pos", t.position, listOf("top", "center", "bottom")) { p.texts[i] = t.copy(position = it) }
                    Choice("size", t.size, listOf("s", "m", "l")) { p.texts[i] = t.copy(size = it) }
                    TextButton(onClick = { p.texts.removeAt(i) }) { Text("x") }
                }
            }
        }
        TextButton(onClick = { p.texts += TextE() }) { Text("Add text") }
    }
    Section("Audio") {
        Row(verticalAlignment = Alignment.CenterVertically) { Checkbox(p.mute, { p.mute = it }); Text("Mute") }
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            NumField("volume", p.volume, Modifier.weight(1f)) { p.volume = it }
            NumField("fade in", p.aFadeIn, Modifier.weight(1f), "s") { p.aFadeIn = it }
            NumField("fade out", p.aFadeOut, Modifier.weight(1f), "s") { p.aFadeOut = it }
        }
    }
    Section("Look") {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Choice("crop", p.crop, listOf("source", "16:9", "9:16", "1:1", "4:5")) { p.crop = it }
            Choice("rotate", p.rotate, listOf("0", "90", "180", "270")) { p.rotate = it }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            NumField("bright", p.brightness, Modifier.weight(1f)) { p.brightness = it }
            NumField("contrast", p.contrast, Modifier.weight(1f)) { p.contrast = it }
            NumField("colour", p.saturation, Modifier.weight(1f)) { p.saturation = it }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
            NumField("fade in", p.vFadeIn, Modifier.weight(1f), "s") { p.vFadeIn = it }
            NumField("fade out", p.vFadeOut, Modifier.weight(1f), "s") { p.vFadeOut = it }
            Checkbox(p.reverse, { p.reverse = it }); Text("Reverse", fontSize = 13.sp)
        }
    }
    Section("Output") {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Choice("height", p.height, listOf("source", "480", "720", "1080", "2160")) { p.height = it }
            Choice("fps", p.fps, listOf("source", "24", "30", "60")) { p.fps = it }
        }
    }
    Button(onClick = { v.render() }, Modifier.fillMaxWidth()) { Text("Render") }
}

@Composable
private fun Section(title: String, content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(MaterialTheme.colorScheme.surface).padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(title, color = MaterialTheme.colorScheme.secondary, fontSize = 13.sp); content()
    }
}
