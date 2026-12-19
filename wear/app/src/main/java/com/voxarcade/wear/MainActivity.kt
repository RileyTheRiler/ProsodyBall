package com.voxarcade.wear

import android.Manifest
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.SystemClock
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.wear.compose.material.Button
import androidx.wear.compose.material.CircularProgressIndicator
import androidx.wear.compose.material.MaterialTheme
import androidx.wear.compose.material.Text
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.platform.LocalView
import kotlinx.coroutines.launch

/** Teal used for normal/in-range readouts and the active meter. */
private val ACCENT = Color(0xFF34D6C8)

/** Amber used to flag an out-of-range pitch alert. */
private val ALERT = Color(0xFFFFA03C)

private val SECONDARY = Color(0xFFB0B0C0)

/** The three top-level views the watch face can show. */
private enum class ViewTab { VOICE, NECKLACE, SCREEN }

/** Brightness alert-band presets as (low%, high%) — each targets one third of the
 *  0..100 brightness scale. Tapping one sets the band; the user can still fine-tune. */
private val BRIGHT_PRESET_DARK = 10 to 35
private val BRIGHT_PRESET_MID = 38 to 62
private val BRIGHT_PRESET_BRIGHT = 65 to 90

/** Single-activity entry point; hosts the whole UI in one [VoxApp] composable. */
class MainActivity : ComponentActivity() {
    private val engine = MicEngine()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { VoxApp(engine) }
    }

    override fun onStop() {
        engine.stop()
        super.onStop()
    }
}

@Composable
private fun VoxApp(engine: MicEngine) {
    val context = LocalContext.current
    val haptics = remember { Haptics(context) }
    var denied by remember { mutableStateOf(false) }
    var viewTab by remember { mutableStateOf(ViewTab.VOICE) }
    val store = remember { SettingsStore(context) }
    val scope = rememberCoroutineScope()
    val settings by store.flow.collectAsState(initial = NecklaceSettings())
    val status by engine.status.collectAsState()
    val listening = status == MicStatus.ACTIVE
    val room by engine.room.collectAsState()
    val calibrating = room == RoomStatus.SAMPLING
    val calibratedFloor by engine.calibratedFloor.collectAsState()
    LaunchedEffect(settings.brightnessMethod) { engine.setBrightnessMethod(settings.brightnessMethod) }
    LaunchedEffect(settings.noiseFloor) { engine.setNoiseFloor(settings.noiseFloor) }
    LaunchedEffect(calibratedFloor) { if (calibratedFloor > 0f) store.setNoiseFloor(calibratedFloor) }

    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        denied = !granted
        if (granted) engine.start()
    }
    val toggleMic = {
        denied = false
        when {
            listening || status == MicStatus.STARTING -> {
                haptics.cancel()
                engine.stop()
            }
            ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO)
                == PackageManager.PERMISSION_GRANTED -> engine.start()
            else -> permissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
        }
    }

    // Only a visible, actively listening screen stays awake. onStop still
    // shuts down capture, including on an explicit screen-off action.
    val view = LocalView.current
    DisposableEffect(view, listening) {
        val previous = view.keepScreenOn
        view.keepScreenOn = listening || previous
        onDispose { view.keepScreenOn = previous }
    }
    // Freeze neither a number nor a buzz if the OS stops delivering audio.
    var current by remember { mutableStateOf(VoiceFrame()) }
    LaunchedEffect(listening, calibrating) {
        current = VoiceFrame()
        if (!listening || calibrating) return@LaunchedEffect
        engine.frames.collectLatest { f ->
            val now = SystemClock.elapsedRealtime()
            if (f.fresh(now)) {
                current = f
                delay(121L - (now - f.atMs))
            }
            current = VoiceFrame()
        }
    }
    val frame = if (listening && !calibrating) current else VoiceFrame()
    LaunchedEffect(listening, calibrating, settings) {
        if (!listening || calibrating || !(settings.pitchAlerts || settings.brightnessAlerts)) {
            haptics.cancel()
            return@LaunchedEffect
        }
        val alerts = VoiceAlerts(settings)
        engine.frames.collect { f ->
            if (engine.status.value != MicStatus.ACTIVE || engine.room.value == RoomStatus.SAMPLING) return@collect
            val cue = alerts.next(f, SystemClock.elapsedRealtime()) ?: return@collect
            val strength = if (f.snrDb != null && f.snrDb < DspConstants.SNR_GREEN_DB)
                HapticPatterns.degradeIntensity(settings.intensity) else settings.intensity
            haptics.buzz(
                HapticPatterns.patternFor(cue.metric, cue.direction, settings.mode),
                HapticPatterns.intensityToAmp(strength, settings.mode)
            )
        }
    }

    val config = LocalConfiguration.current
    val compact = config.screenWidthDp < 200
    val micAction = if (listening || status == MicStatus.STARTING) "Stop" else "Start"
    val scroll = rememberScrollState()
    LaunchedEffect(viewTab) { scroll.scrollTo(0) }
    val ref = kotlin.math.sqrt(settings.lowHz.toFloat() * settings.highHz)
    MaterialTheme {
        Column(
            modifier = Modifier.fillMaxSize().background(Color.Black).verticalScroll(scroll)
                .padding(horizontal = 6.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center
        ) {
            Spacer(Modifier.height(if (config.isScreenRound) 30.dp else 8.dp))
            Choices {
                Seg("Voice", viewTab == ViewTab.VOICE) { viewTab = ViewTab.VOICE }
                Seg("Cues", viewTab == ViewTab.NECKLACE) { viewTab = ViewTab.NECKLACE }
                Seg("Photo", viewTab == ViewTab.SCREEN) { viewTab = ViewTab.SCREEN }
            }
            Spacer(Modifier.height(6.dp))

            if (viewTab == ViewTab.VOICE) {
                PitchMeter(frame, settings.pitchDisplay, ref, compact, micAction, toggleMic)
            } else {
                Button(onClick = toggleMic) { Text(micAction) }
                Spacer(Modifier.height(6.dp))
                if (viewTab == ViewTab.SCREEN) ScreenView()
                else VoiceReadout(frame, settings, ref, listening, calibrating)
            }

            when {
                denied -> Hint("Allow microphone access in watch settings, then tap Start.")
                status == MicStatus.FAILED -> Hint("Mic unavailable. Check permission and tap Start to retry.")
                status == MicStatus.STARTING -> Hint("Starting mic…")
                calibrating -> Hint("Stay quiet for 2 seconds")
                listening && viewTab != ViewTab.NECKLACE -> Hint("Mic on")
            }

            if (viewTab == ViewTab.NECKLACE) {
                NecklaceControls(settings, listening, room, haptics,
                    onCalibrate = { engine.startCalibration() },
                    edit = { change -> scope.launch { store.change() } })
            }
            Spacer(Modifier.height(if (config.isScreenRound) 42.dp else 12.dp))
        }
    }
}

/** The ring tracks equal semitone steps, or input level while waiting for pitch. */
@Composable
private fun PitchMeter(
    frame: VoiceFrame, display: PitchDisplay, ref: Float, compact: Boolean,
    micAction: String, toggleMic: () -> Unit
) {
    val voiced = frame.voiced
    val ring = if (voiced) Readout.pitchPosition(frame.pitchHz) else (frame.level * 6f).coerceIn(0f, 1f)
    val ringSize = if (compact && LocalConfiguration.current.fontScale <= 1.15f) 88.dp else 112.dp
    Box(modifier = Modifier.size(ringSize)
        .clip(RoundedCornerShape(50))
        .background(Color(0xFF102129))
        .clickable(role = Role.Button, onClickLabel = "$micAction microphone", onClick = toggleMic),
        contentAlignment = Alignment.Center) {
        CircularProgressIndicator(
            progress = ring,
            modifier = Modifier.fillMaxSize(),
            indicatorColor = if (voiced) ACCENT else Color(0xFF3A6E78),
            trackColor = Color(0xFF1A2A30)
        )
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            if (voiced) Text(
                text = Readout.pitch(frame.pitchHz, display, ref),
                color = Color.White,
                textAlign = TextAlign.Center,
                style = when {
                    display == PitchDisplay.RANGE || LocalConfiguration.current.fontScale > 1.15f ->
                        MaterialTheme.typography.caption1
                    compact -> MaterialTheme.typography.body1
                    else -> MaterialTheme.typography.title3
                }
            )
            Text(micAction, color = ACCENT,
                style = if (voiced) MaterialTheme.typography.caption1 else MaterialTheme.typography.title3)
        }
    }
}

/** Wrap choices on smaller watches and at large font sizes. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Choices(content: @Composable () -> Unit) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(3.dp, Alignment.CenterHorizontally)) {
        content()
    }
}

@Composable
private fun ScreenView() {
    Image(
        painter = painterResource(id = R.drawable.screen_image),
        contentDescription = null,
        modifier = Modifier.size(140.dp).clip(RoundedCornerShape(70.dp)),
        contentScale = ContentScale.Crop
    )
}

@Composable
private fun VoiceReadout(f: VoiceFrame, s: NecklaceSettings, ref: Float, listening: Boolean, calibrating: Boolean) {
    val pv = Readout.pitch(f.pitchHz, s.pitchDisplay, ref)
    val pitch = f.pitchDirection(s)
    val pitchText = when {
        !listening -> "Mic off"
        calibrating -> "Room check"
        !f.voiced -> "Listening…"
        pitch == "below" -> "$pv · Below"
        pitch == "above" -> "$pv · Above"
        s.pitchAlerts && f.canGuide() -> "$pv · In range"
        else -> pv
    }
    Text(pitchText, color = if (pitch != null) ALERT else if (f.voiced) ACCENT else SECONDARY,
        style = MaterialTheme.typography.title3, textAlign = TextAlign.Center)
    if (!listening || calibrating) return
    val peaks = s.brightnessDisplay == BrightnessDisplay.FORMANTS && s.brightnessMethod != BrightnessMethod.CENTROID
    val pct = Readout.spectralBrightness(100f * f.brightness, f.f1Hz, f.f2Hz, BrightnessDisplay.PERCENT)
    val bright = f.brightnessDirection(s)
    val suffix = when (bright) {
        "below" -> " · Below"
        "above" -> " · Above"
        else -> ""
    }
    Text(if (f.brightVoiced) "Brightness $pct$suffix" else "Brightness —",
        color = if (bright != null) ALERT else SECONDARY,
        style = MaterialTheme.typography.caption1, textAlign = TextAlign.Center)
    if (peaks && f.brightVoiced) {
        val hz = Readout.spectralBrightness(100f * f.brightness, f.f1Hz, f.f2Hz, BrightnessDisplay.FORMANTS)
        Hint("F1/F2 ≈ $hz")
    }
    if (f.voiced && !f.canGuide()) Hint("Cues paused · unclear sound")
}

@Composable
private fun NecklaceControls(
    s: NecklaceSettings, listening: Boolean, room: RoomStatus, haptics: Haptics,
    onCalibrate: () -> Unit, edit: (suspend SettingsStore.() -> Unit) -> Unit
) {
    fun test(metric: String) {
        haptics.buzz(HapticPatterns.patternFor(metric, "below", s.mode),
            HapticPatterns.intensityToAmp(s.intensity, s.mode))
    }
    Spacer(Modifier.height(10.dp))
    Hint("Choose your own ranges")
    Seg(if (s.pitchAlerts) "Pitch cues on" else "Pitch cues off", s.pitchAlerts) {
        edit { setPitchAlerts(!s.pitchAlerts) }
    }
    Hint("Pitch range · Hz")
    StepperRow("Low", "pitch", s.lowHz) {
        edit { setLowHz((s.lowHz + it).coerceIn(PitchDetector.MIN_HZ.toInt(), s.highHz - 10)) }
    }
    StepperRow("High", "pitch", s.highHz) {
        edit { setHighHz((s.highHz + it).coerceIn(s.lowHz + 10, PitchDetector.MAX_HZ.toInt())) }
    }
    Spacer(Modifier.height(6.dp))
    Seg(if (s.brightnessAlerts) "Brightness cues on" else "Brightness cues off", s.brightnessAlerts) {
        edit { setBrightnessAlerts(!s.brightnessAlerts) }
    }
    Hint("Spectral brightness · %")
    StepperRow("Low", "brightness", s.brightLow) {
        edit { setBrightLow((s.brightLow + it).coerceIn(0, s.brightHigh - 5)) }
    }
    StepperRow("High", "brightness", s.brightHigh) {
        edit { setBrightHigh((s.brightHigh + it).coerceIn(s.brightLow + 5, 100)) }
    }
    Choices {
        for ((label, band) in listOf("Dark" to BRIGHT_PRESET_DARK, "Mid" to BRIGHT_PRESET_MID, "Bright" to BRIGHT_PRESET_BRIGHT)) {
            Seg(label, s.brightLow == band.first && s.brightHigh == band.second) {
                edit { setBrightBand(band.first, band.second) }
            }
        }
    }
    Hint("Brightness varies with the vowel, mic and room.")
    Spacer(Modifier.height(8.dp))
    Hint("Vibration")
    Choices {
        Seg("Discreet", s.mode == HapticMode.DISCREET) { edit { setMode(HapticMode.DISCREET) } }
        Seg("Practice", s.mode == HapticMode.PRACTICE) { edit { setMode(HapticMode.PRACTICE) } }
    }
    if (s.mode == HapticMode.PRACTICE) {
        Choices {
            Seg("Gentle", s.intensity == Intensity.GENTLE) { edit { setIntensity(Intensity.GENTLE) } }
            Seg("Med", s.intensity == Intensity.MEDIUM) { edit { setIntensity(Intensity.MEDIUM) } }
            Seg("Strong", s.intensity == Intensity.STRONG) { edit { setIntensity(Intensity.STRONG) } }
        }
    }
    Seg("Test pitch cue") { test("pitch") }
    Seg("Test brightness cue") { test("brightness") }

    Spacer(Modifier.height(8.dp))
    Hint(when {
        room == RoomStatus.SAMPLING -> "Stay quiet for 2 seconds"
        room == RoomStatus.RETRY -> "Room check failed. Check the mic and retry in quiet."
        !listening -> "Start the mic to check this room."
        s.noiseFloor > 0f -> "Room level saved"
        else -> "Stay quiet during the room check."
    })
    if (listening && room != RoomStatus.SAMPLING) Seg("Check room", onClick = onCalibrate)

    Spacer(Modifier.height(8.dp))
    Hint("Pitch display")
    Choices {
        Seg("Hz", s.pitchDisplay == PitchDisplay.HZ) { edit { setPitchDisplay(PitchDisplay.HZ) } }
        Seg("Note", s.pitchDisplay == PitchDisplay.NOTE) { edit { setPitchDisplay(PitchDisplay.NOTE) } }
        Seg("St", s.pitchDisplay == PitchDisplay.RANGE) { edit { setPitchDisplay(PitchDisplay.RANGE) } }
    }
    if (s.pitchDisplay == PitchDisplay.RANGE) Hint("Semitones from the middle of your range")
    Hint("Brightness method")
    Choices {
        Seg("Harmonic", s.brightnessMethod == BrightnessMethod.HARMONIC) { edit { setBrightnessMethod(BrightnessMethod.HARMONIC) } }
        Seg("Cepstral", s.brightnessMethod == BrightnessMethod.CEPSTRAL) { edit { setBrightnessMethod(BrightnessMethod.CEPSTRAL) } }
    }
    Choices {
        Seg("LPC", s.brightnessMethod == BrightnessMethod.LPC) { edit { setBrightnessMethod(BrightnessMethod.LPC) } }
        Seg("Centroid", s.brightnessMethod == BrightnessMethod.CENTROID) { edit { setBrightnessMethod(BrightnessMethod.CENTROID) } }
    }
    if (s.brightnessMethod != BrightnessMethod.CENTROID) {
        val show = s.brightnessDisplay == BrightnessDisplay.FORMANTS
        Seg(if (show) "F1/F2 estimates on" else "F1/F2 estimates off", show) {
            edit { setBrightnessDisplay(if (show) BrightnessDisplay.PERCENT else BrightnessDisplay.FORMANTS) }
        }
    }
}

@Composable
private fun Hint(text: String) {
    Text(text, color = SECONDARY, style = MaterialTheme.typography.caption2,
        textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp))
}

@Composable
private fun Seg(text: String, selected: Boolean? = null, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .padding(vertical = 1.dp)
            .clip(RoundedCornerShape(16.dp))
            .background(if (selected == true) Color(0xFF234A52) else Color(0xFF20202A))
            .semantics { if (selected != null) this.selected = selected }
            .clickable(role = Role.Button, onClick = onClick)
            .widthIn(min = 42.dp)
            .heightIn(min = 42.dp)
            .padding(horizontal = 5.dp, vertical = 5.dp),
        contentAlignment = Alignment.Center
    ) {
        Text(text, color = if (selected == true) Color.White else Color(0xFFE1E1EF),
            textAlign = TextAlign.Center, style = MaterialTheme.typography.caption1)
    }
}

@Composable
private fun StepperRow(label: String, metric: String, value: Int, adjust: (Int) -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        modifier = Modifier.padding(vertical = 2.dp)
    ) {
        StepBtn("−", "Decrease $label $metric") { adjust(-5) }
        Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.widthIn(min = 40.dp)) {
            Text(label, color = SECONDARY, style = MaterialTheme.typography.caption2)
            Text("$value", color = Color.White, style = MaterialTheme.typography.caption1)
        }
        StepBtn("+", "Increase $label $metric") { adjust(5) }
    }
}

@Composable
private fun StepBtn(label: String, description: String, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .size(44.dp)
            .clip(RoundedCornerShape(22.dp))
            .background(Color(0xFF20202A))
            .semantics { contentDescription = description }
            .clickable(role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center
    ) {
        Text(label, color = Color.White, style = MaterialTheme.typography.title3)
    }
}
