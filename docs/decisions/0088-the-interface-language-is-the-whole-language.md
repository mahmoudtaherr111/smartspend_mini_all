# 0088. In the mobile app, the interface language is the whole language

Status: accepted (owner, 2026-12-22). Replaces points 2 and 5 of [0020](0020-optional-english-interface.md) for the
mobile app and the server; the parked website (decision 0050) keeps 0020 as it was.

## Context

Decision 0020 translated the interface only: with English chosen, the categories, the server's messages and the
assistant's answers stayed Arabic. The owner saw a half-translated app and decided: when the app is English,
everything the app itself writes is English.

## Decision

1. **Stored data has one form.** `expenses.category`, budgets and rules keep the Arabic names, and every request
   sends them. A name is translated only when it is drawn. The English names are generated from
   `contracts/taxonomy.ts` and `contracts/categories.ts` into the app (`category_names.g.dart`, by `npm run atlas`),
   and screens write them through `mobile/app/lib/src/features/ledger/category_names.dart`, never directly. Icons and colours go by the
   stored name. Search finds a category by its name in either language.
2. **A person's own words are never translated:** their sentences, notes, people, and the categories and budgets they
   named themselves.
3. **The app says its language on every request** in `Accept-Language` (`ar` or `en`). The server answers in it; a
   request without the header, from an older build, gets Arabic.
4. **Server messages are written in Arabic where they happen and translated at the edge**, from one catalog keyed by
   the Arabic text. A message missing from the catalog fails the test, and at run time is sent in Arabic.
5. **The assistant answers in the app's language.** The language is part of the fixed instructions, so each language
   keeps its own provider cache. Someone who writes to it in the other language is answered in theirs.

## Consequences

- The Arabic prompts, and so what they were measured on, do not change; the English ones add a rule after them.
- What the person says and types to record money is still read as Egyptian Arabic or English, whatever the interface.
- WhatsApp has no interface language: it keeps answering in the language it is written to.
