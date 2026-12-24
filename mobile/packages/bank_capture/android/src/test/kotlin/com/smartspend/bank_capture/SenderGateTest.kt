package com.smartspend.bank_capture

import java.io.File
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import org.json.JSONArray
import org.json.JSONObject
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory

/** Whose messages leave the phone (contracts/capture-fixtures/phone-senders.json), and when two sightings are one. */
class SenderGateTest {
    private val fixture: JSONObject by lazy {
        val file = generateSequence(File("").absoluteFile) { it.parentFile }
            .map { File(it, "contracts/capture-fixtures/phone-senders.json") }
            .first { it.exists() }
        JSONObject(file.readText())
    }

    private fun words(list: JSONArray): List<String> = (0 until list.length()).map { list.getString(it) }

    @TestFactory
    fun `sends banks and picked senders, asks about strangers, drops people`(): List<DynamicTest> {
        val gate = SenderGate(words(fixture.getJSONArray("known")), words(fixture.getJSONArray("picked")), words(fixture.getJSONArray("refused")))
        val cases = fixture.getJSONArray("cases")
        return (0 until cases.length()).map { index ->
            val case = cases.getJSONObject(index)
            DynamicTest.dynamicTest("'${case.getString("sender")}'") {
                assertEquals(case.getString("verdict"), gate.judge(case.getString("sender")).name.lowercase())
            }
        }
    }

    @Test
    fun `asks about a stranger at its first message, and again a week later while nobody answered`() {
        val week = 7L * 24 * 3600 * 1000
        assertEquals(true, SenderGate.asksNow(askedAt = null, now = week))
        assertEquals(false, SenderGate.asksNow(askedAt = week, now = 2 * week - 1))
        assertEquals(true, SenderGate.asksNow(askedAt = week, now = 2 * week))
    }

    @Test
    fun `a notification posted again is one message, and a second payment in the same words is another`() {
        val first = Sighting.identity("0|bank|7|null|10", "تم خصم 250 جنيه", 1_000)
        assertEquals(first, Sighting.identity("0|bank|7|null|10", "تم خصم 250 جنيه", 1_000))
        assertNotEquals(first, Sighting.identity("0|bank|7|null|10", "تم خصم 250 جنيه", 61_000))
    }

    @Test
    fun `the moment is the notification's own, else when the system got it`() {
        assertEquals(5_000, Sighting.moment(whenMs = 5_000, postTime = 90_000))
        assertEquals(90_000, Sighting.moment(whenMs = 0, postTime = 90_000))
        // An app that dates its notification in the future or long ago does not date the payment.
        assertEquals(90_000, Sighting.moment(whenMs = 90_000 + 3_600_000, postTime = 90_000))
        assertEquals(900_000_000, Sighting.moment(whenMs = 5, postTime = 900_000_000))
    }

    @Test
    fun `sweeps what came while the phone slept, not what was there before capture or long ago`() {
        val now = 100L * 24 * 3600 * 1000
        assertEquals(true, Sighting.isDue(moment = now - 3_600_000, connectedAt = now - 86_400_000, now = now))
        assertEquals(false, Sighting.isDue(moment = now - 90_000_000, connectedAt = now - 86_400_000, now = now))
        assertEquals(false, Sighting.isDue(moment = now - 31L * 24 * 3600 * 1000, connectedAt = 0, now = now))
    }
}
