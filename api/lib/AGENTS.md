# api/lib/ — shared server logic

Live recording runs through `understanding/engine.ts` and `api/services/recording/read-sentence.ts`.
The retired `smart-pipeline.ts` reader remains for QA and paired comparisons. The journey is drawn in `docs/architecture/flows/record-expense.c4`; the modules are
listed in `docs/atlas/modules.md` (`classification`, `arabic-nlp`, `ai-providers`, `capture-ai-reader`,
`security`, `platform`). The explanations are `docs/systems/expense-capture.md` for the pipeline and
`docs/systems/ai-platform.md` for the providers and limits; `docs/atlas/systems/files.md` maps any other file
here to its system.

## Retired comparison pipeline
Read `smart-pipeline.ts` before changing any stage.
1. `financial-event-plan.ts` splits the text into events and rejects questions, plans and negations
   (`negation-detector.ts`).
2. Admissibility gate (`admissibility-gate.ts`), the result cache (`classification-cache.ts`, keyed by
   everything the answer depends on), muscle memory (`muscle-memory.ts`), business scoring (business mode only).
3. Per segment: `rule-engine.ts` (user dictionary, merchant registry, synonym graph, dictionaries, fuzzy
   match), then user correction rules (`correction-rules.ts`), calibration
   (`confidence-calibrator.ts`) and the escalation decision (`classification-decision.ts`).
4. Only escalated clauses reach a model, through `llm-provider-chain.ts` and `llm-router.ts`, with a fixed
   prompt (`classification-prompt.ts`) and reply contract (`classifier-contract.ts`). The model returns
   categories; amounts, direction and people stay local.
5. Amount reconciliation (`amount-ledger.ts`), the verifier (`post-classifier-verifier.ts`), final
   calibration and the per-item decision (`final-acceptance.ts`).

## Rules
1. Categories and subcategories come from `category-registry.ts`; `taxonomy-ssot.ts` is only a view of
   it. Do not write new category strings in code. (unenforced)
2. Match on normalized text (`unified-normalizer.ts`). It folds ى to ي and ة to ه, so pass literal
   markers through the same function. (unenforced)
3. Arabic has no working `\b`: JavaScript word boundaries ignore Arabic letters, and substring markers
   misfire (`كنت ه` also matches `كنت هناك`). Match tokens with `arabic-token-match.ts`. (unenforced)
4. A change to how a sentence is read must keep `api/qa/understanding/replay.test.ts` green: a real model's recorded
   answers through the parser, guard, policy and bridge, against `api/qa/understanding/replay-baseline.json`. `npm run eval:understand:replay`
   lists what changed; after reviewing it, add `-- --freeze`. New instructions need a new `PROMPT_VERSION` and a real run
   (`npm run eval:understand`, then `npm run eval:understand:replay -- --from <run folder>`). `npm run bench:classify`
   measures only the retired reader. (the `classification-quality` job of CI)
5. Correction learning (`recordCorrection`) runs from `expense.update`, called by the edit dialog of a saved
   item, and from a save whose category differs from the parse it came from (`learnFromReview` in
   `api/expense-router.ts`). In a several-item sentence an item teaches from its own `clause`, never from the
   whole sentence. (unenforced)
6. Model ids through `model-mapper.ts`; admin-configured providers and keys through `ai-gateway.ts`. (unenforced)
7. A cache follows `docs/decisions/0013-caching-as-one-system.md`: its key holds what the answer depends on,
   it stores and returns copies, and it never keeps a degraded answer. Adding an input to the pipeline means
   adding it to the result cache key. (`api/lib/classification-cache-invalidation.test.ts`)
