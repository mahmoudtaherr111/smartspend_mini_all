# 0091. The chat's suggested questions come from the person's records, and code answers them

Status: accepted (owner, 2026-12-22). Builds on [0077](0077-one-assistant-for-chat-and-whatsapp.md) and
[0088](0088-the-interface-language-is-the-whole-language.md); changes what 0088 says about WhatsApp.

## Context

The first thing someone does in the chat is tap a suggested question. There were seven, the same for everyone («ملخص
الشهر», «أعلى الفئات», «أهداف الادخار»…): titles of cards, not questions anyone comes to ask, and shown to an account with
nothing recorded too. The answers came from the small chat model. Measured on 2026-12-22 on a real account, they took
3 to 11 seconds, misspelled words, said «صرفت 0 جنيه» for days nobody recorded, and brought up the same alert in
every answer. The owner asked for a professional first impression, an ideal answer to each suggestion, English for an
app in English, and a chat that answers any question however it is worded, in the app and on WhatsApp.

## Decision

1. **Four questions, chosen for the person** from a catalog of eighteen (`api/services/agent/starters/catalog.ts`):
   one about where they stand, one thing noticed in their records, one plan, and the next best. Each has a condition
   on the records and a score, so a question is shown only when it has a good answer. A new account gets the basics.
   One used today gives its place to another.
2. **Code writes the whole answer** of a suggested question (`api/services/agent/starters/answers/`), with no model
   step: the verdict first, what it means, one next step, at most four figures, and a card. It is instant, costs
   nothing and is never misspelled. Its figures enter the fact ledger, so the model takes over from the next words.
3. **The same question in other words gets the same answer** (`api/services/agent/starters/ways.ts`). A message matches
   only when all of it is a known way of asking: a word left over (a day, a shop, a person) sends it to the model.
4. **The model gets a tool for any question about the entries**, `explore_entries`: the biggest, how many times, the
   average, a weekday, an amount range, by shop, week or month, or since recording began. `money_query` keeps the
   totals, comparisons, balances and budgets.
5. **Next questions follow the answer**: at most two near what was read, never one twice in a conversation, none under
   an answer that read nothing. On WhatsApp they are reply buttons that send the question.
6. **An alert is told once in three days**, not under every answer.
7. **WhatsApp follows the app's language**: our own words there (the welcome, limits, buttons) are in the language last
   used in the app. An answer is still in the language of the message, and an English sentence is answered in English
   from an Arabic app too; Franco stays Arabic.

## Alternatives

- Better instructions for the small model: tried first; the figures were right, the wording and the wait were not.
- A bigger model for the first answers: slower and paid, for eighteen answers that can be written once and checked.
- Matching a question by meaning with a model or embeddings: a near question («فلوسي راحت فين امبارح؟») would get the
  month's answer. A closed list misses some wordings, and those still get the model's answer.

## Consequences

- Adding a suggestion means writing its words, condition and answer in both languages; the tests fail when a case has
  no answer, more than four figures, a figure the ledger lacks, or a card with Arabic left in English.
- `explore_entries` adds about 1,250 characters to the tools sent with every step, cached by the providers.
- The old card titles are gone from `chat.getQuickActions`, which keeps its shape for the parked website.
