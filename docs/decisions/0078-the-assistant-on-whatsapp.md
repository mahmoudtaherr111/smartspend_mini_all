# 0078. The assistant answers on WhatsApp for linked accounts: messages kept, one reply a batch, ✅ and a push for a recording

Date: 2026-12-16. Builds on 0038 (the Cloud API, the outbox and consents) and 0077 (one assistant for the chat and
WhatsApp).

## Context
The owner wants the same assistant on WhatsApp: a full chat, and spending sent as text, a voice note or a receipt
photo recorded at once by the existing reader. Every message must belong to an account made in the app; the owner is
a person with no company, so the business stays unverified at first (250 people a day for messages we start; replies
are not limited). Since 1 October 2026 Meta charges for replies inside the 24-hour window after 1,000 a month per
number (Meta's pricing page), at about the utility rate (about $0.0036 in Egypt by third-party rate cards), so a reply
costs more than the model behind it; a reaction is reported as sent only, which suggests it is not billed, but Meta
does not say so.

## Decision
1. **Only linked accounts.** A WhatsApp belongs to an account when the app showed a code and that WhatsApp sent it
   (`whatsapp.linkCode`, a six-character code in Redis for ten minutes, opened in WhatsApp with the text typed in), or
   when it is a phone account's own number. Linking moves a WhatsApp from any other account. Someone else gets one
   pointer to the app every `whatsapp_unlinked_reply_days` and nothing more. Sign-in codes stay Meta's authentication
   template sent by us: a code sent by the person cannot prove a number they hide.
2. **Messages are kept before they are handled.** The webhook writes each message to `whatsapp_inbound` (one row per
   Meta id) and is acknowledged; the person's messages are drained after `whatsapp_debounce_ms` of quiet, one batch
   at a time on any replica, and the `whatsapp-inbound` job drains what a restart left. Words and numbers are cleared
   once handled.
3. **One reply per batch, cheapest first.** Buttons (confirm, cancel, undo) run with no model; a voice note is heard
   through `ai.speechToText` (the plan's voice seconds), a receipt photo read by `image.parseReceipt` (the plan's
   receipts feature), and the words go to the agent on the account's WhatsApp conversation. A recording alone is
   acknowledged with ✅ on the person's message and the details with the undo in a push notification; with no push,
   one text with an undo button (`whatsapp_ack_mode`: reaction, text or both). Anything else is one message.
4. **It feels like a person typing, and never claims to be one.** The message is marked read at once with the typing
   indicator (renewed past WhatsApp's 25 seconds), and the reply waits for the time its length takes to type
   (`whatsapp_typing_*`), counted from when the batch started; a recording has no wait.
5. **Every message we send is measured.** Each reply and reaction is a `whatsapp_messages` row with Meta's id, so the
   status webhook records its pricing category and whether Meta billed it (`billable`).
6. **Limits per plan** in the console: `whatsapp_chat` and `whatsapp_voice_notes` per plan, `whatsapp_daily_messages`,
   and the assistant's monthly AI budget of decision 0077.

## Consequences
- The first live messages show whether a reaction is billed; the console shows each kind's cost and the mode can be
  switched without a deploy.
- Unverified, the business reaches 250 people a day with messages it starts (reports, reminders, sign-in codes);
  replies to people who write are not limited.
- A person who uninstalls the app keeps WhatsApp; their recordings are acknowledged with an undo button instead.
