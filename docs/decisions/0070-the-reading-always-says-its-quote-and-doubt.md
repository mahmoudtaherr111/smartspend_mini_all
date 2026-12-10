# 0070. The reading always says its quote and its doubt

Status: accepted (owner, 2026-12-10). Amends [0052](0052-understanding-engine.md), point 8.

## Context

Decision 0052 asked for a reply where every field is required and has an explicit "nothing" value, so the same schema
holds for Gemini, OpenAI-style JSON Schema and Anthropic. Two changes moved away from that:

- The short reply (2026-11-13) left out any field with nothing to say and the quote of an event that is the whole
  sentence, since output tokens cost the most. The quote (`q`), the doubt (`db`) and the date (`d`) became optional.
- Explicit person fields (2026-11-21) made `p`, `pr` and `pl` required again, but the prompt's examples are rendered
  by `shortReply`, which still left them out. The prompt said "always present" and its examples showed the opposite.
  Gemini follows the schema; DeepSeek gets no schema (`json_object` only), so the examples are its contract.

The evaluation of 2026-12-07 (development set, Gemini 3.1 Flash-Lite, prompt 10) showed what the optional fields
cost. Fields that were required were written every time and read well (person 15/15). The optional ones were left out
where they were needed:

- `q` was missing in 9 of 10 readings with several events, and all 9 ended in a question (overlapping quotes).
- `db` was "none" in all 6 sentences labelled as doubtful, and 4 of them were saved wrong: 4 of the 7 unsafe saves.
- `d` was empty for «امبارح» and «يوم 5», and both ended in a question.

A probe on 2026-12-10, with the same ten sentences sent with `q` and `db` optional and then required, on Gemini 3.5 and
3.1 Flash-Lite, wrote every quote of a sentence with several events when required (0 of 3 before, 3 of 3 after, on
each model). It raised the doubt the rules name (an instalment purchase, an amount partly returned) but not one that
only meaning reveals (a place or a name that allows two purposes).

## Decision

1. `q` and `db` are required, like `p`, `pr` and `pl`. `q` is "*" when the sentence is this one event and nothing else
   (the parser reads it as the whole sentence), so a long sentence with one event costs two characters, not its length
   again. `db` is "none" when the model is sure. Other fields (`w`, `cm`, `i`, `wl`, `d`) are still left out when
   empty. `d` is not required yet: the guard already turns a missing date into a question, and it is measured first.
2. The prompt marks the required keys "(always)", and its examples carry every required key with its "nothing" value.
   A test holds the schema's required list, the keys marked "(always)" and the examples together.
3. Three examples are added: two doubts of meaning (rule 10, `db` "category") and money to a family member with no
   purpose beside the existing transfer to a non-relative (rule 4). None is a sentence of an evaluation set.
4. The prompt names the people list as it is sent (PEOPLE, not CONTACTS). Prompt 11, contract 4.

## Consequences

- On ten sentences of the locked set (every fifteenth case, chosen before the run, Gemini 3.5 Flash-Lite, same settings
  before and after): unsafe saves 1 of 7 before, 0 of 6 after; one sentence with two items saved instead of asked; a
  transfer to a named person with no purpose shown instead of saved. One clear sentence asked in one run of three after
  and one of four before: a number the model sometimes invents, not this change.
- Output tokens rose by about 13 a sentence (22%, the outlier above left out) and input by about 445 (5%), all of it in
  the static, cacheable part. At the published Flash-Lite rates that is about 6% more per uncached reading. A sentence
  that no longer ends in a question saves a whole second reading.
- A doubt that only meaning reveals is still often missed; that is a known issue of the expense-capture system.
