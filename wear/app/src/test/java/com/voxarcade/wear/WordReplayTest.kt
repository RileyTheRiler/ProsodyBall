package com.voxarcade.wear

import java.io.DataInputStream
import java.io.File
import kotlin.math.abs
import kotlin.math.sqrt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Optional local test. Prepare the original PCM with tools/prepare-hillenbrand-audio.py --wear. */
class WordReplayTest {
    @Test fun pitchOnIsolatedWords() {
        val source = System.getenv("VOX_WEAR_REPLAY")
        assumeTrue("Set VOX_WEAR_REPLAY to the local wear-replay.bin path", !source.isNullOrBlank())
        val rate = DspConstants.CAPTURE_SAMPLE_RATE_HZ
        val delay = rate * 14 / 1000 // Nominal YIN window center
        val detector = PitchDetector()
        val analyzer = VoiceAnalyzer()
        val block = ShortArray(VoiceAnalyzer.HOP)
        val quiet = ShortArray(block.size)
        var clock = 0L
        fun send(data: ShortArray): VoiceFrame {
            clock += block.size * 1000 / rate
            return analyzer.accept(data, clock, 0f, BrightnessMethod.LPC)
        }
        val centered = mutableListOf<Double>()
        val streamed = mutableListOf<Double>()
        DataInputStream(File(requireNotNull(source)).inputStream().buffered()).use { input ->
            val count = input.readInt()
            assertEquals(1200, count)
            repeat(count) {
                val target = input.readDouble()
                val center = input.readInt()
                val length = input.readInt()
                require(length in 1024..(rate * 5) && target in 40.0..700.0)
                require(center + delay in 1024..length)
                val pcm = ShortArray(length) { input.readShort() }

                val frame = FloatArray(1024) { pcm[center + delay - 1024 + it] / 32768f }
                val rms = sqrt(frame.sumOf { it.toDouble() * it } / frame.size).toFloat()
                detector.reset()
                val hz = detector.detect(frame, rms)
                if (hz > 0f && detector.confidence > DspConstants.UPDATE_CONF_GATE.toFloat()) {
                    centered.add(abs(hz / target - 1))
                }

                // Choose the nearest scheduled hop independently of its result.
                // An unvoiced hop counts as a miss, even with voiced neighbors.
                var nearest = Int.MAX_VALUE
                var estimate = 0f
                for (end in block.size..length step block.size) {
                    pcm.copyInto(block, 0, end - block.size, end)
                    val reading = send(block)
                    val gap = abs(end - delay - center)
                    if (gap < nearest) {
                        nearest = gap
                        estimate = if (reading.voiced) reading.pitchHz else 0f
                    }
                }
                if (estimate > 0) streamed.add(abs(estimate / target - 1))
                repeat(4) { send(quiet) }
            }
            assertEquals(-1, input.read())
        }
        fun report(label: String, errors: List<Double>, minimum: Int) {
            val accurate = errors.count { it <= .05 }
            println("$label within 5% = $accurate / 1200, emitted = ${errors.size}, errors over 20% = ${errors.count { it > .20 }}")
            assertTrue("$label within 5% was $accurate", accurate >= minimum)
        }
        report("Centered", centered, 1140)
        report("Streaming", streamed, 1100)
    }
}
