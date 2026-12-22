package dev.cinder.phone

import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.text.DateFormat
import java.util.Date
import android.widget.Toast
import androidx.compose.ui.platform.LocalContext

fun formatTime(ms: Long?): String {
    if (ms == null) return ""
    return DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(ms))
}

// ------------------------------------------------------------------ Connect
@Composable
fun ConnectScreen(vm: AppVm, onScan: () -> Unit) {
    var showKey by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().padding(24.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Spacer(Modifier.height(24.dp))
        Text("Cinder", fontSize = 34.sp, color = MaterialTheme.colorScheme.primary)
        Text("Connect to Cinder on your PC. Open Serving in the desktop app to see the address, the key and a QR code.",
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        Button(onClick = onScan, modifier = Modifier.fillMaxWidth()) { Text("Scan QR code") }
        OutlinedTextField(
            value = vm.address, onValueChange = { vm.address = it }, label = { Text("PC address") },
            placeholder = { Text("http://192.168.1.20:8792") }, singleLine = true, modifier = Modifier.fillMaxWidth(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
        )
        OutlinedTextField(
            value = vm.key, onValueChange = { vm.key = it }, label = { Text("Key") }, singleLine = true,
            modifier = Modifier.fillMaxWidth(),
            visualTransformation = if (showKey) VisualTransformation.None else PasswordVisualTransformation(),
            trailingIcon = { TextButton(onClick = { showKey = !showKey }) { Text(if (showKey) "Hide" else "Show") } },
        )
        Button(onClick = { vm.testConnection() }, enabled = !vm.testing, modifier = Modifier.fillMaxWidth()) {
            Text(if (vm.testing) "Testing..." else "Test connection")
        }
        if (vm.connectStatus.isNotEmpty()) {
            Text(vm.connectStatus, color = if (vm.connectIsError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
        }
        if (vm.hello != null) TextButton(onClick = { vm.screen = Screen.Chats }) { Text("Back to chats") }
    }
}

// ------------------------------------------------------------------ Chats
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatsScreen(vm: AppVm) {
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = WindowInsets(0),
        topBar = {
            TopAppBar(
                title = { Text("Cinder", color = MaterialTheme.colorScheme.primary) },
                actions = {
                    if (vm.hello?.video == true) TextButton(onClick = { vm.openVideo(false) }) { Text("Video") }
                    TextButton(onClick = { vm.openSettings() }) { Text("Connection") }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
            )
        },
        floatingActionButton = { ExtendedFloatingActionButton(onClick = { vm.newChat() }, containerColor = MaterialTheme.colorScheme.primary) { Text("New chat") } },
    ) { pad ->
        PullToRefreshBox(isRefreshing = vm.refreshing, onRefresh = { vm.refreshChats() }, modifier = Modifier.padding(pad).fillMaxSize()) {
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp)) {
                if (vm.chatsError.isNotEmpty()) item { Text(vm.chatsError, color = MaterialTheme.colorScheme.error, modifier = Modifier.padding(16.dp)) }
                if (vm.chats.isEmpty() && vm.chatsError.isEmpty() && !vm.refreshing) item {
                    Text("No chats yet. Tap New chat.", color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp))
                }
                items(vm.chats, key = { it.id }) { c ->
                    Column(Modifier.fillMaxWidth().clickable { vm.openChat(c.id) }.padding(horizontal = 16.dp, vertical = 12.dp)) {
                        Text(c.title, maxLines = 1, overflow = TextOverflow.Ellipsis, fontSize = 17.sp)
                        Text(listOf(formatTime(c.updatedAt), c.model).filter { it.isNotEmpty() }.joinToString("  -  "),
                            color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    HorizontalDivider(color = MaterialTheme.colorScheme.surfaceVariant)
                }
            }
        }
    }
}

// ------------------------------------------------------------------ Chat
@Composable
fun dataUrlBitmap(url: String) = remember(url) {
    try {
        if (!url.startsWith("data:")) null else {
            val b = Base64.decode(url.substringAfter("base64,"), Base64.DEFAULT)
            val o = BitmapFactory.Options().apply { inSampleSize = 2 }
            BitmapFactory.decodeByteArray(b, 0, b.size, o)?.asImageBitmap()
        }
    } catch (e: Exception) { null }
}

@Composable
fun Thumb(url: String, modifier: Modifier = Modifier) {
    val bmp = dataUrlBitmap(url)
    if (bmp != null) Image(bmp, null, modifier.size(96.dp).clip(RoundedCornerShape(8.dp)), contentScale = ContentScale.Crop)
    else Text("[photo]", color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 12.sp)
}

@Composable
fun MessageBubble(m: UiMsg, onAsk: (String) -> Unit = {}) {
    val user = m.role == "user"
    val ctx = LocalContext.current
    val toast: (String) -> Unit = { Toast.makeText(ctx, it, Toast.LENGTH_SHORT).show() }
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp), horizontalAlignment = if (user) Alignment.End else Alignment.Start) {
        Column(
            Modifier.widthIn(max = 560.dp).clip(RoundedCornerShape(14.dp))
                .background(if (user) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface).padding(12.dp)
        ) {
            if (m.images.isNotEmpty()) Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.padding(bottom = 6.dp)) { m.images.forEach { Thumb(it) } }
            if (!user && (m.reasoning.isNotEmpty())) ThinkingBox(m)
            if (user) SelectionContainer { Text(m.text) }
            else for (part in remember(m.text) { splitAnswer(m.text) }) when (part) {
                is Part.Text -> SelectionContainer { Markdown(part.text) }
                is Part.Svg -> SvgCard(part.src, toast)
                is Part.Abc -> MusicCard(part.src, onAsk, toast)
            }
            if (m.streaming && m.text.isEmpty() && m.reasoning.isEmpty()) Text("...", color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
fun ThinkingBox(m: UiMsg) {
    var open by remember { mutableStateOf(false) }
    Column(Modifier.padding(bottom = 6.dp).clip(RoundedCornerShape(8.dp)).background(MaterialTheme.colorScheme.surfaceVariant).clickable { open = !open }.padding(8.dp).fillMaxWidth()) {
        Text((if (m.streaming && m.text.isEmpty()) "Thinking..." else "Thinking") + (if (open) "  (hide)" else "  (show)"),
            color = MaterialTheme.colorScheme.secondary, fontSize = 13.sp)
        if (open) Text(m.reasoning, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 13.sp, modifier = Modifier.padding(top = 6.dp))
    }
}

@Composable
fun <T> Picker(label: String, current: String, options: List<Pair<String, T>>, onPick: (T) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        AssistChip(onClick = { open = true }, label = { Text("$label: $current", maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 180.dp)) })
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            options.forEach { (name, v) -> DropdownMenuItem(text = { Text(name) }, onClick = { open = false; onPick(v) }) }
        }
    }
}

@Composable
fun ChatScreen(vm: AppVm, onPickPhoto: () -> Unit) {
    var input by remember { mutableStateOf("") }
    val list = rememberLazyListState()
    val last = vm.messages.lastOrNull()
    LaunchedEffect(vm.messages.size, last?.text?.length, last?.reasoning?.length) {
        if (vm.messages.isNotEmpty()) list.scrollToItem(vm.messages.lastIndex)
    }
    val models = vm.hello?.models ?: emptyList()
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { vm.closeChat() }) { Text("< Chats") }
            Text(vm.chatTitle.ifEmpty { "New chat" }, maxLines = 1, overflow = TextOverflow.Ellipsis, fontSize = 17.sp, modifier = Modifier.weight(1f))
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Picker("Model", models.firstOrNull { it.id == vm.model }?.name ?: vm.model.ifEmpty { "-" }, models.map { it.name to it.id }) { vm.pickModel(it) }
            Picker("Thinking", vm.thinking, ThinkingLevels.map { it to it }) { vm.pickThinking(it) }
        }
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = list, contentPadding = PaddingValues(vertical = 8.dp)) {
            items(vm.messages.size) { MessageBubble(vm.messages[it]) { t -> vm.send(t, "music") } }
        }
        if (vm.answeringOnPc) Text("Still answering on your PC...", color = MaterialTheme.colorScheme.primary, modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
        if (vm.chatError.isNotEmpty()) Text(vm.chatError, color = MaterialTheme.colorScheme.error, fontSize = 13.sp, modifier = Modifier.padding(horizontal = 16.dp, vertical = 2.dp))
        if (vm.pendingImages.isNotEmpty()) Row(Modifier.padding(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            vm.pendingImages.forEachIndexed { i, u ->
                Box { Thumb(u, Modifier.size(56.dp)); Text("x", color = MaterialTheme.colorScheme.error, modifier = Modifier.align(Alignment.TopEnd).clickable { vm.pendingImages.removeAt(i) }.background(MaterialTheme.colorScheme.background).padding(horizontal = 5.dp)) }
            }
        }
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            FilterChip(selected = vm.hint == "svg", onClick = { vm.hint = if (vm.hint == "svg") null else "svg" }, label = { Text("Picture") })
            FilterChip(selected = vm.hint == "music", onClick = { vm.hint = if (vm.hint == "music") null else "music" }, label = { Text("Music") })
            if (vm.hello?.video == true) AssistChip(onClick = { vm.openVideo(true) }, label = { Text("Video") })
        }
        Row(Modifier.fillMaxWidth().padding(8.dp), verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            TextButton(onClick = onPickPhoto, enabled = !vm.streaming) { Text("Photo") }
            OutlinedTextField(value = input, onValueChange = { input = it }, modifier = Modifier.weight(1f), placeholder = { Text("Message") }, maxLines = 5, enabled = !vm.streaming)
            if (vm.streaming) Button(onClick = { vm.stop() }, colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error)) { Text("Stop") }
            else Button(onClick = { val t = input.trim(); input = ""; vm.send(t) }, enabled = input.isNotBlank() || vm.pendingImages.isNotEmpty()) { Text("Send") }
        }
    }
}

