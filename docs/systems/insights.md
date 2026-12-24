# Reports, insights and the smart profile

The monthly analysis in the AI Center, the month comparison, the printable Pro report, the WhatsApp monthly report,
and the smart profile behind them: what the user tells the onboarding questions, what the app infers from their
spending, and the people they deal with. Classification prompts read the same profile.

- Facts generated from the code, with diagrams: [docs/atlas/systems/insights.md](../atlas/systems/insights.md)
- The same story for readers who do not read code: [docs/ar/systems/insights.md](../ar/systems/insights.md)
- Folder rules while editing: `api/AGENTS.md`, `src/AGENTS.md`

## The pieces
| Piece | Where | What it does |
| --- | --- | --- |
| Analysis tab | `src/components/ai/AIMonthlyReport.tsx#AIMonthlyReport`, `src/components/insights/AIInsights.tsx#AIInsights` | Month picker, the saved or new analysis, sharing, the Pro export and the month comparison, inside the [AI Center](ai-center.md) page |
| Report API | `api/ai-router.ts` (`ai.generateMonthlyInsights`, `ai.getCachedMonthlyInsights`, `ai.compareMonths`, `ai.generateYearlyInsights`) | Builds, stores and returns reports |
| Report facts | `api/services/finance-semantic-layer/monthly-report-facts.ts#buildMonthlyReportFactsPack` | The month's totals, top categories and active goals from the finance layer of the [AI Center](ai-center.md) |
| Behaviour snapshot | `api/services/lifestyle-inference-engine.ts#buildBehaviorSnapshot` | Spending pattern, spikes, stability and month-over-month change from a month of rows |
| Printable report | `export.monthlyReportHtml` in `api/export-router.ts`, `api/services/pro-report-engine.ts#wrapReportAsPrintableHtml` | Turns the analysis the user sees into a safe HTML file |
| WhatsApp monthly and yearly reports | `api/jobs/monthly-report-job.ts#runMonthlyReportJob`, `api/jobs/yearly-report-job.ts#runYearlyReportJob` | Send the closed month's (or year's) figures on WhatsApp when each person's own month closes, from the ledger |
| Monthly behaviour refresh | `api/jobs/monthly-behavior-job.ts#runMonthlyBehaviorJob`, `api/profile-router.ts#refreshMonthlyInferences` | Stores last month's snapshot and inferred attributes for every user |
| Smart profile | `api/services/user-profile-service.ts`, the profile procedures in `api/profile-router.ts` | Reads, merges and saves the profile, its learning events and the user's contacts |
| Onboarding questions | `contracts/profile-fields.ts`, `api/services/adaptive-question-engine.ts`, `src/components/OnboardingCard.tsx#OnboardingCard` | The next question to ask and where each answer goes; the card on the home screen |
| Personal context | `api/services/personal-context-builder.ts`, `summarizeProfileForAI` in `api/services/user-profile-service.ts` | What prompts are told about the user: known people, subscriptions, car, smoking, salary day |

## The monthly analysis, step by step
1. **Open the tab.** `ai.getCachedMonthlyInsights` returns the saved non-fallback (`model !== "backend"`) report for the
   month in `ai_summaries` in the app's language, if any, along with `isPreCloseDraft` when a closed month's saved row
   predates the cycle end: each language has its own row (`monthly` or `monthly:en`,
   `api/services/report-language.ts`, decision 0088). "Analyze" and "Refresh" both call `ai.generateMonthlyInsights`
   with `forceRefresh`. On mobile, unpersisted fallback or replaced reports (`persisted: false`) are shown immediately
   in the view state keyed by language and month, with the Pro export button hidden.
2. **Waiting period.** One report per closed month is free of the wait (including when an earlier draft was made while
   the month was still running), and switching language or upgrading to a higher plan is free too. The wait
   (`report_limit_<plan>` days via `reportWaitDays` in `api/lib/report-wait.ts`: 30, 14 and 1 by default; 0 means no
   wait) applies only when remaking a month that already has a paid report in that language at the same or higher plan.
   Fallback reports (when the AI is unavailable, turned off, or out of allowance) and replaced reports are never stored
   in `ai_summaries`, so they never consume the wait.
3. **Facts.** The salary day comes from the smart profile. `buildMonthlyReportFactsPack` resolves the period's
   income, spending, net flow, transaction count, daily average, top categories and active goals, plus a category
   chart; it is cached for ten minutes unless the call is a refresh. The procedure loads only confirmed personal rows
   for the month and previous period, both as Cairo days from `reportPeriod` in `api/services/financial-month.ts`
   (golden rule 6): from payday to the day before the next payday when the salary day is after the 1st, the calendar
   month otherwise. A month without rows returns a fixed "nothing recorded yet" answer that is not saved.
4. **Server-side analysis.** Spending and income are classified with the shared `financialBucket` from
   `contracts/ledger-movement.ts` (so card repayments, own transfers, cash withdrawals, investments, business rows and
   unconfirmed rows are never counted as personal spending). For a running month, the comparison uses the same number
   of elapsed days of the previous period; when recording began inside the previous period (`firstRecordedDay`),
   month-over-month comparisons are omitted. From these numbers it computes the behaviour snapshot, category and
   subcategory totals, personality (`DISCRETIONARY_CATEGORIES` in `contracts/categories.ts`), alerts, unpaid recurring
   bills, a month-end forecast, and derived percentages passed to both the model and the number verifier.
5. **Model settings.** `getAiClient("report", plan)` in `api/ai-router.ts` refuses the request when
   `<plan>_ai_analysis` is `false` (checked from the settings too when no client can be built), and picks the provider and model (`report_provider_<plan>`,
   `report_model_<plan>`, through `mapModelName`; Ultra uses Pro's settings), the target words and the plan's token
   limit. The admin's report settings (`ai_response_length`, `ai_focus`, `ai_system_prompt`,
   `ai_advanced_instructions`, `ai_report_structure_override`) apply only when the facts pack failed; with facts, a
   short fixed prompt is used. A user whose general AI budget for the Cairo month is used up (`getAiBudget`,
   [AI providers](ai-platform.md#budgets-and-limits), with their own limit when the admin set one) gets the basic report.
6. **The model call.** When the admin gave models to «التقارير الشهرية» in the console, they are asked in the
   console's order through `executeLlmChain` (`resolveAdminRoutes("report", plan)`, a Claude connector included), and
   the next answers when one fails; without them, one call to NVIDIA, Fireworks, Groq or Gemini by the settings above,
   with the facts block (or the server summary
   when the facts failed), the user's name, the salary day and the financial month, asking for JSON with the text,
   alerts, personality and a data table. Tokens are recorded (`trackTokens`), a cost metric is written, and the call goes to the [AI cost ledger](ai-platform.md#how-a-call-is-recorded) with its input and output split.
7. **Basic report.** When no model is used or its reply is not JSON, the server writes the text itself from the
   numbers above, with alerts, personalised cards and saving opportunities
   (`api/services/report-personalization-engine.ts#buildBackendPersonalizedInsights`) and the top categories. Its note
   says the user's AI allowance ran out only when that is the reason; otherwise it says the AI is not available right
   now. A provider's error goes to the log, never into the text.
8. **Checks and storage.** AI-written text is checked sentence by sentence against the facts and server-computed
   percentages (`sanitizeReportTextAgainstFacts` in `api/services/ai-cost-policy.ts`): list markers and small unitless
   counts pass, only sentences carrying unbacked figures are dropped, with a heading left with nothing under it, and a
   line at the end says sentences were left out. When headings alone or less than a fifth of the text remain, the
   confirmed-figures summary replaces it and is not stored in `ai_summaries`. The inferred attributes
   are saved to the smart profile, the snapshot to `monthly_behavior_snapshots`, a `report_generation` learning event
   is recorded, and paid, non-fallback reports are saved in `ai_summaries` (recording the plan in `ai_trace`).

The screen shows the text, alerts, the personalised cards and the personality (the technical trace — route, tools,
tokens, model — only in a development build), with a share button (sharing the text and, when `getPublicOrigin()` in
`src/lib/api-url.ts` is an HTTP(S) origin, the app URL so Capacitor shells never share `capacitor://localhost`) and, for Pro,
Ultra and admins, "export Pro report": `export.monthlyReportHtml` takes `{ month }`, loads the stored report for that
account, month and language from `ai_summaries` (ignoring legacy `model === "backend"` rows), and returns `{ format, filename, data }` as an escaped, printable HTML
file. The mobile report, comparison and yearly tabs open on the running salary-day month (`currentMonthProvider`) and
display the cycle dates when a payday is set.

## Comparing months and the yearly summary
- `ai.compareMonths` checks `<plan>_ai_analysis`, takes both months from the finance layer and writes the comparison
  (spending, income, net flow, transaction counts and the difference) without a model. Each period is labelled with
  its Cairo business days (`businessDateKey`), so a month reads 1st to last, not from the UTC eve of its first day.
- `ai.generateYearlyInsights` does the same for a year of twelve months, the year chart's own (`yearMonths` in
  `api/services/expense-rollups.ts`: payday to payday for a fixed salary, Cairo calendar months otherwise): totals, daily average, the peak month, active months, the
  month distribution and the top categories, in Egyptian Arabic with month names. The app's AI Center shows it
  (`mobile/app/lib/src/features/ai/`); it calls no model.
- The monthly report's alert on one category says what share of the month's spending it took, not of a budget.

**In English.** For an app in English the report's model gets one rule after the unchanged Arabic prompt, and the texts
the code writes itself (the basic report, its alerts, the comparison and the yearly summary) come from
`api/lib/messages/english.ts`.

## The WhatsApp monthly and yearly reports (decision 0079)
`monthly-report-generation` runs `api/jobs/monthly-report-job.ts#runMonthlyReportJob` every hour on replicas with
`ENABLE_CRONS=true`; it does nothing outside the Cairo hours from `whatsapp_report_hour` (10 by default) to 21:00 or
when `whatsapp_reports_enabled` is `false`.
1. It takes the people whose `whatsapp_contacts` row holds their reports consent and who did not opt out, whose plan has
   `feature_whatsapp_report_<plan>` on (Pro and Ultra by default, `contracts/plan-features.ts`), and queues a report
   only to a linked WhatsApp number (`wa_number`) or a phone account whose number was proved (`phone_verified_at`),
   never to an unproved sign-up number.
2. Each person's own financial month (`closedCycle`): the current month, resolved with their payday as every other
   figure is (`resolveFinancePeriod` with `salary_cycle`), started at most three days ago; the month that closed is the
   finance layer's `previous_month` for them. A calendar month closes on the 1st, a payday month on payday.
3. Nobody gets it twice: a `smartspend_monthly_report` row in `whatsapp_messages` since the month closed means it went.
   People who turned off «إرسال التقرير عبر الواتساب» in Settings (`wantsWhatsappReport`) are skipped.
4. The closed month's figures come from the finance layer (`getFinanceSummary`, `getFinanceBreakdown`), with no model:
   the template carries the month's name («نوفمبر 2026», or «25 نوفمبر – 24 ديسمبر» for a payday month), what was
   spent and the largest category. They are kept in `monthly_reports` (one row per person and month, no written
   analysis: the analysis is written when the person opens it in the app). At most `whatsapp_report_max_per_run` are
   queued in the outbox a run, under Meta's 250 people a day for an unverified business; anyone left is due the next
   hour or the next day, within the three days.

`yearly-report` (`api/jobs/yearly-report-job.ts#runYearlyReportJob`, hourly, same hours, off with
`whatsapp_yearly_report_enabled`) sends `smartspend_yearly_report` to a person on a paid plan with reports consent on
the anniversary of their first paid month (`pro_subscriptions` or `store_purchases`), once a year, with the year's
records, spending and largest category.

## The smart profile
- **Shape.** One `user_profiles` row per user: basic information, financial information (income, its sources, the
  main goal, the salary day, debt), lifestyle (children, housing, people supported, car, pets, smoking,
  subscriptions), onboarding answers, inferred attributes and preferences, plus older columns for income, goal and
  personality.
- **Reading** (`api/services/user-profile-service.ts#getSmartProfile`): the row merged over defaults, the streaks from
  the user table, and the user's contacts. The first read of a profile copies the people named in older profile lists
  into `user_contacts` and marks the profile as migrated; after that every read loads the contacts from
  `user_contacts` and blanks the older lists. The five latest learning events are returned beside the inferred spending
  behaviour, as `aiInferredAttributes.recentLearningEvents`, and `summarizeProfileForAI` gives them to classification
  prompts on their own line. They are never stored: `saveSmartProfile` drops them, and `storedSpendingBehavior` cuts
  the text that reads used to append to the stored behaviour, so rows that grew are cleaned on their next save.
- **Saving** (`saveSmartProfile`): one upsert of every section. If it fails, only the older columns are saved.
- **Editing** (`updateSmartProfile`, behind `profile.updateSmartProfile` in Settings):
  merges the patch section by section, keeps `financialInfo.salaryDay` / `hasFixedSalary` and `preferences.salaryDay`
  synchronized as one payday source of truth, marks the onboarding questions whose fields are now filled as answered,
  and bumps the user's finance cache generation when financial or preference fields change. `profile.updateProfile`
  delegates through `updateSmartProfile` so legacy `monthly_income` and `financialInfo.averageMonthlyIncome` stay aligned.
- **Onboarding.** Three questions, defined once in `contracts/profile-fields.ts#PROFILE_FIELDS` with what each answer
  changes: the monthly income (the spending limit and warning before budgets exist), the payday (months run payday to
  payday) and the work (the voice call's title, e.g. «يا باشمهندس»). `api/services/adaptive-question-engine.ts#getNextOnboardingQuestion`
  asks the first one not yet answered or skipped; `applyOnboardingAnswer` stores it into its profile field, and a
  payday also sets `hasFixedSalary` (0 means no fixed day). The twenty earlier questions (income sources, goal,
  family and names, housing, debt, car, pets, smoking, subscriptions) are no longer asked; their stored answers stay
  and an older app that sends one is still filed. The Home card (`src/components/OnboardingCard.tsx`) appears inline
  once the user has recorded something this month, one question at a time with quick answers; "مش دلوقتي" hides it
  for a week on the device and a day everywhere (`profile.dismissOnboarding`, which creates the profile row when there is
  none yet). The work question offers its quick answers in both forms (مهندس / مهندسة …), since the form is how the call
  knows how to address the user. The profile screen
  (`src/components/profile/ProfileScreen.tsx`) shows and edits the same fields with the same control.
- **Inferences.** On the 1st at 01:00, `monthly-behavior-snapshots` runs `refreshMonthlyInferences` for the Cairo month
  that just ended (`previousBusinessMonth` in `api/lib/app-time.ts`) for every user with spending that month or a
  profile. It reads confirmed personal rows of that month and the one before it as Cairo months
  (`businessMonthKeyRange`), skips month-over-month comparison when recording began inside the previous month, groups
  days and weekdays by the Cairo date (`businessDateKey`, `businessWeekday`), builds the behaviour snapshot via
  `financialBucket`, saves the inferred attributes into the profile, upserts `monthly_behavior_snapshots` and records
  a learning event.
- **Contacts.** `addDynamicContact` keeps a name taken from a message whole and as given («أبو علي», «الحاج علي», «ابن عمي»; only "my"
  or "your" someone said beside it is read as the relationship), matches an
  existing contact by any Arabic spelling of the whole name without overwriting a specific relationship (a relationship that
  cannot be theirs means another person, [money](money.md#people)), and adds or updates
  the person in `user_contacts`; a person deleted while loans with them exist (`archived_at`, [money](money.md#people))
  is in no list or prompt until they are named again; `silenceContact` marks a person the user declined to explain so they are not asked
  again. Understanding loads contact names, aliases and relationships from the current account for each reading. [Recording spending](expense-capture.md) calls them.
- **Prompts.** `api/services/personal-context-builder.ts#buildPersonalContextPrompt` tells the report model
  who the user's known people are and which categories to use for them, the subscriptions, the car, smoking and the
  salary day (also when there are no known people or subscriptions); `summarizeProfileForAI` adds a short profile
  summary to the goal prompts.

## Where to change what
| To change | Edit | Check with |
| --- | --- | --- |
| The monthly analysis: prompt, fallback, alerts, waiting period | `ai.generateMonthlyInsights` in `api/ai-router.ts` | `api/ai-router.monthly-report-guard.test.ts` |
| Which facts report models receive | `api/services/finance-semantic-layer/monthly-report-facts.ts` | |
| Report plans, providers, models and words | the `report_*` and `<plan>_ai_analysis` system settings | |
| Behaviour labels and thresholds | `api/services/lifestyle-inference-engine.ts` | `api/services/lifestyle-inference-engine.test.ts` |
| The analysis screen | `src/components/insights/AIInsights.tsx`, `src/components/ai/AIMonthlyReport.tsx` | |
| The printable report | `api/services/pro-report-engine.ts`, `export.monthlyReportHtml` in `api/export-router.ts` | |
| The WhatsApp monthly and yearly reports and their schedule | `api/jobs/monthly-report-job.ts`, `api/jobs/yearly-report-job.ts`, `api/boot.ts`; settings `whatsapp_report_*` | `api/jobs/monthly-report-job.test.ts`, `api/jobs/yearly-report-job.test.ts` |
| Onboarding questions, their order, wording and quick answers (card, profile and voice) | `contracts/profile-fields.ts` | `api/services/adaptive-question-engine.test.ts`, `api/services/voice/brain/profile-questions.test.ts` |
| Profile fields, reading and saving | `api/services/user-profile-service.ts`; input schemas in `api/profile-router.ts` | `api/services/user-profile-service.test.ts`, `api/profile-router.schema.test.ts` |
| What classification prompts know about the user | `api/services/personal-context-builder.ts`, `summarizeProfileForAI` | `npm run bench:classify` |

## Rules for changes here
1. Numbers in a report come from the finance layer's facts. A model may word them, never produce them.
2. Read and write the profile only through `api/services/user-profile-service.ts`; people belong in `user_contacts`.
3. A report model call is paid: check the plan's switch and budget first (`assertAiBudget` in
   `api/lib/ai-usage-policy.ts`) and record the tokens afterwards.
4. Month boundaries use Cairo business time from `api/lib/app-time.ts` (golden rule 6).
5. Never log phone numbers, names from messages or report text (golden rule 10): the report job logs the user's id
   and the last four digits of the number it sent to, and the contact helpers log the user's id and what happened
   to the contact, never its name.

## Tests
`api/ai-router.monthly-report-guard.test.ts`, `api/jobs/monthly-report-job.test.ts`, `api/jobs/report-month.test.ts`,
`api/services/financial-month.report-period.test.ts` (the report's Cairo periods),
`api/services/adaptive-question-engine.test.ts`, `api/services/lifestyle-inference-engine.test.ts` (Cairo days of a snapshot),
`api/services/user-profile-service.test.ts`, `api/lib/report-wait.test.ts` and `api/profile-router.schema.test.ts`.

## Known issues
Checked against the code; each one names where it lives.
1. **Gap.** A scheduled WhatsApp report is due for three days after the person's month closes; one the outbox gave up
   on (a template paused by Meta, a number without WhatsApp) is not sent again, and a person with no reports consent
   gets nothing (no push stands in for it).
2. **Gap.** Names answered in the old onboarding questions (children, partner, siblings, parents, regular contacts)
   after the profile was marked as migrated stay in the profile only, and `getSmartProfile` blanks those lists, so
   they never became contacts; pet names never were. The questions are no longer asked (people are learned when a
   name first appears in a message, and managed on the People screen).
3. **Bug.** With a facts pack, the report prompt ignores the admin's report settings and never includes the personal and
   family context `generateMonthlyInsights` builds; the model sees the facts, the name, the salary day and the
   financial month only.
4. **Debt.** `saveSmartProfile` never writes `last_ai_refresh_at`, and `getSmartProfile` adds missing `user_profiles` columns
   with `ALTER TABLE` when a read fails, outside the migrations in `db/`.
5. **Debt.** The behaviour snapshots are written but not read: `getProactiveInsights` in
   `api/services/finance-semantic-layer/proactive-insights.ts` has no caller, and no caller asks the facts pack to
   prefer a snapshot.
6. **Debt.** Unused code: `buildProReportPrompt` and
   `analyzeAndLogBehavior` have no caller; `profile.getQuestions` and the `onboarding_questions` table it reads are
   not part of the question flow; `profile.refreshInferences` is called
   by no screen.

## Related systems
- [AI Center](ai-center.md): hosts the analysis tab and owns the finance layer the facts come from.
- [Recording spending](expense-capture.md): classification prompts use the personal context and add contacts.
- [Money](money.md): the ledger, goals and the financial month behind every report.
- [AI providers and usage limits](ai-platform.md): the cost policy, token caps and usage records.
- [Accounts, sign-in and security](accounts.md): the user tables the profile reads names, phones and streaks from.
- [Notifications and WhatsApp](notifications.md): the WhatsApp service the monthly report is sent with.


The export formatter now accepts versioned financial metadata and labels internal transfers/investments by economic kind, retaining signed refunds. Its income/expense filter uses the same SQL bucket as month totals.

Finance breakdowns that read saved purpose ids use their taxonomy labels. A historical filing with ambiguous meaning remains broad. A report comparing category distributions must keep these general rows in its denominator.
