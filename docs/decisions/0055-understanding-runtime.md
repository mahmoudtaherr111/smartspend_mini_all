# 0055. Understanding is the recording engine

Status: accepted for implementation.

## Context

The two recording paths shared routes, tables and downstream calculations. A setting could send one request
through Rules while a follow-up was read by Understanding. Legacy code was also reached by receipt capture,
free-text bank purpose answers, action drafting and cache invalidation.

## Decision

Run Understanding for automated reading of submitted transactions on the shared server API. Keep the bank
message reader and image transcription responsible for their source evidence, and keep the ledger writer responsible
for accounting. Existing clients retain their wire contracts and can still choose a category explicitly.
Previously opened questions are re-read using Understanding. In-flight review proposals and historical rows remain valid.

Keep the previous classifier in development and QA as a comparison target. The API bundles do not import it or
perform work for its cache. Existing database values of `recording_engine` have no effect.

The parser cutover and automatic booking are independent release decisions. The review default and the acceptance
criteria for automatic booking in [0054](0054-recording-items-and-purpose.md) continue to apply. A reliability issue
can be mitigated with review-only mode or a rollback to a compatible server build. Delete the previous comparison
code only after the independent acceptance and pilot gates. Preserve historical classification logs across rollback.
