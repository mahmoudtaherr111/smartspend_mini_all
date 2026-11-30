# 0059. Prompt caching at every provider, once a prompt is busy

Status: accepted.

## Context

The recording reader sends about 9,000 tokens of fixed instructions with every sentence. Each provider can bill a
repeated prefix at a fraction of its input price, but each does it differently, and the admin can route
classification to Gemini, Claude, OpenAI, DeepSeek or another compatible host. Relying on each provider's own
caching left most of the prefix at full price: in a live run Gemini served 4% of the input from its cache, and
DeepSeek's cache hits were not read at all, so the ledger priced them as fresh input.

## Decision

A request marks its system prompt as cacheable (`LlmRequest.promptCache`), and each adapter asks its provider in that
provider's own way: an explicit context cache on Gemini, `cache_control` on Claude's system block, explicit mode with
a breakpoint after the system message on OpenAI GPT-5.6 and later, a stable `prompt_cache_key` on older OpenAI models,
and nothing on other hosts, whose own caching is read from their usage fields.

A cache that costs something to keep (Gemini's storage by the hour) or to write (Claude and GPT-5.6+, 1.25x input) is
used only once the prompt had `understanding_prompt_cache_min_per_hour` calls in the last hour, counted per key, model
and prompt in Redis so every server agrees. Below that, a cache would cost more than it saves. The admin turns the
whole thing off with `understanding_prompt_cache`.

The ledger prices cache writes at 1.25x input next to cached reads, so the recorded cost follows what the provider
bills. A cache that cannot be had (a free-tier Gemini key, a model that refuses the fields, a cache Gemini already
deleted) never fails the call: it is sent again with the prompt itself.

## Consequences

The prompt's shape is fixed by this: everything that is the same on every call goes in the system prompt, everything
about the person and the sentence after it. A change that puts per-request text into the system prompt silently turns
the caching off. The storage of a Gemini cache is not in the ledger (`docs/systems/ai-platform.md`, known issues).
