# 0065. One spelling-proof key for names, instead of keyword lists or a model

Status: accepted.

## Context

People write a service the way they say it: «شاهد», «شاهيد», «شاااهد», "shahid", "shahed", «نتفلكس», "netflx".
Three parts of the code looked for names, each its own way, and none handled Latin against Arabic, a typo or a
stretched letter: the commitments matcher dropped only long vowels, capture's catalog matched exact Latin tokens,
and the reader's hints matched exact folded words. Writing every spelling of every service by hand never ends;
asking a model costs on every sentence. Learning saved the whole sentence («جددت اشتراك شاهد»), so next month's
«دفعت شاهد» did not fire it, and every sentence sent the model all of the person's commitments and taught words.

## Decision

1. `api/lib/names/name-key.ts` gives a name one key: its consonants, each Arabic letter as its Latin sound (Egyptian
   ج as g), vowels and long-vowel letters dropped, x as ks, p as b, a letter typed many times counted once. «شاهد»
   and "shahed" are `shhd`; «نتفليكس» and "netflix" are `ntflks`. Two words are one name when their keys are equal,
   or one edit apart on keys of five letters or more. Short keys must be equal; under three, the very same word.
   A word with «و» «ب» «ل» «ف» fused in front is read both ways.
2. The commitments matcher (`decideMatch`) and capture's catalog lookup (`subscriptionForMerchant`, after its
   statement tokens) use it.
3. A confirmed link teaches the naming words only, without verbs, numbers or generic words such as «اشتراك».
4. «اشتراك شاهد اتدفع», «نتفليكس اتجدد» and «اتخصم مني شاهد» are payments of a commitment too
   (`isPaidCommitmentNarration`), so the one-tap «ادفع» button is offered for them.
5. With `understanding_context_focus` on, the reader gets only the commitments and taught words the sentence names,
   by name or by the commitment's kind word, instead of all of them. It is off until it is measured against the full
   context on real sentences.

## Consequences

No word list per service and no model call is added; matching costs a few string operations. Names that are also
everyday words («شاهد», «كريم», «طلبات») are marked (`ordinaryWord`) for the reader's use; the matcher needs no cue
because the person already has the commitment. Names written as spelled-out letters («او اس ان» for OSN) still need
the catalog's aliases, which decision 0074 added with one resolver for names said in pieces.
