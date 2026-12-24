package com.voxarcade.wear

import java.util.Locale
import kotlin.math.ln
import kotlin.math.roundToInt

/** How the live pitch value is represented in the readout. */
enum class PitchDisplay { HZ, NOTE, RANGE }

/** How the live spectral-brightness value is represented in the readout. */
enum class BrightnessDisplay { PERCENT, FORMANTS }

/**
 * Pure readout formatting (milestone 6) — mirrors the desktop app's per-metric
 * display selectors so the user can choose how pitch and brightness are *shown*
 * (independently of how they're measured). No Android/DSP deps, so it's trivially
 * testable and reusable.
 */
object Readout {
    /** Equal pitch intervals should move the ring by equal distances. */
    fun pitchPosition(hz: Float): Float {
        if (!hz.isFinite() || hz <= 0) return 0f
        val minimum = PitchDetector.MIN_HZ
        return (ln(hz / minimum) / ln(PitchDetector.MAX_HZ / minimum)).coerceIn(0f, 1f)
    }

    private val NOTE_NAMES =
        arrayOf("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")

    /** Nearest equal-tempered note name (e.g. 220 Hz → "A3"); "—" when unvoiced. */
    fun hzToNote(hz: Float): String {
        if (!hz.isFinite() || hz <= 0f) return "—"
        val midi = Math.round(69.0 + 12.0 * (ln(hz / 440.0) / ln(2.0))).toInt()
        val name = NOTE_NAMES[((midi % 12) + 12) % 12]
        val octave = midi / 12 - 1
        return "$name$octave"
    }

    /**
     * Format a pitch value in the chosen representation. RANGE shows semitones from
     * [refHz] (the centre of the target band) — the per-frame "how far / which way"
     * cue; falls back to Hz when no reference is available.
     */
    fun pitch(hz: Float, mode: PitchDisplay, refHz: Float): String {
        if (!hz.isFinite() || hz <= 0f) return "—"
        return when (mode) {
            PitchDisplay.NOTE -> hzToNote(hz)
            PitchDisplay.RANGE -> {
                if (!refHz.isFinite() || refHz <= 0f) "${hz.roundToInt()} Hz"
                else {
                    val st = 12.0 * (ln(hz / refHz) / ln(2.0))
                    (if (st >= 0) "+" else "") + String.format(Locale.US, "%.1f st", st)
                }
            }
            PitchDisplay.HZ -> "${hz.roundToInt()} Hz"
        }
    }

    /** Format spectral brightness as a % or as raw F1/F2 formants (Hz). */
    fun spectralBrightness(pct: Float, f1: Float, f2: Float, mode: BrightnessDisplay): String =
        when (mode) {
            BrightnessDisplay.FORMANTS ->
                if (f1 > 0f && f2 > f1 && f2.isFinite()) "${f1.roundToInt()}/${f2.roundToInt()} Hz" else "—"
            BrightnessDisplay.PERCENT -> if (pct in 0f..100f) "${pct.roundToInt()}%" else "—"
        }
}
