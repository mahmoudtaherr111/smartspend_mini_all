# 0074. One brand resolver: a commitment named any way reaches the same catalog entry

Date: 2026-12-11. Builds on 0065 (the spelling-proof name key) and 0051 (the commitments ecosystem).

## Context
The owner had to say a commitment letter by letter for the call to know it. «اشتراك تشات جي بي تي», "chat gpt",
«جي بي تي» and «كلود كود» did not reach the catalog's ChatGPT or Claude, so the commitment had no logo, no category and
no link, while "ChatGPT" typed in English did. Decision 0065's key compares one word with one word: a name said in
pieces («شات جي بي تي» against "ChatGPT"), a typo on the first sound («تشات»), spelled-out letters («جي بي تي» for
GPT, «او اس ان» for OSN) and a company's product («كلود كود» for Claude) never met. Each place that looked for a name
did it its own way: the call's `commitment_add` linked no catalog entry at all, the add-commitment search matched
substrings, the matcher compared word by word, and the AI Center searched the record's text only. The owner asked for
no added model or call cost: a deterministic, engineered fix.

## Decision
1. `api/lib/names/brand-names.ts` is the one resolver. A run of up to five of the text's words is keyed together
   (`nameKeys`: one script written as one word; mixed scripts word by word), so «شات جي بي تي», "chat gpt" and
   "ChatGPT" are all `shtgbt`. It compares runs with every name of every catalog entry: the English and Arabic names,
   the admin's aliases and the plain-word statement tokens. Equal keys match; one edit apart matches only on keys of
   five sounds or more with lengths one apart at most («تشات جي بي تي»); keys under three sounds match only the same
   spelling. A word-final «ه» is also read without it («سهوله», "Souhoola"). Generic words («اشتراك», «قسط»,
   "plan", "egypt") are not part of a name.
2. Ambiguity is no answer: the run that covers more of a name wins («يوتيوب ميوزك» is YouTube Music), a tie is broken
   by the closer spelling in the same script («كلود كود» is Claude, «اي كلاود» iCloud), and a tie that remains links
   nothing. No brand is better than a wrong brand.
3. Everyday words that are also brands («شاهد», «وي», «حالا», «سهولة», «فرصه», «اتصالات») name the brand only beside a
   cue («اشتراك شاهد», «فاتورة وي», «قسط حالا») or where the text is a commitment's own title.
4. `subscription_catalog.aliases` (migration 0061) holds the names the key cannot reach: spelled-out letters, a short
   form, a product, a sound the key reads differently («جيت هب» against "github"). The admin edits them in the
   catalog page; the seed carries the first ones. A new name is a row edit, never a code change.
5. Every place asks it:
   - the call's `commitment_add` draft links the entry, upgrades a commitment sent as "other" to its kind, and saves a
     subscription said by its name alone under the catalog's name, as the form does for a picked logo;
   - `createCommitment` links a commitment saved without a picked brand (`api/services/coach/commitment-brand.ts`), by kind: a
     subscription can be a service or a club, a bill a phone line or insurer, an installment an installment company,
     and a debt, rent or salary no entry at all, so a debt to «كريم» never becomes Careem;
   - the matcher also reads the commitment's names said in pieces in a payment («دفعت تشات جي بي تي»);
   - the AI Center's spending and transaction resolvers also find records that name the brand another way;
   - the phone's add-commitment search uses the same key (`brand_search.dart`), held to the same spellings as the
     server by `mobile/app/test/fixtures/name_keys.json`.

## Measured (api/lib/names/brand-names.test.ts, the seed catalog)
39 ways people said a commitment in the reports, including names that must not become a brand: decision 0065's
word-by-word reading alone gave the right entry for 18 (46%); this resolver gives it for 39 (100%). The before
reading also linked «شاهد», «وي», «حالا» and «بسهولة» with no cue; every caller of it then added its own cue rule.

## Consequences
- No model call, no request and no prompt change: a few string operations per word, the index built once per
  catalog version.
- Bank messages (`subscriptionForMerchant`) and the key itself (`api/lib/names/name-key.ts`) are unchanged.
- Commitments saved before this keep their link or lack of one; only new saves are linked. A commitment can be relinked
  by editing it and picking the logo.
- Seed rows not edited by the admin receive the seed's aliases at the next seed sync; edited rows keep the admin's.
- The phones' catalog version hashes slugs and statement tokens only, so new aliases do not make phones refetch.
- Spending has no brand column: a record is found by brand when it is read (AI Center) or linked to its commitment
  (matcher). The older brand lists in the classifier's lexicon remain and are left for a later change.
