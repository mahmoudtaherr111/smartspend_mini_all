package com.smartspend.bank_capture

import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import org.junit.jupiter.api.Test

/** When waiting messages go, and that a run loses none of them. */
class SendPlanTest {
    private val minute = 60_000L

    /** Sends [queue] in runs until nothing waits, as the worker is scheduled again; returns how many runs it took. */
    private fun drain(queue: MutableList<Int>, dropped: MutableList<Int> = mutableListOf(), refuses: (List<Int>) -> Boolean = { false }): Int {
        var runs = 0
        do {
            val end = SendPlan.run(
                batchMax = 20,
                next = { queue.take(it) },
                send = { batch ->
                    if (refuses(batch)) SendPlan.Answer.REFUSED else SendPlan.Answer.TAKEN.also { queue.removeAll(batch) }
                },
                drop = { queue.remove(it); dropped.add(it) },
            )
            runs++
        } while (end == SendPlan.End.MORE && runs < 100)
        return runs
    }

    @Test
    fun `a backlog of 250 goes out run after run, with no more than a minute's batches in each`() {
        val queue = (1..250).toMutableList()
        assertEquals(3, drain(queue))
        assertTrue(queue.isEmpty())
    }

    @Test
    fun `an exact run's worth leaves nothing to schedule`() {
        val queue = (1..100).toMutableList()
        assertEquals(1, drain(queue))
        assertTrue(queue.isEmpty())
    }

    @Test
    fun `a refused batch costs only the message the server refuses alone`() {
        val queue = (1..7).toMutableList()
        val dropped = mutableListOf<Int>()
        drain(queue, dropped) { 4 in it }
        assertTrue(queue.isEmpty())
        assertEquals(listOf(4), dropped)
    }

    @Test
    fun `a run stops where the server or a change of account stops it`() {
        var sent = 0
        assertEquals(SendPlan.End.STOPPED, SendPlan.run(20, { listOf(1) }, { sent++; SendPlan.Answer.STOP }, {}))
        assertEquals(1, sent)
        assertEquals(SendPlan.End.STOPPED, SendPlan.run<Int>(20, { null }, { SendPlan.Answer.TAKEN }, {}))
    }

    @Test
    fun `after eight failures, opening the app sends at once and so does a new message`() {
        assertTrue(SendPlan.goesNow(attempts = 8, waitLeftMs = 64 * minute, opened = true))
        assertTrue(SendPlan.goesNow(attempts = 8, waitLeftMs = 64 * minute, opened = false))
        assertTrue(SendPlan.goesNow(attempts = 1, waitLeftMs = 20_000, opened = true))
        // A try that is about to come, or a send that has not failed, is left alone.
        assertFalse(SendPlan.goesNow(attempts = 1, waitLeftMs = 20_000, opened = false))
        assertFalse(SendPlan.goesNow(attempts = 0, waitLeftMs = 64 * minute, opened = true))
    }

    @Test
    fun `waits as long as the server says, a day at most`() {
        assertEquals(15, SendPlan.waitSeconds("15"))
        assertEquals(1, SendPlan.waitSeconds("0"))
        assertEquals(86_400, SendPlan.waitSeconds("999999"))
        assertNull(SendPlan.waitSeconds("Fri, 25 Dec 2026 10:00:00 GMT"))
        assertNull(SendPlan.waitSeconds(null))
    }

    @Test
    fun `an SMS has one time, captured as it arrives or read from the inbox later`() {
        val sent = 1_000_000_000_000L
        val live = Sighting.smsMoment(sentMs = sent, receivedMs = sent + 4_000)
        // The phone was off for three hours: the inbox keeps the late arrival beside the network's time.
        assertEquals(live, Sighting.smsMoment(sentMs = sent, receivedMs = sent + 3 * 60 * minute))
        // No network time, or one that cannot be right: when it arrived.
        assertEquals(sent, Sighting.smsMoment(sentMs = 0, receivedMs = sent))
        assertEquals(sent, Sighting.smsMoment(sentMs = sent + 2 * 60 * minute, receivedMs = sent))
        assertEquals(sent, Sighting.smsMoment(sentMs = sent - 40L * 24 * 60 * minute, receivedMs = sent))
    }
}
