# 0103. One Arabic folding and one contact matcher

Date: 2026-12-26. Builds on 0074 (one brand resolver).

## Context
Comparing Arabic text — names, phrases, digits and search queries — happens in every part of SmartSpend: saving a
contact, answering questions about a person in chat or a voice call, matching confirmation phrases, reading numbers
and searching the catalog on the phone. Each part needs the same rule so that a spelling saved by one path is found
by every other path, and a question about a name that is not recorded never lands on a shorter contact whose letters
appear inside it.

## Decision
1. **`contracts/arabic-text.ts` is the single Arabic folding module** for the server, the admin console and shared
   contracts (`foldArabicLetters`, `westernDigits`, `foldArabic`, `foldWords`, `anyArabicSpelling`). It unifies
   hamza forms (`أإآٱ` -> `ا`, `ؤ` -> `و`, `ئ` -> `ي`), `ى` -> `ي`, `ة` -> `ه`, removes harakat and tatweel, and
   turns Arabic-Indic and Persian digits into Western digits. Callers that distinguish `ى` from `ي` pass
   `keepAlefMaqsura: true`.
2. **`mobile/app/lib/src/core/arabic_text.dart` is its Dart twin**, held to the exact same folding cases in
   `mobile/app/test/fixtures/name_keys.json` alongside `mobile/app/test/brand_search_test.dart`.
3. **`tests/arabic-text-one-folding.test.ts`** checks both the shared fixture and that no other runtime file in `api/`,
   `contracts/`, `admin/src/` or `mobile/app/lib/` adds its own Arabic letter or digit folding replacement.
4. **`api/lib/names/contact-name.ts` is the single contact matcher** (`contactKey`, `pickContact`, `contactAsked`),
   shared by contact saving (`api/services/user-profile-service.ts`), finance person totals
   (`api/services/finance-semantic-layer/resolvers.ts`) and voice/chat loan and person lookups
   (`api/services/voice/brain/tools/money-query.ts`). It compares whole folded names and whole words: a longer name
   such as «علياء» or «أم علي» never matches «علي», and when no contact matches, the tool sends the recorded names
   (closest first) back so the assistant can clarify or say nobody is recorded under that name.

## Consequences
- Saving a contact under «مؤمن», «وائل» or «فؤاد» and asking about «مومن», «وايل» or «فواد» resolves to the same
  contact in both recording and chat/voice queries.
- Asking about a person whose name merely contains a recorded contact's name returns no match instead of another
  person's balance (`tests/person-asked.test.ts`).
- Any future Arabic folding change happens in one TypeScript module and its Dart twin, checked against one fixture.
