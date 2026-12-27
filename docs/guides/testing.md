# Tests

Which suite covers what, how to run it, and where CI runs it. Written from `vitest.config.ts`, `package.json`
and `.github/workflows/ci.yml`.

## Suites
| Suite | Command | Needs | CI job |
| --- | --- | --- | --- |
| Unit and component tests | `npm run test` | nothing: `vitest.config.ts` injects dummy environment values | `unit-tests` |
| Database integration | `npm run test:db` | a MySQL database with the current schema in `DATABASE_URL` | `integration-tests` |
| Redis integration | `npm run test:redis` | a Redis server in `REDIS_URL` | `integration-tests` |
| Backups: take, copy off, drill, restore, switch, alert | `npm run test:backup` | a MySQL 8 container (`MYSQL_CONTAINER`, `MYSQL_ROOT_PASSWORD`, `BACKUP_TEST_DB`), bash, openssl and rclone | run by hand |
| The migrations build the schema | `npm run db:migrate` on an empty database, then `npm run db:doctor -- --strict` | an empty MySQL database in `DATABASE_URL` | `integration-tests` |
| Build output, and both server bundles start and answer /health | `npm run test:build` | `npm run build` and `npm run backend:build` first | `build` |
| Knowledge rules | `npx vitest run tests/knowledge` | nothing | `knowledge` |
| End to end | `npm run test:e2e` (`npm run test:e2e:mobile` for the two phone projects only) | Playwright, configured in `playwright.config.ts` | `e2e-tests` |
| Types and generated facts | `npm run check` | nothing | `typecheck` (types), `knowledge` (facts) |
| The Flutter app in `mobile/` | `dart test` in `mobile/packages/smartspend_api`, `flutter test` in the other workspace packages listed in `mobile/pubspec.yaml`, after `flutter pub get`, `dart format .` and `flutter analyze` | the Flutter release pinned in `mobile/pubspec.yaml` ([setup](../../mobile/README.md)) | `.github/workflows/mobile.yml`, which also builds an Android debug APK and an unsigned iOS build |
| Recording quality: a real model's recorded answers to the labelled sentences, through the reader the app uses, against the frozen baseline | `npx vitest run api/qa/understanding/replay.test.ts`; `npm run eval:understand:replay` lists what changed | nothing: no model is called | `classification-quality` |
| The retired reader's benchmark | `npm run bench:classify`, then `npm run bench:classify:compare` | nothing: no model is called | run by hand |

The benchmark's other commands (calibration, live providers, freezing a new baseline) are in `api/lib/AGENTS.md`.
`npm run qa:ai-center` seeds a QA user in the database `DATABASE_URL` names, runs the AI Center kernel over a fixed set
of questions and writes its report under `.agents/reports/AI_CENTER_QA_RUNNER_LAST_RESULT.md` (gitignored); it needs MySQL and is not part of CI.
`npm run qa:agent-conversations -- --user local:<id> [--only S1,S6] [--out report.md]` runs the assistant's six
scripted conversations (`api/qa/agent-eval/conversations.json`) on a test account through `runChatTurn`, checks each
answer by code and has a judge model score the eight criteria (decision 0081); it needs MySQL, Redis and a Gemini key,
writes conversations to the account, spends from its assistant budget, deletes what it saved, and is not part of CI.
`bench:classify` writes its markdown reports under `.agents/reports/` (gitignored, so running it never dirties the tracked tree).

## Rules for tests
- Test the code the product runs: import the module, or render the component. A test that defines its own
  copy of what it claims to test, or matches regular expressions against source text, passes whatever the
  product does.
- Tests never change the repository: no `git add`, no `git commit`, no writes to tracked files.
- A test that needs MySQL, Redis or a build declares it with `describe.runIf(...)` or `it.runIf(...)` on
  `RUN_DB_INTEGRATION`, `RUN_REDIS_INTEGRATION` or `REQUIRE_BUILD`, and is listed in the matching script, so
  `npm run test` runs on any machine.
- DOM matchers such as `toBeInTheDocument` are registered for every test by `tests/setup/jest-dom.ts`.
- The mobile fixture's normal `ai.getUserLimits` reply is checked against the router output type, per plan.
  `limitsReply` replaces it with another payload or a server error: `tests/e2e/voice-limits.spec.ts` checks that an
  unknown or malformed balance and a used-up month never ask for the microphone and keep text usable, and that
  minutes left or an unlimited plan do ask for it. This is separate from provider/live-call qualification.
- Mobile journeys default to an installed PWA, including the browser display-mode APIs; installation onboarding
  explicitly uses `installedPwa: false`. A localStorage flag alone does not emulate installed display mode.
  Synthetic touch and pointer events check our handlers; they do not prove native scrolling or device gestures.
  The CSS overscroll tests are skipped when the engine does not implement `overscroll-behavior`: Playwright's WebKit
  build on Windows reports it unsupported although Safari on iOS 16+ has it, so on iPhone projects it needs a device.

## Live voice evaluation
`scripts/voice-eval/run.ts` runs the cases against a live model (usage is in its header comment).
The original cases in `scripts/voice-eval/corpus.ts` are an observed regression set: their failures
have informed fixes, so its old `heldout` split is no longer a blind release gate. `--split acceptance-v2`
selects the newly frozen conversations of `scripts/voice-eval/acceptance-v2.ts`; once used for tuning,
they also become observed cases. `--split generated --count <n> --seed <s>` draws new cases from
`scripts/voice-eval/generated.ts` (kinds of request, phrasing such as fillers, English words and a corrected number,
and the fixture), with each figure's truth computed from the fixture's rows; a new seed gives cases never tuned
against, and the same seed repeats them. Checks of spoken wording use what passed through the audio guard (`heard`),
falling back to `assistant` only for older traces lacking it. The plan and summary record the Git revision
and a SHA-256 of the tracked runtime diff, without storing that diff or environment values. A changed source
fingerprint invalidates a claim that the run qualified one frozen revision. Provider failures remain in the denominator.
API `.test` and `.spec` files are excluded from the runtime fingerprint. Keep the evaluated production source,
runner, corpus and revision frozen until the summary is written; run statistical acceptance on that revision.

## The database suite on your machine
`docker compose -f docker-compose.test.yml up -d` starts MySQL 8 on port 3307 with the database
`smartspend_test`. Point `DATABASE_URL` at it, create the schema, then run the suite:

```bash
export DATABASE_URL=mysql://test:test@127.0.0.1:3307/smartspend_test
npx drizzle-kit push --force
npm run test:db
```

CI creates the schema the same way, against the MySQL and Redis services of the `integration-tests` job. It then
builds a second database, `smartspend_migrations`, from `db/migrations` and runs `npm run db:doctor -- --strict`,
which fails when that database differs from `db/schema.ts` in a table, a column's type or NULL, or an index.
