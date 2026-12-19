package com.voxarcade.wear

import kotlin.math.log10
import kotlin.math.sqrt

/** One 40 ms hop at a time. Pitch and brightness use the same latest 64 ms. */
internal class VoiceAnalyzer {
    private val pitch = PitchDetector()
    private val brightness = SpectralBrightnessEstimator()
    private val samples = FloatArray(1024)
    private var filled = 0
    private var level = 0f
    private var lastAt: Long? = null

    fun reset() {
        pitch.reset()
        brightness.reset()
        filled = 0
        level = 0f
        lastAt = null
        samples.fill(0f)
    }

    fun accept(block: ShortArray, atMs: Long, floor: Float, method: BrightnessMethod, bandFloor: Float? = null): VoiceFrame {
        require(block.size == HOP)
        val previous = lastAt
        if (previous != null && atMs - previous !in 0L..100L) reset()
        lastAt = atMs

        val offset = samples.size - HOP
        samples.copyInto(samples, 0, HOP)
        var clipped = 0
        var sum = 0.0
        for (i in block.indices) {
            val v = block[i] / 32768f
            if (kotlin.math.abs(v) >= 0.995f) clipped++
            samples[offset + i] = v
            sum += v * v
        }
        level += 0.35f * (sqrt(sum / HOP).toFloat() - level)
        // Discard clipped samples so neither metric can reuse them next time.
        if (clipped >= HOP / 100) {
            val current = VoiceFrame(atMs, level)
            reset()
            return current
        }
        filled = minOf(samples.size, filled + HOP)
        if (filled < samples.size) return VoiceFrame(atMs, level)

        for (i in 0 until offset) sum += samples[i] * samples[i]
        val rms = sqrt(sum / samples.size).toFloat()
        // A stored broadband noise floor cannot serve as a band-limited reference.
        val snr = bandFloor?.takeIf { it > 0 }?.let {
            (20.0 * log10(maxOf(voiceBandLevel(block), 1e-6f) / it)).toFloat()
        }
        val gate = maxOf(0.012f, 1.5f * floor)
        val hz = if (rms >= gate) pitch.detect(samples, rms) else 0f
        val conf = if (hz > 0f) pitch.confidence else 0f
        brightness.method = method
        val bright = brightness.detect(samples, rms, conf > DspConstants.UPDATE_CONF_GATE.toFloat())
        return VoiceFrame(atMs, level, hz, conf, bright, brightness.confidence,
            brightness.f1Hz, brightness.f2Hz, snr)
    }

    companion object {
        const val HOP = DspConstants.CAPTURE_SAMPLE_RATE_HZ / 25
    }
}

/** Use two seconds of quiet. Reject extended voicing and an excessively loud room. */
internal class RoomSample {
    private val levels = FloatArray(2 * DspConstants.CAPTURE_SAMPLE_RATE_HZ / VoiceAnalyzer.HOP)
    private val bandLevels = FloatArray(levels.size)
    private var count = 0
    private var voiced = 0
    val complete get() = count == levels.size

    fun add(block: ShortArray, reading: VoiceFrame) {
        require(!complete && block.size == VoiceAnalyzer.HOP)
        if (reading.voiced) voiced++
        var power = 0.0
        for (sample in block) {
            val v = sample / 32768.0
            power += v * v
        }
        bandLevels[count] = voiceBandLevel(block)
        levels[count++] = sqrt(power / block.size).toFloat()
    }

    fun bandResult(): Float? {
        if (!complete) return null
        bandLevels.sort()
        return bandLevels[3 * levels.size / 4].takeIf { it > 1e-6f }
    }

    /** Keep brief transients out of the floor. Reject a muted microphone. */
    fun result(): Float? {
        if (!complete || voiced > levels.size / 5) return null
        levels.sort()
        val floor = levels[3 * levels.size / 4]
        return if (floor > 0 && floor <= 0.08f) maxOf(floor, 0.0001f) else null
    }
}

// Two matched Butterworth sections for room and speech blocks. Initialize
// the high-pass at the first sample so a DC offset cannot become a pulse.
internal fun voiceBandLevel(block: ShortArray): Float {
    val rate = DspConstants.CAPTURE_SAMPLE_RATE_HZ
    val h = kotlin.math.tan(Math.PI * DspConstants.SNR_VOICE_BAND_LO_HZ / rate)
    val l = kotlin.math.tan(Math.PI * DspConstants.SNR_VOICE_BAND_HI_HZ / rate)
    val a = 1 / (1 + kotlin.math.sqrt(2.0)*h + h*h)
    val b = 1 / (1 + kotlin.math.sqrt(2.0)*l + l*l)
    var x1 = block.first() / 32768.0
    var x2 = x1
    var y1 = 0.0
    var y2 = 0.0
    var z1 = 0.0
    var z2 = 0.0
    var sum = 0.0
    for ((i, sample) in block.withIndex()) {
        val x = sample / 32768.0
        val y = a*(x - 2*x1 + x2 - 2*(h*h-1)*y1) - (2*a*(1+h*h)-1)*y2
        val z = b*(l*l*(y + 2*y1 + y2) - 2*(l*l-1)*z1) - (2*b*(1+l*l)-1)*z2
        x2 = x1; x1 = x
        y2 = y1; y1 = y
        z2 = z1; z1 = z
        if (i >= 64) sum += z*z
    }
    return sqrt(sum / (block.size-64)).toFloat()
}
