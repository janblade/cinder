package dev.cinder.phone

import android.content.Intent
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import android.net.Uri
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions

class MainActivity : ComponentActivity() {
    private val vm: AppVm by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        handlePairIntent(intent)
        setContent {
            CinderTheme {
                val scan = rememberLauncherForActivityResult(ScanContract()) { r ->
                    val p = r.contents?.let { parsePairUrl(it) }
                    if (p != null) vm.applyPairing(p)
                    else if (r.contents != null) { vm.connectStatus = "That QR code is not a Cinder pairing code."; vm.connectIsError = true }
                }
                val pick = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> if (uri != null) vm.attachPhoto(uri) }
                var pendingSave by remember { mutableStateOf<ByteArray?>(null) }
                val saveLauncher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("*/*")) { uri: Uri? ->
                    val b = pendingSave; pendingSave = null
                    if (uri != null && b != null) contentResolver.openOutputStream(uri)?.use { it.write(b) }
                }
                val saver = remember { FileSaver { name, bytes -> pendingSave = bytes; saveLauncher.launch(name) } }
                val pickVideo = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> if (uri != null) vm.video.upload(uri) }
                val owner = LocalLifecycleOwner.current
                val window = (LocalContext.current as ComponentActivity).window
                DisposableEffect(owner) {
                    val o = LifecycleEventObserver { _, e ->
                        if (e == Lifecycle.Event.ON_STOP) vm.onAppStopped()
                        if (e == Lifecycle.Event.ON_START) vm.onAppStarted()
                    }
                    owner.lifecycle.addObserver(o); onDispose { owner.lifecycle.removeObserver(o) }
                }
                LaunchedEffect(vm.streaming) {
                    if (vm.streaming) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                    else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
                BackHandler(enabled = vm.screen == Screen.Chat) { vm.closeChat() }
                BackHandler(enabled = vm.screen == Screen.Video) { vm.closeVideo() }
                BackHandler(enabled = vm.screen == Screen.Connect && vm.hello != null) { vm.screen = Screen.Chats }
                Surface(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing), color = MaterialTheme.colorScheme.background) {
                    CompositionLocalProvider(LocalFileSaver provides saver) { when (vm.screen) {
                        Screen.Connect -> ConnectScreen(vm) {
                            scan.launch(ScanOptions().setDesiredBarcodeFormats(ScanOptions.QR_CODE).setPrompt("Scan the QR code on Cinder's Serving page").setBeepEnabled(false).setOrientationLocked(false))
                        }
                        Screen.Chats -> ChatsScreen(vm)
                        Screen.Chat -> ChatScreen(vm) { pick.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
                        Screen.Video -> VideoScreen(vm) { pickVideo.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.VideoOnly)) }
                    } }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handlePairIntent(intent)
    }

    private fun handlePairIntent(i: Intent?) {
        val p = i?.dataString?.let { parsePairUrl(it) } ?: return
        vm.address = p.baseUrl; vm.key = p.key; vm.screen = Screen.Connect
        vm.testConnection()
    }
}
