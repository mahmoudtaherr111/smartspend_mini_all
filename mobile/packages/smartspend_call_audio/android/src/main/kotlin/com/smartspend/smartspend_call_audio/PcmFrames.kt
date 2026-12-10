package com.smartspend.smartspend_call_audio

/** The two audio formats of the call (contracts/voice-protocol.ts): 16-bit little endian mono PCM both ways. */
object PcmFormat {
    const val INPUT_RATE = 16_000
    const val OUTPUT_RATE = 24_000
    const val FRAME_MILLIS = 20
    const val FRAME_SAMPLES = INPUT_RATE * FRAME_MILLIS / 1000
    const val FRAME_BYTES = FRAME_SAMPLES * 2

    /** How long [bytes] of 16-bit mono PCM last at [rate]. */
    fun millis(bytes: Long, rate: Int): Long = bytes * 1000 / (rate * 2L)

    /** How many bytes of 16-bit mono PCM last [millis] at [rate], a whole number of samples. */
    fun bytesFor(millis: Int, rate: Int): Int = rate * millis / 1000 * 2
}

/** Cuts a stream of PCM bytes, however the reads fall, into frames of exactly [frameBytes]. */
class FrameSlicer(private val frameBytes: Int = PcmFormat.FRAME_BYTES) {
    private val buffer = ByteArray(frameBytes)
    private var size = 0

    /** Bytes waiting for the rest of their frame. */
    val pending: Int get() = size

    fun push(data: ByteArray, length: Int = data.size, onFrame: (ByteArray) -> Unit) {
        var offset = 0
        while (offset < length) {
            val take = minOf(frameBytes - size, length - offset)
            System.arraycopy(data, offset, buffer, size, take)
            size += take
            offset += take
            if (size == frameBytes) {
                onFrame(buffer.copyOf())
                size = 0
            }
        }
    }

    fun reset() {
        size = 0
    }
}

/**
 * The server may cut the assistant's voice anywhere, even between the two bytes of one sample. This keeps the odd
 * byte until the next chunk so the speaker never gets a half sample, which would turn everything after it to noise.
 */
class SampleAligner {
    private var carry: Byte? = null

    /** The whole samples of [data] (with the byte kept from before in front); possibly empty. */
    fun align(data: ByteArray): ByteArray {
        val held = carry
        carry = null
        val total = data.size + if (held != null) 1 else 0
        val whole = total - total % 2
        if (whole == 0) {
            if (held != null || data.isNotEmpty()) carry = held ?: data[0]
            return ByteArray(0)
        }
        val out = ByteArray(whole)
        var at = 0
        if (held != null) out[at++] = held
        val fromData = whole - at
        System.arraycopy(data, 0, out, at, fromData)
        if (fromData < data.size) carry = data[fromData]
        return out
    }

    fun reset() {
        carry = null
    }
}

/**
 * When playing starts: once [cushionBytes] of speech are queued, or [maxWaitMillis] after the first byte when the
 * answer is shorter than the cushion (a quick «أيوه» must not wait for audio that never comes).
 */
class CushionGate(private val cushionBytes: Int, private val maxWaitMillis: Long) {
    private var buffered = 0L
    private var firstAt = 0L

    var started = false
        private set

    /** Bytes were queued at [nowMillis]; true when playing must start now. */
    fun onData(bytes: Int, nowMillis: Long): Boolean {
        if (started) return false
        if (buffered == 0L) firstAt = nowMillis
        buffered += bytes
        return startIf(buffered >= cushionBytes)
    }

    /** Nothing new arrived at [nowMillis]; true when waiting any longer would only delay what is already queued. */
    fun onIdle(nowMillis: Long): Boolean {
        if (started || buffered == 0L) return false
        return startIf(nowMillis - firstAt >= maxWaitMillis)
    }

    fun reset() {
        buffered = 0
        firstAt = 0
        started = false
    }

    private fun startIf(condition: Boolean): Boolean {
        if (condition) started = true
        return condition
    }
}
