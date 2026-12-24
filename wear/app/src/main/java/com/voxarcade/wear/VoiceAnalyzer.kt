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

    fun accept(block: ShortArray, atMs: Long, floor: Float, method: BrightnessMethod): VoiceFrame {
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
        val snr = if (floor > 0f) (20.0 * log10(maxOf(rms, 1e-6f) / floor)).toFloat() else null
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
        levels[count++] = sqrt(power / block.size).toFloat()
    }

    /** Keep brief transients out of the floor. Reject a muted microphone. */
    fun result(): Float? {
        if (!complete || voiced > levels.size / 5) return null
        levels.sort()
        val floor = levels[3 * levels.size / 4]
        return if (floor > 0 && floor <= 0.08f) maxOf(floor, 0.0001f) else null
    }
}
