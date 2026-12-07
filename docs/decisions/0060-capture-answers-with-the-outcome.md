# 0060. A message sent alone is answered with what became of it

Status: accepted.

## Context

Since [0049](0049-one-capture-path-model-decides.md) the server answers every new bank message `queued` and reads it
later, in a worker. Android asks for the result afterwards (`GET /api/capture/v1/notices`); the iPhone cannot. Its
Shortcuts automation runs the App Intent once, and the intent can only say what it hears in that one answer, so for
every message it said «تم إرسال الرسالة إلى SmartSpend AI بنجاح.», whether the message was recorded, waiting for the
person, not a payment, or stuck. A message held for 40 minutes on a test server looked the same as one recorded.

Two more things made the waiting worse. A job put back for a reason that was not the model's (the ledger upgrade, the
admin's switch, a budget, a busy route) used up one of its attempts, so a later bad reply could end it early. And the
app showed every unfinished job as "reading" and every failed one as "waiting for data", with no way to tell them apart.

## Decision

1. A batch of one signal that is not an import of past days is read before the answer: the route claims that
   signal's job with the worker's own lease (`readSignalNow`) and waits up to `CAPTURE_INLINE_READ_MS` (8 seconds).
   The answer then carries the result, its notice and `outcome`. A notice returned this way is marked delivered, so
   the notices route does not show it twice. Past the deadline the reading goes on under its lease and the answer says
   `reading`; the notice is fetched later as before. Batches of several signals keep the worker.
2. One vocabulary for where a message stands (`CaptureOutcome` in `contracts/capture-intake.ts`, computed by
   `captureJobOutcome`): recorded, review, held, reading, delayed with its reason, failed, nothing. The phone's
   answer and the app's activity list use it. It is added beside `result`, which older builds keep reading.
3. A wait that is not the model's doing gives back the attempt its claim counted. Only real tries count toward
   giving up.
4. The person looking at their messages (`capture.activity`, or a phone fetching notices) brings their waiting jobs
   forward, at most once a minute per person (`nudgeCaptureJobs`). This is request-driven work, not a new job.
5. Two runs of the iPhone's automations on one SMS (channel `shortcut`, the same words from the same phone within two
   minutes) are one message: the second is answered with the first's result, reason `same_message`.

## Consequences

The iPhone can tell the person the real result in most cases (the stub-model tests answer in milliseconds; a real
model usually answers in one or two seconds). A request with one signal can take up to eight seconds; the phones wait
fifteen. The inline read adds no model call: it is the same call the worker would have made, earlier. A genuine
second payment with exactly the same words within two minutes from an iPhone automation would be dropped as a repeat;
bank messages usually carry a time, a balance or a reference that differ, and the window is kept short for this reason.
