# 0083. A typed loan to someone new saves; the person is asked about only when it is unsure

Date: 2026-12-19
Status: accepted (the owner left the choice to the engineer).

## Context
The recording policy (decision 0052, `api/lib/understanding/policy.ts`) showed every loan or transfer to a person who
is not one of the user's people before saving it (`person_needed`). The conversation evaluation's S7 («w salaft a7med
500 cash») found what that costs in the chat: the assistant asked «أسجّل؟», the user moved on to a question, and the
loan was never saved. Asking did not protect the name either: a confirm adds the person exactly as written.

The real doubts about a person are narrower:
- nobody is named («سلفت 500»);
- the name was heard, not typed, and may have been misheard (the phone's recording, the live call, a WhatsApp voice note);
- a typed name may be one of the user's people written in the other script («a7med» while «أحمد» is saved). Saving it
  adds the same person twice, and its sounds cannot pick the person («ahmed» sounds like «حامد» too).

## Decision
1. A loan or transfer to a person is shown first (`person_needed`, the reason installed apps already label) only in those
   three cases. A typed name of someone new saves, and the save adds the person (`addDynamicContact`); the receipt
   names them and can be undone.
2. The reader knows a sentence was spoken: `UnderstandInput.spoken`, set by `readSentence` for the `voice` channel. A
   text channel's voice note (WhatsApp) is read as `voice` (`ToolContext.spoken`).
3. A look-alike is found by sound across scripts only (`personLookalike`), with Franco-Arabic digits read as their
   sounds (`personNameKey`: 7 ح, 3 ع, 5 خ ...). Same-script names are compared as before.
4. A name the model wrote in the other script whose words sound like the words the user typed («طه» for "ta7a") is a
   doubt about the person (`model_doubt:person`, shown first), no longer a reason to write the sentence again.

## Consequences
- Typed loans to new people save without a question; the user can be left with a person spelled as they typed it
  («a7med»), which they can rename.
- A false look-alike costs one question; a missed one adds a duplicate person.
- The policy version is 3.
