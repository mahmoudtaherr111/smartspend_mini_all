# 0085. Two assistants, Loji and Hazem: one brain and one memory, each with its own voice and character

Status: accepted (owner, 2026-12-20). Builds on [0076](0076-voice-v4-egyptian-advisor.md) (the call's voice), [0077](0077-one-assistant-for-chat-and-whatsapp.md)
(the chat and WhatsApp agent) and [0071](0071-memory-sections-and-caps.md) (the memory).

## Context

The assistant was one character, «سمارت», with four voices to choose from; a voice only decided whether it spoke of
itself as a man or a woman. The owner wanted two characters people would feel are real: a gentle, playful woman who
jokes and laughs, and a calmer, firmer man, both working on the same money rules and remembering the same things. The
owner's limits: the call's cost may rise by 3% at most, «سمارت» goes, and the chat and WhatsApp use the same
characters.

What was measured and read before deciding (the research and lab notes of 2026-12-20, kept in the ignored `.agents/`
folder):

- gemini-4-live has no affective dialog (removed after 2.5) and no voice design; laughter is not documented. In the lab
  of 2026-12-20, asking the model outright to "start with a laugh" made three of four voices read the laugh out as
  words («ضحكة خفيفة», «ها ها»); a gentle permission made two voices laugh for real on their own.
- A call re-reads its whole instruction on every response: 100 more tokens are about +0.84% of a call, one more spoken
  word a reply about +3.4%. A character therefore has to replace words, never add them.
- Research on humour in assistants: warm humour helps, humour during a failure or worry hurts, and people who see an
  assistant as a tool trust it less when it jokes, so the choice is the person's. UNESCO advises against a female
  default and against playful answers to abuse.

## Decision

1. **Two assistants, one brain.** `contracts/personas.ts` holds their ids, names, gender and the voices the owner chose
   by ear (Loji `ar-eg-commercial-9`, Hazem `ar-eg-storyteller-8`). `api/services/personas/` holds what each is told:
   identity, character, the shared speaking rules and two example lines. Every money rule, tool, check and the consent
   gate stay one set for both.
2. **The cost is held by construction.** A character's call block replaces the former identity line and speaking
   section and stays within 300 characters of it (`api/services/personas/personas.test.ts`); humour is a word inside the sentence, not an extra
   sentence; laughter is allowed, never asked for, and the admin can switch it off (`persona_laughter`). The evaluation
   compares each assistant with the call before it, reply by reply, and the console shows the cost a minute per assistant.
3. **The person chooses, once, and can change any time.** No default: the app asks the first time the AI Center opens
   (closing it leaves Loji answering until the person chooses), from Settings («مساعدك») and the chat's header. The
   choice is the person's own, kept in `user_profiles.preferences.assistant` (`assistant.get`, `assistant.set`), so the
   call, the chat and WhatsApp agree.
4. **Switching by words costs nothing.** In the chat and on WhatsApp a short request such as «عايز أكلم حازم» is read
   by code before any model runs (`api/services/personas/switch.ts`) and answered by a fixed line from the new
   assistant. A call keeps its assistant until it ends (its voice is set when the session opens).
5. **One memory, with who heard it.** Both read the same `ai_memory_items`; a call's summary is written «مكالمة مع لوجي
   23/12: …» and every memory a call or the chat keeps carries `metadata.persona`, so one can say «لوجي قالتلي…».
6. **Human, never claiming to be human.** Each says it is an AI when asked; a flirt gets one firm line and a turn back to
   money; there is no humour while the person is worried, in debt or after an error.
7. `voice_calls.persona` and `chat_messages.persona` record who was on a call and who wrote a message (migration 0065).
   The admin turns each assistant on or off and picks its voice (`persona_<id>_enabled`, `persona_<id>_voice`); the old
   list of voices (`voice_voices`) is gone, and an app build that still sends a voice gets the assistant of that voice's
   gender.

## Consequences

- The free Gemini tier is for the lab and tests only: its terms let Google use what is sent and ask that no personal
  data be sent, so real users' calls need the paid tier. (Decision 0086 lets calls run on several projects, free or
  paid; a free project serving real users still waits for the owner's decision on consent.)
- Not in this decision: switching assistants in the middle of a call (it needs a new session with the same words), a
  custom voice for each (Tier 3 only), and a voice sample on the choice screen (it needs an audio player in the app).
