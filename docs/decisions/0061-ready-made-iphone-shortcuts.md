# 0061. Ready-made iPhone shortcuts, one per word a bank writes

Status: accepted.

## Context

An iPhone app cannot read SMS. Bank messages reach SmartSpend through a Shortcuts automation that runs the App
Intent `RecordBankMessageIntent` (decision 0028). Until iOS 26 the person built that automation by hand: open
Shortcuts, the Automation tab, a new Message automation, a word to look for, "run immediately", then our action with
the message passed in. Few people finish that, and the app could not tell whether they had.

From iOS 27 an automation is part of a shortcut: its first step is the trigger ("when I receive a message that
contains …"). A shortcut shared by an iCloud link brings its trigger with it, turned off, and the person turns it on
with one switch. Apps such as Say already hand out such shortcuts, one per currency word. A Message trigger takes a
single word, and no Apple interface lets an app install an automation itself.

## Decision

1. The owner builds one shortcut per word Egyptian banks and wallets write next to an amount («جم», «EGP», «جنيه»,
   «ج.م»), on an iPhone with iOS 27 and the store build: the Message trigger with that word, then «تسجيل رسالة بنك في
   SmartSpend» with the shortcut's input as the message, the word, and the shortcut's version. Confirm Before Run
   off, Show When Run off. Each is shared as an iCloud link and pasted in the console (`capture_ios_shortcuts`: word,
   link, version, "most common", the banks that write it). A word without a link is not offered.
2. In the app, once capture is connected, the iPhone shows two steps: tap «ضيف» (the link opens, Add Shortcut), then
   turn on the shortcut's Automation switch. The words this person's banks write come first (`capture.iosShortcuts`:
   banks seen in their messages, else the most common words).
3. iOS tells no app whether an automation is on, so the proof is a run: the App Intent notes when each word's shortcut
   last ran and with which version. A word that ran shows «شغّالة · آخر رسالة …»; a newer published version is offered
   as «حدّث»; once any message came through, the steps fold away.
4. Before iOS 27, or before any link is published, the manual steps stay.
5. The App Intent tells the person what became of each message in a local notification (decision 0060). A message
   that arrives while capture is not connected waits in the phone's capture queue and goes the capture way once it
   is; it is no longer handed to the typed-entry reader.

## Consequences

Setup on iOS 27 is two taps per word, and the app knows which words work. The links live on the server, so a rebuilt
shortcut needs no app release. A shortcut finds our action by the app's bundle id: links made from the store build
work for store installs; a test install whose bundle id differs needs links made from that install. Whether iOS 27
keeps Confirm Before Run off in a shared shortcut, and whether its new "notification from an app" trigger passes the
notification's text, is to be checked on a device before the links are published.
