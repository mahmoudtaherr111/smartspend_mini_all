# 0096. AI reads only after a yes, and the phone chooses whose messages leave it

Status: accepted (2026-12-24). Builds on [0028](0028-bank-message-capture.md), [0049](0049-one-capture-path-model-decides.md) and
[0069](0069-accounts-from-messages.md).

## Context

What a person writes, says, photographs and asks is read by AI companies, and bank messages hold names. Someone handing
over their money's story should know who reads it before the first sentence, and a friend's message should never leave
the phone. The stores ask for the same: a public policy, a way to delete an account without the app, and an explicit yes
before data goes to an outside AI company.

## Decision

1. **One yes, on the server.** `ai_consents` keeps each yes with the version of its text, the companies it named and its
   date; a changed text (`contracts/ai-consent.ts`) or a company it did not name asks again. The procedures that send a person's words to a model, the streamed chat, a live
   call, WhatsApp and the answer to a question about a sentence refuse without it (`limitKind` `ai_consent`). Taking it
   back holds from the next request, and for the jobs that later work on what was said (memory vectors, digests, call
   summaries). Recording by hand never needs it.
2. **Asked at first use.** The app shows what is sent, to which companies, why and how to stop, the first time something
   would be sent, and leaves what was typed where it is on "not now". The companies are the ones the server is set up with.
3. **Public pages from the API.** `/privacy`, `/terms` and `/delete-account` are plain HTML without scripts. Deleting there
   goes through the app's own sign-in limits and `profile.deleteMyAccount`, or a Google sign-in that returns to the page.
4. **The phone judges the sender.** A message from a person (a number, an e-mail address, a name in Arabic
   letters) is dropped before it is stored. One from a listed bank or wallet is sent. Any other sender's messages stay on
   the phone, encrypted, until the person says whether it is a bank; a notification asks at the first
   one and again a week later. Android and the iPhone follow the same rules (the iPhone since 2026-12-25); one an iPhone's
   shortcut passes without a sender is sent.
5. **One text for bank messages** on both phones, naming who reads.

## Consequences

- A bank the catalog does not list needs one tap before its messages are recorded. They wait up to 30 days, the age past
  which the server takes no message.
- Switching on a new AI company in the console stops AI reading for everyone until they agree to the longer list; the
  console says so. One that is switched off and on again asks nobody.
- The wording describes what the software does. Whether it satisfies a law or a licence is for a lawyer.
- A new kind of data sent to a model, or a new way of choosing it, changes the text and its version.
