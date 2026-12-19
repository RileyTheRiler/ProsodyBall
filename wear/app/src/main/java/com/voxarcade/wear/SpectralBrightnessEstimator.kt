package com.voxarcade.wear

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.sin
import kotlin.math.sqrt

/** How [SpectralBrightnessEstimator] derives its envelope and formant peaks. */
enum class BrightnessMethod { HARMONIC, CEPSTRAL, LPC, CENTROID }

/**
 * Native **spectral brightness** estimator (milestones 4 & 7) — the second biofeedback
 * metric after pitch, on the no-WebView watch app.
 *
 * ## This is NOT the app's resonance metric. Do not label it one.
 *
 * Web and the ESP32 firmware compute `resonanceScore` from a uniform-tube ΔF fit over
 * F1–F3 — an apparent-vocal-tract-length model (`DSP_CONTRACT.md` **D1**, which unified
 * the two ports on that definition). This estimator does something different: it is
 * **brightness-primary**, blending a two-formant F1/F2 cue with spectral tilt and the
 * spectral centroid (`0.65*formantScore + 0.35*brightness`, and centroid-only under
 * CENTROID). Tilt and centroid are downstream proxies, confounded by microphone,
 * loudness (Lombard effect), and room noise in ways ΔF is not, and no ΔF is fitted here
 * at all. D1 has not been adopted on this port; that is Phase 6 of
 * `docs/RESONANCE_REDESIGN.md`, and it needs the Android toolchain.
 *
 * Until then the value is named for what it measures. Consequences, deliberately:
 *
 *  - Nothing on this port is labelled "resonance" — not the field, not the readout, not
 *    the haptic vocabulary ("brightness_below"/"brightness_above"), not the alert band.
 *  - This value must **not** be pooled into shared or cross-device session statistics
 *    alongside web/firmware `resonanceScore`. Averaging them would report an
 *    instrumentation change as a change in the user's voice — a session begun on the
 *    watch and continued on the phone would silently switch measurement halfway. There
 *    is no such sharing today; this comment exists so none is added by accident.
 *  - Watch haptic thresholds are on the brightness scale, so a band learned on the ball
 *    is not the same target here. This is a known, documented divergence, not a fix.
 *
 * Methods (all on one Hann-windowed radix-2 FFT, no external DSP lib):
 *
 *   - HARMONIC : peak-pick F1/F2 on a 3-tap smoothed magnitude envelope.
 *   - CEPSTRAL : low-quefrency liftered cepstral envelope, then peak-pick.
 *   - LPC      : Levinson-Durbin all-pole spectral envelope, then peak-pick.
 *   - CENTROID : centroid and tilt only (no formant tracking).
 *
 * Output is smoothed within voiced intervals. A pause clears the visible values.
 */
class SpectralBrightnessEstimator(private val sampleRate: Int = 16_000) {

    /** All methods can be affected by pitch, the vowel, mic placement and noise. */
    @Volatile var method: BrightnessMethod = BrightnessMethod.LPC
    private var lastMethod: BrightnessMethod? = null

    /** 0..1 spectral brightness: 0 = dark, 1 = bright/forward. Neutral 0.5 at rest.
     *  Not comparable with web/firmware `resonanceScore` — see the class doc. */
    var spectralBrightness: Float = 0.5f
        private set

    /** 0 = unreliable, 1 = confident. */
    var confidence: Float = 0f
        private set

    /** First/second formant estimates in Hz for the readout (0 when not found). */
    var f1Hz: Float = 0f
        private set
    var f2Hz: Float = 0f
        private set

    private var size = 0
    private lateinit var window: FloatArray
    private lateinit var re: FloatArray
    private lateinit var im: FloatArray
    private lateinit var mag: FloatArray   // magnitude, 0..N/2
    private lateinit var env: FloatArray   // method-specific spectral envelope (linear)
    private lateinit var cre: FloatArray   // scratch for cepstral IFFT/FFT (size N)
    private lateinit var cim: FloatArray
    private val lpcA = FloatArray(LPC_ORDER + 1)
    private var lpcGain = 0f

    fun reset() {
        lastMethod = null
        spectralBrightness = 0.5f
        confidence = 0f
        f1Hz = 0f
        f2Hz = 0f
    }

    /**
     * Update from one [frame] of normalized (-1..1) samples. [rms] gates silence and
     * [voiced] gates to confidently-pitched frames (the caller's YIN decision).
     */
    fun detect(frame: FloatArray, rms: Float, voiced: Boolean): Float {
        val n = frame.size
        if (!voiced || !rms.isFinite() || rms < 0.012f || n < 64 || !isPowerOfTwo(n)) {
            reset()
            return spectralBrightness
        }
        ensure(n)
        val m = method // snapshot the volatile once per frame
        if (m != lastMethod) reset()

        for (i in 0 until n) {
            re[i] = frame[i] * window[i]
            im[i] = 0f
        }
        // Pre-emphasize the LPC input only, leaving the measured spectrum intact.
        val haveLpc = if (m == BrightnessMethod.LPC) {
            for (i in 0 until n) im[i] = (frame[i] - if (i > 0) 0.97f * frame[i-1] else 0f) * window[i]
            val fit = computeLpc(im, n)
            im.fill(0f)
            fit
        } else false

        fft(re, im, inverse = false)

        val half = n / 2
        val binHz = sampleRate.toFloat() / n
        var total = 0.0
        for (k in 0 until half) {
            val mg = sqrt(re[k] * re[k] + im[k] * im[k])
            mag[k] = mg
            total += mg.toDouble()
        }
        if (!total.isFinite() || total < 1e-6) {
            reset()
            return spectralBrightness
        }

        // Spectral tilt (high vs low band) and centroid — cheap, method-independent.
        val low = bandEnergy(DspConstants.TILT_LOW_LO_HZ.toFloat(), DspConstants.TILT_LOW_HI_HZ.toFloat(), binHz, half)
        val high = bandEnergy(DspConstants.TILT_HIGH_LO_HZ.toFloat(), DspConstants.TILT_HIGH_HI_HZ.toFloat(), binHz, half)
        val tilt = if (low + high > 1e-9) (high / (low + high)).toFloat() else 0f
        var cNum = 0.0; var cDen = 0.0
        for (k in 1 until half) {
            val hz = k * binHz
            if (hz < DspConstants.CENTROID_LO_HZ || hz > DspConstants.CENTROID_HI_HZ) continue
            cNum += hz * mag[k]
            cDen += mag[k]
        }
        val centroid = if (cDen > 0) (cNum / cDen).toFloat() else 0f
        val centroidScore = norm(centroid, 700f, 2200f)
        val brightness = (0.55f * tilt + 0.45f * centroidScore).coerceIn(0f, 1f)

        // Build the method's spectral envelope into env[] for formant peak-picking.
        when (m) {
            BrightnessMethod.CENTROID -> Unit
            BrightnessMethod.HARMONIC -> smoothEnvelope(half)
            BrightnessMethod.CEPSTRAL -> cepstralEnvelope(n, half)
            BrightnessMethod.LPC -> if (haveLpc) lpcEnvelope(half) else {
                reset()
                return spectralBrightness
            }
        }

        f1Hz = if (m == BrightnessMethod.CENTROID) 0f else peakHzInBand(250f, 1000f, binHz, half)
        f2Hz = if (m == BrightnessMethod.CENTROID) 0f else
            peakHzInBand(maxOf(900f, f1Hz + 150f), 2800f, binHz, half)
        if (m != BrightnessMethod.CENTROID && (f1Hz == 0f || f2Hz == 0f)) {
            reset()
            return spectralBrightness
        }
        val f1Score = norm(f1Hz, 300f, 900f)
        val f2Score = norm(f2Hz, 1100f, 2300f)
        val formantScore = 0.4f * f1Score + 0.6f * f2Score
        val raw = if (m == BrightnessMethod.CENTROID) {
            0.6f * centroidScore + 0.4f * tilt
        } else {
            0.65f * formantScore + 0.35f * brightness
        }
        // The high/low ratio is a brightness cue itself. Using it as a
        // signal-to-noise estimate systematically hides darker sounds. Require
        // energy in the measured band and agreement over successive frames.
        val difference = kotlin.math.abs(raw - spectralBrightness)
        confidence = if (lastMethod == null) 0f else
            ((low + high) / total).toFloat().coerceIn(0f, 1f) * (1f - difference * 2f).coerceIn(0f, 1f)
        spectralBrightness = if (lastMethod == null) raw else spectralBrightness + 0.42f * (raw - spectralBrightness)
        lastMethod = m
        return spectralBrightness
    }

    // ---- envelopes ---------------------------------------------------------

    /** 3-tap moving average of |X| — the HARMONIC envelope. */
    private fun smoothEnvelope(half: Int) {
        for (k in 0 until half) {
            var s = mag[k]; var c = 1
            if (k > 0) { s += mag[k - 1]; c++ }
            if (k < half - 1) { s += mag[k + 1]; c++ }
            env[k] = s / c
        }
    }

    /** Low-quefrency liftered cepstral envelope: IFFT(log|X|) → lifter → FFT → exp. */
    private fun cepstralEnvelope(n: Int, half: Int) {
        for (k in 0..half) {
            val lm = ln(mag[k.coerceAtMost(half - 1)] + 1e-6f)
            cre[k] = lm
            if (k in 1 until half) cre[n - k] = lm // mirror for a real, even spectrum
            cim[k] = 0f
            if (k in 1 until half) cim[n - k] = 0f
        }
        fft(cre, cim, inverse = true)            // real cepstrum in cre
        for (q in 0 until n) {
            if (q in (CEPSTRAL_LIFTER + 1) until (n - CEPSTRAL_LIFTER)) cre[q] = 0f
            cim[q] = 0f
        }
        fft(cre, cim, inverse = false)           // smoothed log envelope in cre
        for (k in 0 until half) env[k] = exp(cre[k])
    }

    /** Evaluate the all-pole LPC spectral envelope |gain / A(e^jw)| across bins. */
    private fun lpcEnvelope(half: Int) {
        for (k in 0 until half) {
            val w = PI * k / half
            var sr = 0.0; var si = 0.0
            for (mIdx in 0..LPC_ORDER) {
                val ang = w * mIdx
                sr += lpcA[mIdx] * cos(ang)
                si -= lpcA[mIdx] * sin(ang)
            }
            val denom = sqrt(sr * sr + si * si)
            env[k] = if (denom > 1e-9) (lpcGain / denom).toFloat() else 0f
        }
    }

    /** Autocorrelation + Levinson-Durbin into [lpcA]/[lpcGain]. Returns false if degenerate. */
    private fun computeLpc(sig: FloatArray, n: Int): Boolean {
        val p = LPC_ORDER
        val r = DoubleArray(p + 1)
        for (lag in 0..p) {
            var s = 0.0
            for (i in 0 until n - lag) s += sig[i].toDouble() * sig[i + lag]
            r[lag] = s
        }
        if (r[0] <= 0.0) return false
        val a = DoubleArray(p + 1)
        a[0] = 1.0
        var e = r[0]
        for (i in 1..p) {
            var acc = r[i]
            for (j in 1 until i) acc += a[j] * r[i - j]
            val k = -acc / e
            var j = 1
            val mid = i / 2
            while (j <= mid) {
                val tmp = a[j] + k * a[i - j]
                a[i - j] += k * a[j]
                a[j] = tmp
                j++
            }
            a[i] = k
            e *= (1 - k * k)
            if (e <= 0.0) return false
        }
        for (idx in 0..p) lpcA[idx] = a[idx].toFloat()
        lpcGain = sqrt(if (e > 1e-9) e else 1e-9).toFloat()
        return true
    }

    // ---- shared helpers ----------------------------------------------------

    private fun ensure(n: Int) {
        if (n == size) return
        size = n
        window = FloatArray(n) { (0.5 - 0.5 * cos(2.0 * PI * it / (n - 1))).toFloat() }
        re = FloatArray(n); im = FloatArray(n)
        mag = FloatArray(n / 2); env = FloatArray(n / 2)
        cre = FloatArray(n); cim = FloatArray(n)
    }

    private fun bandEnergy(loHz: Float, hiHz: Float, binHz: Float, half: Int): Double {
        val lo = kotlin.math.ceil(loHz / binHz).toInt().coerceIn(0, half - 1)
        val hi = (hiHz / binHz).toInt().coerceIn(lo, half - 1)
        var sum = 0.0
        for (k in lo..hi) sum += mag[k].toDouble()
        return sum
    }

    private fun peakHzInBand(loHz: Float, hiHz: Float, binHz: Float, half: Int): Float {
        val lo = (loHz / binHz).toInt().coerceAtLeast(1)
        val hi = (hiHz / binHz).toInt().coerceAtMost(half - 2)
        var bestK = -1
        var bestV = 0f
        for (k in lo..hi) {
            if (env[k] > bestV && env[k] > env[k - 1] && env[k] >= env[k + 1]) {
                bestV = env[k]
                bestK = k
            }
        }
        if (bestK < 1) return 0f
        val a = env[bestK - 1]; val b = env[bestK]; val c = env[bestK + 1]
        val denom = (a - 2 * b + c)
        val offset = if (kotlin.math.abs(denom) > 1e-9f) 0.5f * (a - c) / denom else 0f
        val hz = (bestK + offset.coerceIn(-0.5f, 0.5f)) * binHz
        return if (hz in loHz..hiHz) hz else 0f
    }

    private fun norm(v: Float, lo: Float, hi: Float): Float =
        ((v - lo) / (hi - lo)).coerceIn(0f, 1f)

    private fun isPowerOfTwo(x: Int): Boolean = x > 0 && (x and (x - 1)) == 0

    /**
     * In-place iterative radix-2 Cooley–Tukey FFT (or inverse when [inverse], which
     * also scales by 1/N). [re]/[im] length must be a power of two.
     */
    private fun fft(re: FloatArray, im: FloatArray, inverse: Boolean) {
        val n = re.size
        var j = 0
        for (i in 1 until n) {
            var bit = n shr 1
            while (j and bit != 0) { j = j xor bit; bit = bit shr 1 }
            j = j or bit
            if (i < j) {
                val tr = re[i]; re[i] = re[j]; re[j] = tr
                val ti = im[i]; im[i] = im[j]; im[j] = ti
            }
        }
        var len = 2
        val sign = if (inverse) 1.0 else -1.0
        while (len <= n) {
            val ang = sign * 2.0 * PI / len
            val wLenRe = cos(ang).toFloat()
            val wLenIm = sin(ang).toFloat()
            var i = 0
            while (i < n) {
                var wRe = 1f; var wIm = 0f
                val halfLen = len / 2
                for (k in 0 until halfLen) {
                    val ik = i + k
                    val jk = i + k + halfLen
                    val vRe = re[jk] * wRe - im[jk] * wIm
                    val vIm = re[jk] * wIm + im[jk] * wRe
                    re[jk] = re[ik] - vRe
                    im[jk] = im[ik] - vIm
                    re[ik] += vRe
                    im[ik] += vIm
                    val nwRe = wRe * wLenRe - wIm * wLenIm
                    wIm = wRe * wLenIm + wIm * wLenRe
                    wRe = nwRe
                }
                i += len
            }
            len = len shl 1
        }
        if (inverse) {
            val inv = 1f / n
            for (i in 0 until n) { re[i] *= inv; im[i] *= inv }
        }
    }

    private companion object {
        const val LPC_ORDER = 14          // typical range 10–18 for 16 kHz speech
        const val CEPSTRAL_LIFTER = 24    // low-quefrency cutoff for the smooth envelope
    }
}
