package com.smartspend.bank_capture

import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.json.JSONObject
import org.junit.jupiter.api.Test

/** What the server's `/config` makes the phone do with a message that comes now. */
class CaptureConfigTest {
    private fun config(vararg fields: Pair<String, Any>) = CaptureConfig.parse(
        JSONObject().put("batchMax", 20).put("consent", JSONObject().put("capture", false).put("aiReading", false))
            .apply { for ((name, value) in fields) put(name, value) },
    )

    @Test
    fun `messages are kept while the server is closed or waits for a yes to a new text`() {
        assertTrue(config("enabled" to false, "keep" to true).keep)
    }

    @Test
    fun `nothing is kept once the person said no, nor when the server does not say`() {
        assertFalse(config("enabled" to false, "keep" to false).keep)
        assertFalse(config("enabled" to true).keep)
    }

    @Test
    fun `the config kept on the phone reads back the same`() {
        val first = config("enabled" to false, "keep" to true)
        assertEquals(first.keep, CaptureConfig.parse(JSONObject(first.raw)).keep)
    }
}
