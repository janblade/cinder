package dev.cinder.phone

import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File

/** Saves bytes through the system file picker (works on every Android version, no storage permission). */
class FileSaver(val save: (name: String, bytes: ByteArray) -> Unit)
val LocalFileSaver = compositionLocalOf<FileSaver?> { null }

fun shareText(ctx: Context, text: String) {
    val i = Intent(Intent.ACTION_SEND).apply { type = "text/plain"; putExtra(Intent.EXTRA_TEXT, text) }
    ctx.startActivity(Intent.createChooser(i, "Share").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
}

fun shareFile(ctx: Context, file: File, mime: String) {
    val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.files", file)
    val i = Intent(Intent.ACTION_SEND).apply { type = mime; putExtra(Intent.EXTRA_STREAM, uri); addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION) }
    ctx.startActivity(Intent.createChooser(i, "Share").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
}

/** Saves a PNG into Pictures/Cinder (Android 10+); returns false when this phone needs the file picker instead. */
fun savePngToGallery(ctx: Context, bmp: Bitmap, name: String): Boolean {
    if (Build.VERSION.SDK_INT < 29) return false
    val v = ContentValues().apply {
        put(MediaStore.Images.Media.DISPLAY_NAME, name); put(MediaStore.Images.Media.MIME_TYPE, "image/png")
        put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/Cinder")
    }
    val uri = ctx.contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v) ?: return false
    ctx.contentResolver.openOutputStream(uri)?.use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
    return true
}

fun pngBytes(bmp: Bitmap): ByteArray { val b = java.io.ByteArrayOutputStream(); bmp.compress(Bitmap.CompressFormat.PNG, 100, b); return b.toByteArray() }

// ------------------------------------------------------------------ SVG
@Composable
fun SvgCard(src: String, toast: (String) -> Unit) {
    val ctx = LocalContext.current
    val bmp = remember(src) { renderSvg(src, 1600, android.graphics.Color.WHITE) }
    var full by remember { mutableStateOf(false) }
    Column(Modifier.padding(vertical = 6.dp).clip(RoundedCornerShape(10.dp)).background(Color.White)) {
        if (bmp == null) Text("This picture could not be drawn.", color = Color(0xFFB00020), modifier = Modifier.padding(12.dp))
        else Image(bmp.asImageBitmap(), "Picture", Modifier.fillMaxWidth().heightIn(max = 360.dp).clickable { full = true }, contentScale = ContentScale.Fit)
    }
    if (bmp != null) {
        val saver = LocalFileSaver.current
        Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
            TextButton(onClick = { full = true }) { Text("Open") }
            TextButton(onClick = {
                val png = renderSvg(src, 2048, android.graphics.Color.WHITE)
                if (png != null && savePngToGallery(ctx, png, "cinder-${System.currentTimeMillis()}.png")) toast("Saved to Pictures/Cinder")
                else if (png != null) saver?.save("cinder.png", pngBytes(png))
            }) { Text("Save PNG") }
            TextButton(onClick = { saver?.save("cinder.svg", (sanitizeSvg(src) ?: src).toByteArray()) }) { Text("Save SVG") }
            TextButton(onClick = {
                val png = renderSvg(src, 2048, android.graphics.Color.WHITE)
                if (png != null) { val f = File(ctx.cacheDir, "share/cinder.png"); f.parentFile?.mkdirs(); f.writeBytes(pngBytes(png)); shareFile(ctx, f, "image/png") }
            }) { Text("Share") }
        }
    }
    if (full && bmp != null) {
        Dialog(onDismissRequest = { full = false }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
            var scale by remember { mutableFloatStateOf(1f) }
            var off by remember { mutableStateOf(androidx.compose.ui.geometry.Offset.Zero) }
            Box(Modifier.fillMaxSize().background(Color(0xEE000000)).clickable { full = false }) {
                Image(renderSvg(src, 3000, android.graphics.Color.WHITE)!!.asImageBitmap(), "Picture", Modifier.fillMaxSize().padding(8.dp)
                    .pointerInput(Unit) { detectTransformGestures { _, pan, zoom, _ -> scale = (scale * zoom).coerceIn(1f, 8f); off += pan } }
                    .graphicsLayer(scaleX = scale, scaleY = scale, translationX = off.x, translationY = off.y), contentScale = ContentScale.Fit)
                Text("Pinch to zoom, tap outside to close", color = Color.White, fontSize = 12.sp, modifier = Modifier.align(Alignment.BottomCenter).padding(12.dp))
            }
        }
    }
}

// ------------------------------------------------------------------ Music
const val ASSET_ORIGIN = "https://appassets.androidplatform.net"

/** The page pulls its data from here (as data, never injected into script). */
class MusicBridge(var abc: String, var tempoPct: Int, var program: Int, private val onEvent: (String, String) -> Unit) {
    private val ui = Handler(Looper.getMainLooper())
    @JavascriptInterface fun getState(): String = JSONObject().put("abc", abc).put("tempoPct", tempoPct).put("program", program).toString()
    @JavascriptInterface fun onHeight(px: Int) { ui.post { onEvent("height", px.toString()) } }
    @JavascriptInterface fun onInfo(json: String) { ui.post { onEvent("info", json) } }
    @JavascriptInterface fun onPlaying(on: Boolean) { ui.post { onEvent("playing", on.toString()) } }
    @JavascriptInterface fun onMidi(b64: String) { ui.post { onEvent("midi", b64) } }
}

val Instruments = listOf("Piano" to 0, "Guitar" to 24, "Violin" to 40, "Flute" to 73)

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun MusicCard(initialAbc: String, onAsk: (String) -> Unit, toast: (String) -> Unit) {
    val ctx = LocalContext.current
    var abc by remember(initialAbc) { mutableStateOf(initialAbc) }
    var tempo by remember { mutableFloatStateOf(100f) }
    var instrument by remember { mutableIntStateOf(0) }
    var playing by remember { mutableStateOf(false) }
    var heightDp by remember { mutableIntStateOf(150) }
    var bpm by remember { mutableIntStateOf(0) }
    var editing by remember { mutableStateOf(false) }
    var asking by remember { mutableStateOf(false) }
    var request by remember { mutableStateOf("") }
    val saver = LocalFileSaver.current
    var web by remember { mutableStateOf<WebView?>(null) }
    val bridge = remember {
        MusicBridge(initialAbc, 100, 0) { kind, v ->
            when (kind) {
                "height" -> heightDp = v.toIntOrNull()?.coerceIn(60, 4000) ?: heightDp
                "info" -> bpm = JSONObject(v).optInt("bpm")
                "playing" -> playing = v == "true"
                "midi" -> if (v.isEmpty()) toast("Could not make a MIDI file from this tune") else saver?.save("cinder.mid", Base64.decode(v, Base64.DEFAULT))
            }
        }
    }
    bridge.abc = abc; bridge.tempoPct = tempo.toInt(); bridge.program = instrument
    DisposableEffect(Unit) { onDispose { web?.destroy(); web = null } }

    Column(Modifier.padding(vertical = 6.dp).clip(RoundedCornerShape(10.dp)).background(MaterialTheme.colorScheme.surfaceVariant).padding(8.dp)) {
        Text("Music" + if (bpm > 0) "  -  $bpm bpm" else "", color = MaterialTheme.colorScheme.primary, fontSize = 13.sp)
        if (editing) {
            OutlinedTextField(
                value = abc, onValueChange = { abc = it; bridge.abc = it; web?.evaluateJavascript("refresh()", null) },
                modifier = Modifier.fillMaxWidth().heightIn(max = 260.dp), textStyle = androidx.compose.ui.text.TextStyle(fontFamily = FontFamily.Monospace, fontSize = 13.sp),
                keyboardOptions = KeyboardOptions(autoCorrectEnabled = false),
            )
        }
        AndroidView(
            modifier = Modifier.fillMaxWidth().height(heightDp.dp).padding(top = 6.dp).clip(RoundedCornerShape(6.dp)),
            factory = { c ->
                val loader = WebViewAssetLoader.Builder().setDomain("appassets.androidplatform.net").addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(c)).build()
                WebView(c).apply {
                    settings.javaScriptEnabled = true
                    settings.allowFileAccess = false; settings.allowContentAccess = false
                    settings.domStorageEnabled = false; settings.blockNetworkLoads = true
                    settings.mediaPlaybackRequiresUserGesture = false
                    settings.setGeolocationEnabled(false)
                    setBackgroundColor(android.graphics.Color.WHITE)
                    webViewClient = object : WebViewClient() {
                        // Only the app's own bundled files load; every other request is answered with 403 and never leaves the phone.
                        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                            val u = request.url
                            if (u.scheme == "https" && u.host == "appassets.androidplatform.net" && u.path?.startsWith("/assets/") == true) {
                                loader.shouldInterceptRequest(u)?.let { return it }
                            }
                            return WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0)))
                        }
                        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true
                    }
                    addJavascriptInterface(bridge, "Android")
                    loadUrl("$ASSET_ORIGIN/assets/music/music.html")
                    web = this
                }
            },
        )
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            Button(onClick = { web?.evaluateJavascript("toggle()", null) }) { Text(if (playing) "Pause" else "Play") }
            OutlinedButton(onClick = { web?.evaluateJavascript("stopSynth()", null) }) { Text("Stop") }
            var menu by remember { mutableStateOf(false) }
            Box {
                AssistChip(onClick = { menu = true }, label = { Text(Instruments.first { it.second == instrument }.first) })
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    Instruments.forEach { (n, p) -> DropdownMenuItem(text = { Text(n) }, onClick = { menu = false; instrument = p; bridge.program = p }) }
                }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Tempo ${tempo.toInt()}%", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Slider(value = tempo, onValueChange = { tempo = it; bridge.tempoPct = it.toInt() }, valueRange = 50f..200f, modifier = Modifier.weight(1f).padding(start = 8.dp))
        }
        @OptIn(ExperimentalLayoutApi::class)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
            TextButton(onClick = { editing = !editing }) { Text(if (editing) "Done" else "Edit notes") }
            TextButton(onClick = { asking = !asking }) { Text("Ask to change") }
            TextButton(onClick = { web?.evaluateJavascript("midi()", null) }) { Text("MIDI") }
            TextButton(onClick = { saver?.save("cinder.abc", abc.toByteArray()) }) { Text(".abc") }
            TextButton(onClick = { shareText(ctx, abc) }) { Text("Share") }
        }
        if (asking) Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(request, { request = it }, Modifier.weight(1f), placeholder = { Text("What should change?") }, maxLines = 3)
            Button(onClick = { val r = request.trim(); if (r.isNotEmpty()) { onAsk("```abc\n$abc\n```\n$r"); request = ""; asking = false } }, enabled = request.isNotBlank()) { Text("Send") }
        }
    }
}
