package com.voxarcade.wear

import kotlin.math.PI
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceFeedbackTest {
    private fun tone(hz: Double, dominant: Int = 1) = FloatArray(1024) {
        val phase = 2 * PI * it * hz / DspConstants.CAPTURE_SAMPLE_RATE_HZ
        (0.4 * sin(phase * dominant) + 0.055 * sin(phase)).toFloat()
    }

    private fun block(hz: Double = 175.0, index: Int = 0) = ShortArray(VoiceAnalyzer.HOP) {
        val t = (it + index * VoiceAnalyzer.HOP) * 2 * PI * hz / DspConstants.CAPTURE_SAMPLE_RATE_HZ
        (8000 * sin(t) + 3000 * sin(3 * t) + 4000 * sin(9 * t)).toInt().toShort()
    }

    private val both = NecklaceSettings(pitchAlerts = true, brightnessAlerts = true)
    private fun high(atMs: Long) = VoiceFrame(atMs, pitchHz = 230f, pitchConfidence = .91f,
        brightness = .2f, brightnessConfidence = .93f)

    @Test fun pitchTracksTheFullDisplayRangeWithoutHalving() {
        val detector = PitchDetector()
        for (hz in listOf(50.0, 55.0, 78.0, 130.0, 210.0, 399.0, 433.0, 495.0, 575.0, 600.0)) {
            assertEquals("$hz Hz", hz.toFloat(), detector.detect(tone(hz), .3f), .2f)
            assertTrue(detector.confidence > .9f)
        }
        for (hz in listOf(650.0, 890.0)) {
            assertEquals(0f, detector.detect(tone(hz), .3f), 0f)
            assertEquals(0f, detector.confidence, 0f)
        }
    }

    @Test fun detectsAWeakFundamentalUnderDominantHarmonics() {
        val detector = PitchDetector()
        for (harmonic in 2..5) {
            assertEquals("H$harmonic", 100f, detector.detect(tone(100.0, harmonic), .3f), .1f)
        }
    }

    @Test fun rejectsDcSilenceAndInvalidAudioAndStartsFresh() {
        val detector = PitchDetector()
        repeat(10) { detector.detect(tone(130.0), .3f) }
        for (input in listOf(FloatArray(1024), FloatArray(1024) { .08f }, FloatArray(0),
            tone(130.0).apply { this[lastIndex] = Float.NaN })) {
            assertEquals(0f, detector.detect(input, .08f), 0f)
            assertEquals(0f, detector.confidence, 0f)
        }
        assertEquals(245f, detector.detect(tone(245.0), .32f), .2f)
    }

    @Test fun pitchRingHasEqualOctaveStepsAndUsesRoundedNumbers() {
        assertEquals(0f, Readout.pitchPosition(50f), 0f)
        assertEquals(1f, Readout.pitchPosition(600f), 0f)
        val m = Readout.pitchPosition(200f)
        assertEquals(m - Readout.pitchPosition(100f), Readout.pitchPosition(400f) - m, .0001f)
        assertEquals("A3", Readout.hzToNote(220f))
        assertEquals("186 Hz", Readout.pitch(185.8f, PitchDisplay.HZ, 0f))
        assertEquals("+12.0 st", Readout.pitch(220f, PitchDisplay.RANGE, 110f))
        assertEquals("—", Readout.pitch(Float.NaN, PitchDisplay.HZ, 0f))
    }

    @Test fun brightnessUnvoicedInputAndMethodChangesClearHistory() {
        val detector = SpectralBrightnessEstimator()
        val vowel = FloatArray(1024) { i ->
            val t = 2 * PI * i * 170 / 16000
            (.12 * sin(t) + .23 * sin(3 * t) + .23 * sin(11 * t)).toFloat()
        }
        for (method in BrightnessMethod.entries) {
            detector.method = method
            detector.detect(vowel, .24f, true)
            assertEquals(0f, detector.confidence, 0f)
            repeat(3) { detector.detect(vowel, .24f, true) }
            if (method == BrightnessMethod.CENTROID) {
                assertEquals(0f, detector.f1Hz + detector.f2Hz, 0f)
            } else {
                assertTrue("$method F1", detector.f1Hz in 250f..1000f)
                assertTrue("$method F2", detector.f2Hz >= detector.f1Hz + 150)
            }
            assertTrue("$method stable", detector.confidence > .45f)
        }
        for (input in listOf(FloatArray(0), FloatArray(1024) { Float.NaN }, vowel)) {
            detector.detect(input, .24f, input !== vowel)
            assertEquals(0f, detector.confidence, 0f)
            assertEquals(.5f, detector.spectralBrightness, 0f)
            assertEquals(0f, detector.f1Hz + detector.f2Hz, 0f)
        }
    }

    @Test fun darkVoicedSoundDoesNotNeedAHighTrebleRatio() {
        val detector = SpectralBrightnessEstimator()
        detector.method = BrightnessMethod.CENTROID
        repeat(3) { detector.detect(tone(180.0), .3f, true) }
        assertTrue(detector.confidence > .45f)
        assertTrue(detector.spectralBrightness < .25f)
    }

    @Test fun rollingWindowRejectsClippingAndDoesNotBridgeAGap() {
        val analyzer = VoiceAnalyzer()
        fun next(i: Int, x: ShortArray = block(index = i)) =
            analyzer.accept(x, 40L * i, 0f, BrightnessMethod.CENTROID)
        assertFalse(next(1).voiced)
        assertEquals(175f, next(2).pitchHz, .2f)
        assertTrue(next(3).brightVoiced)
        assertFalse(next(4, ShortArray(VoiceAnalyzer.HOP)).voiced)
        assertFalse(next(5, ShortArray(VoiceAnalyzer.HOP) { Short.MAX_VALUE }).voiced)
        assertFalse(next(6).voiced)
        assertTrue(next(7).voiced)
        assertFalse(next(15).voiced)
        val first = next(16)
        assertTrue(first.voiced)
        assertFalse(first.brightVoiced)
        assertTrue(next(17).brightVoiced)
    }

    @Test fun roomCalibrationResistsTransientsAndRejectsSustainedVoicingAndMutedInput() {
        fun sample(voiced: Int, level: Int): Float? {
            val room = RoomSample()
            repeat(50) { i ->
                assertFalse(room.complete)
                room.add(ShortArray(VoiceAnalyzer.HOP) { if (i < voiced) 6000 else level.toShort() },
                    if (i < voiced) high(i * 40L) else VoiceFrame())
            }
            assertTrue(room.complete)
            return room.result()
        }
        assertEquals(200 / 32768f, sample(3, 200)!!, .000001f)
        assertNull(sample(40, 200))
        assertNull(sample(0, 0))
        assertNull(sample(0, 8000))
    }

    @Test fun roomAndSpeechUseTheSameBand() {
        fun level(hz: Int) = voiceBandLevel(ShortArray(VoiceAnalyzer.HOP) {
            (12000 * kotlin.math.sin(2*Math.PI*hz*it/DspConstants.CAPTURE_SAMPLE_RATE_HZ)).toInt().toShort()
        })
        assertTrue(level(900) > 10 * level(60))
        assertTrue(level(900) > 4 * level(7000))
    }

    @Test fun vibrationIsOptInPerMetric() {
        val off = VoiceAlerts(NecklaceSettings())
        val bright = VoiceAlerts(both.copy(pitchAlerts = false))
        for (i in 0L..160L step 40L) {
            assertNull(off.next(high(i), i))
            assertEquals(if (i == 160L) Cue("brightness", "below") else null, bright.next(high(i), i))
        }
        assertNull(high(0).brightnessDirection(both.copy(brightnessAlerts = false)))
        assertNull(high(0).copy(pitchHz = 175f).pitchDirection(both))
    }

    @Test fun noCuesOnQuietUnclearOrStaleInput() {
        val silence = VoiceAlerts(both)
        val uncertain = VoiceAlerts(both)
        val noisy = VoiceAlerts(both)
        val stale = VoiceAlerts(both)
        for (i in 0L..800L step 40L) {
            val x = high(i)
            assertNull(silence.next(x.copy(pitchHz = 0f), i))
            assertNull(uncertain.next(x.copy(pitchConfidence = .4f), i))
            assertNull(noisy.next(x.copy(snrDb = 8f), i))
            assertNull(stale.next(x, i + 400))
            assertFalse(x.copy(pitchHz = 0f).brightVoiced)
            assertNull(x.copy(snrDb = Float.NaN).brightnessDirection(both))
        }
    }

    @Test fun unvoicedAndUncertainFramesBreakAPendingBrightnessCue() {
        for (gap in listOf(high(160).copy(pitchHz = 0f), high(160).copy(pitchConfidence = .4f),
            high(160).copy(brightnessConfidence = 0f), high(160).copy(snrDb = 4f))) {
            val gate = VoiceAlerts(both.copy(pitchAlerts = false))
            for (t in 0L..320L step 40L) assertNull(gate.next(if (t == 160L) gap else high(t), t))
            assertEquals(Cue("brightness", "below"), gate.next(high(360), 360))
        }
    }

    @Test fun requiresPersistentDirectionAndResetsOnGapOrDropout() {
        val gate = VoiceAlerts(both)
        for (t in listOf(0L, 40L, 80L, 400L, 440L)) assertNull(gate.next(high(t), t))
        assertNull(gate.next(high(480).copy(pitchHz = 100f), 480))
        assertNull(gate.next(high(520).copy(pitchHz = 0f), 520))
        for (t in 560L..680L step 40L) assertNull(gate.next(high(t), t))
        assertEquals(Cue("pitch", "above"), gate.next(high(720), 720))
        assertNull(gate.next(high(720), 720))
    }

    @Test fun pitchKeepsPriorityDuringCooldown() {
        val gate = VoiceAlerts(both)
        for (t in 0L..800L step 40L) {
            val expected = if (t == 160L || t == 760L) Cue("pitch", "above") else null
            assertEquals(expected, gate.next(high(t), t))
        }
        for (t in 840L..1040L step 40L) {
            val expected = if (t == 1040L) Cue("brightness", "below") else null
            assertEquals(expected, gate.next(high(t).copy(pitchHz = 170f), t))
        }
    }
}
