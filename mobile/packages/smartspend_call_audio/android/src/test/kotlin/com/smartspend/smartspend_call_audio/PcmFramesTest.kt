package com.smartspend.smartspend_call_audio

import android.media.AudioDeviceInfo
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.junit.jupiter.api.Test

/** The pure parts of the Android engine: framing, sample alignment, the playback cushion and route mapping. */
class PcmFramesTest {
    @Test
    fun `a frame is 20 ms of 16 kHz mono 16-bit sound`() {
        assertEquals(320, PcmFormat.FRAME_SAMPLES)
        assertEquals(640, PcmFormat.FRAME_BYTES)
        assertEquals(20, PcmFormat.millis(640, PcmFormat.INPUT_RATE))
        assertEquals(960, PcmFormat.bytesFor(20, PcmFormat.OUTPUT_RATE))
    }

    @Test
    fun `the slicer returns whole frames however the reads fall`() {
        val slicer = FrameSlicer(frameBytes = 4)
        val frames = mutableListOf<List<Byte>>()
        slicer.push(byteArrayOf(1, 2, 3)) { frames.add(it.toList()) }
        assertTrue(frames.isEmpty())
        assertEquals(3, slicer.pending)
        slicer.push(byteArrayOf(4, 5, 6, 7, 8, 9)) { frames.add(it.toList()) }
        assertEquals(listOf(listOf<Byte>(1, 2, 3, 4), listOf<Byte>(5, 6, 7, 8)), frames)
        assertEquals(1, slicer.pending)
    }

    @Test
    fun `the slicer hands out copies, not the buffer it keeps filling`() {
        val slicer = FrameSlicer(frameBytes = 2)
        val frames = mutableListOf<ByteArray>()
        slicer.push(byteArrayOf(1, 2, 3, 4)) { frames.add(it) }
        assertContentEquals(byteArrayOf(1, 2), frames[0])
        assertContentEquals(byteArrayOf(3, 4), frames[1])
    }

    @Test
    fun `reset forgets a half frame`() {
        val slicer = FrameSlicer(frameBytes = 4)
        slicer.push(byteArrayOf(1, 2)) {}
        slicer.reset()
        assertEquals(0, slicer.pending)
    }

    @Test
    fun `the aligner keeps an odd byte for the next chunk`() {
        val aligner = SampleAligner()
        assertContentEquals(byteArrayOf(1, 2), aligner.align(byteArrayOf(1, 2, 3)))
        assertContentEquals(byteArrayOf(3, 4, 5, 6), aligner.align(byteArrayOf(4, 5, 6)))
    }

    @Test
    fun `a single byte alone waits and an empty chunk changes nothing`() {
        val aligner = SampleAligner()
        assertContentEquals(ByteArray(0), aligner.align(byteArrayOf(9)))
        assertContentEquals(ByteArray(0), aligner.align(ByteArray(0)))
        assertContentEquals(byteArrayOf(9, 8), aligner.align(byteArrayOf(8)))
    }

    @Test
    fun `reset drops the held byte`() {
        val aligner = SampleAligner()
        aligner.align(byteArrayOf(1))
        aligner.reset()
        assertContentEquals(byteArrayOf(2, 3), aligner.align(byteArrayOf(2, 3)))
    }

    @Test
    fun `playing starts when the cushion is full`() {
        val gate = CushionGate(cushionBytes = 100, maxWaitMillis = 150)
        assertFalse(gate.onData(60, nowMillis = 0))
        assertFalse(gate.started)
        assertTrue(gate.onData(60, nowMillis = 10))
        assertTrue(gate.started)
        assertFalse(gate.onData(60, nowMillis = 20))
    }

    @Test
    fun `a short answer starts after the wait instead of never`() {
        val gate = CushionGate(cushionBytes = 10_000, maxWaitMillis = 150)
        assertFalse(gate.onIdle(nowMillis = 1_000))
        assertFalse(gate.onData(200, nowMillis = 1_000))
        assertFalse(gate.onIdle(nowMillis = 1_100))
        assertTrue(gate.onIdle(nowMillis = 1_150))
        assertFalse(gate.onIdle(nowMillis = 1_300))
    }

    @Test
    fun `reset readies the gate for the next answer`() {
        val gate = CushionGate(cushionBytes = 50, maxWaitMillis = 150)
        assertTrue(gate.onData(50, nowMillis = 0))
        gate.reset()
        assertFalse(gate.started)
        assertTrue(gate.onData(50, nowMillis = 500))
    }

    @Test
    fun `devices map to the four routes and the rest to none`() {
        assertEquals(CallAudioRoute.SPEAKER, RouteMapping.routeOf(AudioDeviceInfo.TYPE_BUILTIN_SPEAKER))
        assertEquals(CallAudioRoute.EARPIECE, RouteMapping.routeOf(AudioDeviceInfo.TYPE_BUILTIN_EARPIECE))
        assertEquals(CallAudioRoute.BLUETOOTH, RouteMapping.routeOf(AudioDeviceInfo.TYPE_BLUETOOTH_SCO))
        assertEquals(CallAudioRoute.WIRED, RouteMapping.routeOf(AudioDeviceInfo.TYPE_WIRED_HEADSET))
        assertEquals(CallAudioRoute.WIRED, RouteMapping.routeOf(AudioDeviceInfo.TYPE_USB_HEADSET))
        assertNull(RouteMapping.routeOf(AudioDeviceInfo.TYPE_HDMI))
    }

    @Test
    fun `the loudspeaker is always offered and the order is fixed`() {
        assertEquals(listOf(CallAudioRoute.SPEAKER), RouteMapping.available(emptyList()))
        assertEquals(
            listOf(CallAudioRoute.SPEAKER, CallAudioRoute.EARPIECE, CallAudioRoute.BLUETOOTH),
            RouteMapping.available(
                listOf(AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BUILTIN_EARPIECE),
            ),
        )
    }
}
