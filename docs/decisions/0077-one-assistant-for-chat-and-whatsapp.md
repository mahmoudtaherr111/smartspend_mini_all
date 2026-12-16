# 0077. The chat and WhatsApp are one assistant on the call's tools, streamed, with every figure written from the facts

Date: 2026-12-16. Builds on 0073 (the call's advisor and its tools), 0071 (memory) and 0038 (WhatsApp Cloud API).

## Context
The owner tried the AI Center's chat every way and found it bad: it is the keyword kernel of `api/services/ai-kernel/`
(an intent from word lists, canned answers, at most one model call, no tools), so any wording it did not expect fell
to "unknown" with a fixed menu, a follow-up («وامبارح؟») lost the question before it (no history for finance
questions), and its guide sent people to screens the phone app does not have. The live call had meanwhile become a
real assistant: tools over every money domain, a fact ledger, drafts behind a consent gate and checks on what it says,
measured on generated calls (27/30, decision 0076). The owner wants the chat to feel like a general chat assistant that
never leaves money and the app, knows all of the user's money, costs little (a Pro month carries at most 35 EGP of
chat, WhatsApp and recording AI after the call's share), and the same assistant on WhatsApp.

## Decision
1. **One assistant, the call's tools.** The chat and WhatsApp run `api/services/agent/`: a model step at a time over
   `VOICE_TOOLS` (the guide picked by topic, `appHelpTopicTool`), in a loop of at most `agent_max_steps`, with the
   call's `FactLedger`, `DraftBook` and record, change, confirm and cancel tools; their writes go through the app's
   procedures (`registerAgentApp(createVoiceAppCalls(appRouter))` in `api/boot.ts`). The kernel stays only until the
   agent passes its evaluation, behind `chat_engine` (`kernel` | `agent`); then it is deleted.
2. **Any model the admin routes, streamed and cached.** `agentModelStep` asks the admin's `chat` routes for the plan,
   then the older chatbot key, then Gemini on the server's keys; Anthropic, OpenAI-shaped and Gemini REST answers are
   streamed; a route that fails before any word was sent gives way to the next. The stable prefix (instructions and
   tools) comes first and is cached on every provider (Claude `cache_control`, OpenAI `prompt_cache_key`, Gemini and
   DeepSeek implicit), and cached tokens are priced and written to the AI ledger per step.
3. **Figures come from the facts, even mid-stream.** The model writes a figure as its fact ref (`{{f12}}`) and the
   server writes the value; a number it typed itself is held with its sentence until the sentence ends and shown only
   when the ledger, the user's own words, a date or a small count backs it (`api/services/agent/guard.ts`). Tool
   answers reach a text model without their spoken forms.
4. **A clear recording is saved at once in text channels** (the owner's decision): when the reader decides
   `auto_save`, `record_draft` writes it and the answer shows a receipt with a one-tap undo for `agent_undo_minutes`;
   unclear words still get the reader's question, and the call still reads every draft back.
5. **Limits before cost.** The plan's chat switch and daily messages, the monthly AI budget per plan
   (`agent_monthly_budget_egp`, Pro 35, read from the AI ledger), the AI token budget and the chat's own stop are
   checked before a model is paid; one turn at a time per user across channels; a retried send with the same
   `clientTurnId` gets the stored answer.
6. **The answer streams to the app** on `POST /api/chat/stream` (server-sent events: status, checked text, cards,
   done), signed in and limited like `aiProcedure`; `chat.sendMessage` stays for clients that do not stream.

## Consequences
- One place to improve the assistant for the call, the chat and WhatsApp; a tool fixed for one is fixed for all.
- The chat costs model calls on most turns where the kernel answered many locally; the budget, caching and the
  per-step ledger keep it measured, and the admin decides the routes and caps without a deploy.
- Old conversations stay readable: their kernel payloads are still returned as `structured`, the agent's as `agent`.
