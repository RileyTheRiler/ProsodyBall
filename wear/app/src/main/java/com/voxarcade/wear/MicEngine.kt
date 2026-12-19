package com.voxarcade.wear

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.SystemClock
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

internal enum class MicStatus { IDLE, STARTING, ACTIVE, FAILED }
internal enum class RoomStatus { IDLE, SAMPLING, RETRY }

/**
 * Foreground microphone only. Publish complete snapshots so the pitch from one
 * frame can never authorize a vibration for brightness from a different frame.
 */
internal class MicEngine {
    private val _status = MutableStateFlow(MicStatus.IDLE)
    val status: StateFlow<MicStatus> = _status
    private val _room = MutableStateFlow(RoomStatus.IDLE)
    val room: StateFlow<RoomStatus> = _room
    private val _frames = MutableStateFlow(VoiceFrame())
    val frames: StateFlow<VoiceFrame> = _frames
    private val _calibratedFloor = MutableStateFlow(0f)
    val calibratedFloor: StateFlow<Float> = _calibratedFloor

    @Volatile private var worker: Thread? = null
    @Volatile private var method = BrightnessMethod.LPC
    @Volatile private var noiseFloor = 0f

    fun setBrightnessMethod(m: BrightnessMethod) { method = m }
    fun setNoiseFloor(v: Float) { noiseFloor = v.takeIf { it in 0f..0.2f } ?: 0f }

    @Synchronized
    fun startCalibration() {
        if (_status.value != MicStatus.ACTIVE) return
        _room.value = RoomStatus.SAMPLING
        _frames.value = VoiceFrame()
    }

    @Synchronized
    fun start() {
        if (worker != null) return
        _status.value = MicStatus.STARTING
        val job = Thread({ capture() }, "VoxMic")
        job.isDaemon = true
        worker = job
        job.start()
    }

    /** Only the current session can publish, including after a quick stop and restart. */
    @SuppressLint("MissingPermission")
    private fun capture() {
        val owner = Thread.currentThread()
        val rate = DspConstants.CAPTURE_SAMPLE_RATE_HZ
        val channel = AudioFormat.CHANNEL_IN_MONO
        val encoding = AudioFormat.ENCODING_PCM_16BIT
        var recorder: AudioRecord? = null
        try {
            val minimum = AudioRecord.getMinBufferSize(rate, channel, encoding)
            if (minimum <= 0 || worker !== owner) return
            recorder = AudioRecord(MediaRecorder.AudioSource.MIC, rate, channel, encoding,
                maxOf(minimum, 4 * VoiceAnalyzer.HOP * 2))
            if (recorder.state != AudioRecord.STATE_INITIALIZED || worker !== owner) return
            recorder.startRecording()
            if (recorder.recordingState != AudioRecord.RECORDSTATE_RECORDING) return
            synchronized(this) {
                if (worker !== owner) return
                _status.value = MicStatus.ACTIVE
            }

            val analyzer = VoiceAnalyzer()
            val block = ShortArray(VoiceAnalyzer.HOP)
            var sample: RoomSample? = null
            var bandFloor: Float? = null
            while (worker === owner) {
                // Device buffer capacity and the analysis hop are independent.
                // Keep short reads and never spin if Android invalidates the input.
                var filled = 0
                while (filled < block.size && worker === owner) {
                    val n = recorder.read(block, filled, block.size - filled)
                    if (n <= 0) return
                    filled += n
                }
                if (worker !== owner) return
                val now = SystemClock.elapsedRealtime()
                val sampling = _room.value == RoomStatus.SAMPLING
                if (sampling && sample == null) {
                    analyzer.reset()
                    sample = RoomSample()
                }
                val reading = analyzer.accept(block, now, if (sampling) 0f else noiseFloor, method, if (sampling) null else bandFloor)
                synchronized(this) {
                    if (worker !== owner) return
                    val roomSample = sample
                    if (roomSample != null) {
                        roomSample.add(block, reading)
                        if (roomSample.complete) {
                            val floor = roomSample.result()
                            if (floor != null) {
                                bandFloor = roomSample.bandResult()
                                noiseFloor = floor
                                _calibratedFloor.value = floor
                            }
                            _room.value = if (floor == null) RoomStatus.RETRY else RoomStatus.IDLE
                            analyzer.reset()
                            sample = null
                        }
                    } else if (_room.value != RoomStatus.SAMPLING) {
                        _frames.value = reading
                    }
                }
            }
        } catch (_: RuntimeException) {
            // Permission changes and audio-route failures surface as retryable UI state.
        } finally {
            try { recorder?.stop() } catch (_: RuntimeException) {}
            recorder?.release()
            synchronized(this) {
                if (worker === owner) {
                    worker = null
                    clear(MicStatus.FAILED)
                }
            }
        }
    }

    fun stop() {
        val old = synchronized(this) {
            val active = worker
            worker = null
            clear(MicStatus.IDLE)
            active
        }
        // A normal read completes within 40 ms. Never wait indefinitely for a driver.
        try { old?.join(160) } catch (_: InterruptedException) { Thread.currentThread().interrupt() }
    }

    private fun clear(status: MicStatus) {
        _frames.value = VoiceFrame()
        _room.value = RoomStatus.IDLE
        _status.value = status
    }
}
