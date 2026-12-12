# Ten simulated people

`run.mjs` plays ten people using the phone app at the same time against a running API. It sends the same HTTP calls
the Flutter app sends (`mobile/packages/smartspend_api`, the outbox in `mobile/app/lib/src/features/ledger/offline/`),
so the server cannot tell them from phones. The people are in `personas.mjs`:

| Id | Who | What they do that others don't |
| --- | --- | --- |
| `student` | University student | Small amounts, Arabic-Indic digits, a sentence with no amount |
| `salaried` | Employee on a salary | Salary, rent commitment, a budget and a saving goal, edits |
| `freelancer` | Freelancer | English and Arabic in one sentence, a dollar amount |
| `family` | Head of a family | Several items in one sentence, school and gam3eya commitments, litres next to money |
| `messy` | Types fast | Typos, Franco-Arabic, no spaces, emoji, amounts in words |
| `brands` | Uses brand names | Netflix, Shahid, Talabat, Uber, InstaPay, in Arabic and English |
| `subscriptions` | Many subscriptions and installments | Adds five commitments, pauses, resumes and changes them |
| `retrier` | In a hurry | Double-taps save, resends after a lost answer, edits and deletes |
| `breaker` | Tries to break things | Negative, zero and absurd amounts, SQL and HTML in a sentence, a wrong password, empty messages, someone else's transactions |
| `twoDevices` | One account on a phone and a tablet | Records on one while browsing on the other, deletes on one while editing on the other, signs the other out |

Each person signs up with a fresh number, opens the app, records their sentences, answers the app's questions, adds
commitments, asks the AI Center, browses, and at the end checks that the server holds exactly what they did.

## What it reports

`report.md` and `results.json` under `.agents/sim/<time>/` (git-ignored), worst first:

- **bug**: a 5xx or internal error, a timeout, a double booking, a deleted row that still opens, one person seeing or
  changing another person's rows, a signed-out device that still works.
- **wrong**: the app's reading differs from what a careful person would book (amount, income or expense, booked
  when it should have asked, money read where there is none).
- **rough**: works, but a person would stumble: a question about a clear sentence, an empty or very slow AI answer, a
  refusal a person did not expect.
- **info**: refusals by plan or rate limit, and similar notes.

Plus the speed of every procedure (p50, p95, max) and a table of every sentence with how it was read.

## Running it

It writes accounts and rows, so run it only against a local server on a throwaway database; it refuses any other
address unless you pass `--allow-remote`. Phone sign-up must not need a WhatsApp code (`whatsapp_otp_enabled` off,
the default on a fresh database).

```bash
npm run dev                                   # the API on port 3000, in another terminal
node scripts/sim/run.mjs                      # one session each, about 5 minutes at a person's pace
node scripts/sim/run.mjs --minutes 60         # people keep coming back for an hour
node scripts/sim/run.mjs --only messy,brands  # some of them
node scripts/sim/run.mjs --speed 5            # think five times faster than a person
node scripts/sim/run.mjs --ai-calls 20        # at most 20 model-backed calls per person
```

With the server's real model keys the readings and the AI Center answers are real, and so is their cost: one session
each is about 80 model calls in all, and `--ai-calls` caps every person.

### Without model keys: the stand-in model

With no working model key every reading fails («مش قادرين نقرا الجملة دلوقتي»). `fake-model.mjs` is a stand-in model on
this machine that speaks the OpenAI-compatible protocol, answers after a delay like a hosted model's, and reports
prompt caching the way Gemini and OpenAI do. `use-fake-model.ts` adds it as the first provider in the LOCAL database,
through the same `ai_providers` and `ai_models` rows the admin console writes (it refuses any other database):

```bash
node scripts/sim/fake-model.mjs &             # port 3998; FAKE_MODEL_READ_MS=700-1800 FAKE_MODEL_CHAT_MS=1500-4500
npx tsx scripts/sim/use-fake-model.ts         # --remove takes it out again
FAKE_MODEL_SLOW=0.2 node scripts/sim/fake-model.mjs   # one call in five takes 25-40 s
```

It is not smart: amounts by pattern, categories by keyword. A run with it tests everything around the model (the
reading guard, saving, questions, limits, the AI Center's plumbing, speed with ten people), and its wrong readings say
nothing about the real model. `GET http://127.0.0.1:3998/stats` counts calls and prompt tokens.

The API needs MySQL 8 like production: MariaDB refuses `CAST(? AS JSON)`, which the AI Center uses.

`fake-api.mjs` is a stand-in that only checks the simulation itself (`FAKE_BUGS=1` plants faults it must catch):

```bash
node scripts/sim/fake-api.mjs 3999 & node scripts/sim/run.mjs --base http://localhost:3999 --speed 50
```

## What it does not cover

It drives the API, not the screens: layout, taps, the keyboard, the voice call's audio and bank-message capture need
the app itself on a device. For that, on Windows: an Android emulator from Android Studio with
`flutter test integration_test` (or Maestro flows) from `mobile/app`, pointed at the same local API. iOS needs a Mac,
or a paid device farm such as Firebase Test Lab or BrowserStack.
