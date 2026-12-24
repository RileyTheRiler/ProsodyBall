package com.voxarcade.wear

/** One coherent snapshot. Time is monotonic milliseconds from the end of the mic read. */
internal data class VoiceFrame(
    val atMs: Long = 0,
    val level: Float = 0f,
    val pitchHz: Float = 0f,
    val pitchConfidence: Float = 0f,
    val brightness: Float = 0.5f,
    val brightnessConfidence: Float = 0f,
    val f1Hz: Float = 0f,
    val f2Hz: Float = 0f,
    val snrDb: Float? = null,
) {
    val voiced get() = pitchHz in PitchDetector.MIN_HZ..PitchDetector.MAX_HZ &&
        pitchConfidence > DspConstants.UPDATE_CONF_GATE.toFloat()
    val brightVoiced get() = voiced && brightness in 0f..1f &&
        brightnessConfidence > DspConstants.ALERT_CONF_GATE.toFloat()

    fun fresh(nowMs: Long) = nowMs - atMs in 0L..120L

    fun canGuide() = voiced && pitchConfidence > DspConstants.ALERT_CONF_GATE.toFloat() &&
        (snrDb == null || (snrDb.isFinite() && snrDb >= DspConstants.SNR_YELLOW_DB))

    fun pitchDirection(s: NecklaceSettings) = when {
        !s.pitchAlerts || !canGuide() -> null
        pitchHz < s.lowHz -> "below"
        pitchHz > s.highHz -> "above"
        else -> null
    }

    fun brightnessDirection(s: NecklaceSettings) = when {
        !s.brightnessAlerts || !brightVoiced || !canGuide() -> null
        brightness * 100f < s.brightLow -> "below"
        brightness * 100f > s.brightHigh -> "above"
        else -> null
    }
}

internal data class Cue(val metric: String, val direction: String)

/** Require repeated evidence for one direction. A paused mic cannot trigger a cue. */
internal class VoiceAlerts(private val settings: NecklaceSettings) {
    private var pending: Cue? = null
    private var since = 0L
    private var previous: Long? = null
    private var lastAny: Long? = null
    private var lastPitch: Long? = null
    private var lastBrightness: Long? = null

    fun next(frame: VoiceFrame, nowMs: Long): Cue? {
        val last = previous
        if (!frame.fresh(nowMs) || (last != null && frame.atMs - last !in 0L..100L)) {
            pending = null
        }
        if (!frame.fresh(nowMs) || last == frame.atMs) return null
        previous = frame.atMs

        // Resolve priority before checking cooldowns. An active pitch cue keeps
        // priority throughout its cooldown, even when brightness is also out.
        val cue = frame.pitchDirection(settings)?.let { Cue("pitch", it) }
            ?: frame.brightnessDirection(settings)?.let { Cue("brightness", it) }
        if (cue != pending) {
            pending = cue
            since = frame.atMs
            return null
        }
        if (cue == null || frame.atMs - since < 160L) return null
        val lastMetric = if (cue.metric == "pitch") lastPitch else lastBrightness
        if (lastMetric != null && nowMs - lastMetric < 600L) return null
        lastAny?.let { if (nowMs - it < 250L) return null }
        lastAny = nowMs
        if (cue.metric == "pitch") lastPitch = nowMs else lastBrightness = nowMs
        return cue
    }
}
