package com.smartspend.bank_capture

/** When waiting messages go, and how one run of sends ends. Pure Kotlin, for the tests. */
internal object SendPlan {
    /** A failed send that tries again within this is left to it. */
    private const val SHORT_WAIT_MS = 2L * 60_000
    private const val DAY_S = 24L * 3600

    /** The server takes six batches a minute from one phone: a run sends five, and the next one goes a minute later. */
    const val BATCHES = 5
    const val NEXT_RUN_S = 60L

    /**
     * Whether a send waiting to try again after a failure gives its place to a new one: always when the person opened
     * the app, and for a new message when the wait left is long. [attempts] is how many times it already ran.
     */
    fun goesNow(attempts: Int, waitLeftMs: Long, opened: Boolean): Boolean = attempts > 0 && (opened || waitLeftMs > SHORT_WAIT_MS)

    /** The seconds a `Retry-After` header asks to wait, a day at most; null when it says none. */
    fun waitSeconds(retryAfter: String?): Long? = retryAfter?.trim()?.toLongOrNull()?.takeIf { it >= 0 }?.coerceIn(1, DAY_S)

    /** What the server did with one batch. */
    enum class Answer {
        /** Each message has its result. */
        TAKEN,

        /** The batch as a whole is not acceptable. */
        REFUSED,

        /** Nothing more goes in this run. */
        STOP,
    }

    enum class End { EMPTY, MORE, STOPPED }

    /**
     * One run: batches of what [next] gives, at most [BATCHES] of them. After a refused batch the messages go one by
     * one, so the only one ever dropped is the one the server refuses alone. [next] returns null when the run must stop.
     */
    fun <T> run(batchMax: Int, next: (Int) -> List<T>?, send: (List<T>) -> Answer, drop: (T) -> Unit): End {
        var size = batchMax
        repeat(BATCHES) {
            val batch = next(size) ?: return End.STOPPED
            if (batch.isEmpty()) return End.EMPTY
            when (send(batch)) {
                Answer.TAKEN -> Unit
                Answer.STOP -> return End.STOPPED
                Answer.REFUSED -> if (batch.size == 1) drop(batch.single()) else size = 1
            }
        }
        val left = next(1) ?: return End.STOPPED
        return if (left.isEmpty()) End.EMPTY else End.MORE
    }
}
