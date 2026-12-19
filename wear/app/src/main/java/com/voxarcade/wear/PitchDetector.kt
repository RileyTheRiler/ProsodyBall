package com.voxarcade.wear

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Native 16 kHz version of the browser's live YIN estimator (pitch-estimator.js).
 * The newest sample ends the integration window at every lag. Keep scratch
 * buffers between calls, but never bring a pitch from a previous word forward.
 */
class PitchDetector(
    private val sampleRate: Int = DspConstants.CAPTURE_SAMPLE_RATE_HZ,
    private val minHz: Float = MIN_HZ,
    private val maxHz: Float = MAX_HZ,
) {
    companion object {
        const val MIN_HZ = 50f
        const val MAX_HZ = 600f
    }

    var confidence: Float = 0f
        private set

    private var samples = DoubleArray(0)
    private var cmnd = DoubleArray(0)
    private var diff = DoubleArray(0)
    private val alpha = 1.0 - exp(-2 * PI * 1400 / sampleRate)

    fun reset() {
        confidence = 0f
        samples.fill(0.0)
    }

    /** [rms] is the level of this whole input frame. Return zero on a gap. */
    fun detect(frame: FloatArray, rms: Float): Float {
        confidence = 0f
        if (!rms.isFinite() || rms < 0.012f || frame.size < 64 ||
            !(minHz > 0 && maxHz > minHz && maxHz < sampleRate / 2)) return 0f
        val low = max(2, floor(sampleRate / maxHz).toInt())
        val high = min(ceil(sampleRate / minHz).toInt(), frame.size / 2 - 1)
        if (high <= low) return 0f
        val size = min((.020 * sampleRate).roundToInt(), frame.size - high - 1)
        val n = min(frame.size, size + high + 1 + ceil(.003 * sampleRate).toInt())
        if (samples.size < n) samples = DoubleArray(n)
        if (diff.size < high + 2) {
            diff = DoubleArray(high + 2)
            cmnd = DoubleArray(high + 2)
        }

        var sum = 0.0
        var power = 0.0
        for (i in 0 until n) {
            val v = frame[frame.lastIndex - i].toDouble()
            if (!v.isFinite()) return 0f
            samples[i] = v
            if (i < size) {
                sum += v
                power += v * v
            }
        }
        val rawVariance = power / size - sum * sum / size / size

        // Low-pass the pitch channel only. Brightness still sees the original audio.
        repeat(2) {
            var y = samples[n - 1]
            for (i in n - 2 downTo 0) {
                y += alpha * (samples[i] - y)
                samples[i] = y
            }
        }
        sum = 0.0
        power = 0.0
        for (i in 0 until size) {
            sum += samples[i]
            power += samples[i] * samples[i]
        }
        val variance = power / size - sum * sum / size / size
        if (variance <= max(0.012 * 0.012, .005 * rawVariance)) return 0f

        cmnd[0] = 1.0
        var cumulative = 0.0
        for (lag in 1..high + 1) {
            var difference = 0.0
            for (i in 0 until size) {
                val delta = samples[i] - samples[i + lag]
                difference += delta * delta
            }
            diff[lag] = difference
            cumulative += difference
            cmnd[lag] = if (cumulative > 0) difference * lag / cumulative else 1.0
        }
        // Avoid reporting a subharmonic for a clean tone above the detector's range.
        for (lag in 2 until low) {
            if (cmnd[lag] < .02 && isMinimum(lag)) return 0f
        }
        var best = 0
        for (lag in low..high) {
            if (!isMinimum(lag)) continue
            if (best == 0 || cmnd[lag] < cmnd[best]) best = lag
            if (cmnd[lag] < DspConstants.YIN_THRESHOLD) break
        }
        if (best == 0 || cmnd[best] >= .3) return 0f

        // A vowel can emphasize an upper harmonic. Compare troughs near
        // multiples of the fractional lag to prevent rounding bias.
        val original = trough(best)
        val period = refine(best)
        if (original > .012) {
            search@ for (multiple in 2..5) {
                val target = (multiple * period).roundToInt()
                val margin = max(2, (.02 * target).roundToInt())
                for (lag in target - margin..min(high, target + margin)) {
                    if (!isMinimum(lag)) continue
                    val next = trough(lag)
                    if (next < original * .5 && original - next > .012 &&
                        (original - next > .05 || fundamentalPresent(lag, n, variance))) {
                        best = lag
                        break@search
                    }
                }
            }
        }
        var lag = refine(best)
        val trust = (1 - cmnd[best] * DspConstants.PITCH_CONFIDENCE_FACTOR).coerceIn(0.0, 1.0)
        if (trust <= .35 || sampleRate / lag < minHz * .999 || sampleRate / lag > maxHz * 1.001) return 0f

        // The most recent 14 ms can refine a glide when they contain two
        // periods. Preserve the harmonic and reject a conflicting refinement.
        if (2 * lag <= .014 * sampleRate) {
            val recent = (.014 * sampleRate).roundToInt()
            for (k in best - 1..best + 1) {
                var older = 0.0
                for (i in recent until size) {
                    val delta = samples[i] - samples[i + k]
                    older += delta * delta
                }
                diff[k] -= .5 * older
            }
            val updated = refine(best)
            if (abs(updated - lag) < .003 * lag) lag = updated
        }
        confidence = trust.toFloat()
        return (sampleRate / lag).toFloat().coerceIn(minHz, maxHz)
    }

    private fun isMinimum(lag: Int) = cmnd[lag] <= cmnd[lag - 1] && cmnd[lag] < cmnd[lag + 1]

    private fun refine(lag: Int): Double {
        val curvature = diff[lag - 1] - 2 * diff[lag] + diff[lag + 1]
        if (curvature <= 1e-16) return lag.toDouble()
        return lag + ((diff[lag - 1] - diff[lag + 1]) / (2 * curvature)).coerceIn(-1.0, 1.0)
    }

    private fun trough(lag: Int): Double {
        val reduction = .25 * (refine(lag) - lag) * (diff[lag - 1] - diff[lag + 1])
        return if (diff[lag] > 0) cmnd[lag] * max(0.0, 1 - reduction / diff[lag]) else 0.0
    }

    private fun fundamentalPresent(lag: Int, n: Int, variance: Double): Boolean {
        val period = refine(lag)
        val cycles = floor(n / period).toInt()
        if (cycles < 2) return false
        val length = (cycles * period).roundToInt()
        var re = 0.0
        var im = 0.0
        for (i in 0 until length) {
            val x = 2 * PI * i / length
            val y = samples[i] * (1 - cos(x))
            re += y * cos(cycles * x)
            im += y * sin(cycles * x)
        }
        return 2 * (re * re + im * im) > .004 * length * length * variance
    }
}
