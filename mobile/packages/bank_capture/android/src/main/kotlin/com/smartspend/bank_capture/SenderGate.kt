package com.smartspend.bank_capture

/** What the phone does with a message because of who sent it. */
enum class SenderVerdict {
    /** A bank or wallet the catalog lists, or a sender the person picked. */
    SEND,

    /** Nobody the phone knows, and not plainly a person: kept on the phone until the person says. */
    ASK,

    /** A person, or a sender the person said no to: not kept at all. */
    DROP,
}

/**
 * Who may leave the phone (messages only; a bank's own app is chosen by its package). Decided here, before anything is
 * sent: a person's number, an e-mail address or a name in Arabic letters is a contact, and a name in Latin letters is a
 * bank only when the catalog knows it or the person says so. Compared as the server compares (`sourceForSender`,
 * `isPersonalSender` in api/lib/capture): no case, spaces, signs or invisible direction marks.
 *
 * Pure Kotlin: `src/test` runs the cases of `contracts/capture-fixtures/phone-senders.json`, which the server's tests
 * read too.
 */
class SenderGate(known: Collection<String>, picked: Collection<String>, refused: Collection<String>) {
    private val known = known.map(::key).filter { it.length >= 2 }.toSet()
    private val picked = picked.map(::key).toSet()
    private val refused = refused.map(::key).toSet()

    fun judge(sender: String?): SenderVerdict {
        val shown = clean(sender.orEmpty())
        val key = key(shown)
        return when {
            key.isEmpty() || isPerson(shown) -> SenderVerdict.DROP
            key in refused -> SenderVerdict.DROP
            key in known || key in picked -> SenderVerdict.SEND
            else -> SenderVerdict.ASK
        }
    }

    companion object {
        private const val PHONE_DIGITS = 8
        private const val ASK_AGAIN_MS = 7L * 24 * 3600 * 1000

        /**
         * Whether a held message is worth a notification about its sender: the first one, and one a week later while the
         * person has not said, since held messages are too old to send after 30 days.
         */
        fun asksNow(askedAt: Long?, now: Long): Boolean = askedAt == null || now - askedAt >= ASK_AGAIN_MS

        /** The name as a person reads it: ASCII digits, without the direction marks an Arabic phone wraps it in. */
        fun clean(sender: String): String =
            CaptureGate.asciiDigits(sender).filter { Character.getType(it) != Character.FORMAT.toInt() }.trim()

        /** What two spellings of one sender share ("VF-Cash", "vf cash"). */
        fun key(sender: String): String = clean(sender).lowercase().filter { it.isLetterOrDigit() }

        fun isPerson(sender: String): Boolean {
            val shown = clean(sender)
            if (shown.contains('@')) return true
            if (shown.any { it in '\u0600'..'\u06FF' && it.isLetter() }) return true
            return shown.none { it.isLetter() } && shown.count { it.isDigit() } >= PHONE_DIGITS
        }
    }
}
