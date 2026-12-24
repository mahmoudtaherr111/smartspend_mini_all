/**
 * The guide's titles and steps in English, by topic and in the same order as `knowledge-base.ts`, for a reader whose
 * app is in English. `knowledge-base.test.ts` holds each topic to its Arabic one: the same number of steps, and every
 * screen it names spelled as the app's English strings spell it.
 */
export const SITE_GUIDE_ENGLISH: Record<string, { title: string; steps: string[] }> = {
  "expenses:add": {
    title: "Record an expense or income",
    steps: [
      "Open the “Record” tab.",
      "Write the sentence in the box at the bottom and send it, or tap the mic and speak.",
      "The app records it and shows you what was recorded; if something is missing, it asks you.",
      "To enter the amount and category yourself, use “Manual Record”.",
    ],
  },
  "expenses:edit": {
    title: "Edit or delete a recorded transaction",
    steps: [
      "In the “Record” tab, open “Latest transactions” and tap “See all”, or use “Search transactions”.",
      "Tap the transaction.",
      "Choose “Edit transaction”, change what you need and save, or delete it.",
      "After deleting, an “Undo” button appears in case you change your mind.",
    ],
  },
  "expenses:bank_messages": {
    title: "Record bank and wallet messages automatically",
    steps: [
      "Open “More” and scroll to the “Bank messages” card.",
      "On Android, tap “Turn on bank message recording” and allow access; on iPhone, tap “Connect Shortcuts” and follow the steps.",
      "Review the transactions waiting for your answer in “Bank transactions”.",
      "You can change the settings or delete the message data from “Bank message settings”.",
    ],
  },
  "wallet:add_wallet": {
    title: "Add a wallet, card or account",
    steps: [
      "In “More”, open “Wallets and cards”.",
      "Tap “Add a wallet or card”, choose the bank or wallet, and enter the balance you have now.",
      "If the balance is different later, open the wallet and tap “Edit balance and name”.",
      "To have bank messages recorded on this card automatically, tap “Link it to bank messages”.",
    ],
  },
  "people:debts": {
    title: "People and debts (owed to you and by you)",
    steps: [
      "Record the loan in the “Record” tab with a sentence that names the person (“Lent Ahmed 500”).",
      "To see where you stand with each person, open “More”, then “People and debts”.",
      "You can add someone from “Add a new person” and edit their details.",
    ],
  },
  "budgets:create": {
    title: "Create a monthly budget",
    steps: [
      "In “More”, open “Monthly budgets”.",
      "Tap “New monthly budget”, choose the category and enter the limit.",
      "Tap “Add the budget”. You can change it later from “Edit the budget”.",
      "Or tell the assistant “Make a food budget of 3000” and confirm.",
    ],
  },
  "goals:create_goal": {
    title: "Create a savings goal",
    steps: [
      "In “More”, open “Saving goals”.",
      "Tap “New saving goal” and enter the name, the amount, and the date if you know it.",
      "Tap “Create the goal”. You can change or delete it from “Edit goal”.",
      "Or tell the assistant “I want to save 20,000 for Umrah in a year” and confirm.",
    ],
  },
  "commitments:add": {
    title: "Commitments: installments, subscriptions, bills and savings circles",
    steps: [
      "In “More”, open “My commitments”.",
      "Tap “Add a commitment”, choose its type, and enter the amount and the date.",
      "When you pay, record the payment in the “Record” tab (“Paid the fridge installment”).",
      "The month's dates and what's available until payday are in the “Calendar” tab.",
    ],
  },
  "calendar:payday": {
    title: "The calendar and what's available until payday",
    steps: [
      "Open the “Calendar” tab.",
      "You'll find what's available until payday and the coming dates; tap “Paid it” beside a date you've paid.",
      "To keep it accurate, update your balances in “Wallets and cards” and set your day in “Money preferences”.",
    ],
  },
  "settings:money_month": {
    title: "The day your financial month starts, and payday",
    steps: [
      "Open “More”, then “Settings”, then “Money preferences”.",
      "Turn on “I have a fixed payday” and choose the day, or let the month start on the 1st.",
      "Enter your monthly income if you like, and save.",
    ],
  },
  "stats:overview": {
    title: "Stats: what you spent on",
    steps: [
      "Open the “Stats” tab and choose the month.",
      "Tap a category to see its transactions.",
      "From the same tab you can open “Seasons”.",
    ],
  },
  "stats:seasons": {
    title: "Spending seasons (Ramadan, Eid, back to school, summer)",
    steps: ["Open the “Stats” tab.", "Tap “Seasons” and choose the season."],
  },
  "reports:monthly": {
    title: "The monthly report, comparison and year in the AI Center",
    steps: [
      "Open the “AI Center” tab.",
      "Choose “Month” for the report, or “Compare” or “Year”.",
      "If the month has no report yet, ask for one; you can also “Export the report”.",
    ],
  },
  "ai:assistant": {
    title: "The assistant: chat and calls",
    steps: [
      "Open the “AI Center” tab.",
      "Choose “Chat” and write your question, or “Calls” to talk to it.",
      "You can start a “New chat” at any time.",
    ],
  },
  "plans:coach_plan": {
    title: "Make a plan and follow it with Loji or Hazem",
    steps: [
      "Add your commitments in “My commitments”.",
      "Talk to Loji or Hazem in the “AI Center” and say your goal (reach payday, pay off a debt, eat out less); once you agree on steps, they ask to save them.",
      "Follow the dates and what's available in the “Calendar” tab.",
    ],
  },
  "business:work_account": {
    title: "Work account (keep work spending separate)",
    steps: [
      "In “More”, open “Work account”.",
      "Create the account and add the business categories.",
      "Switch between work and personal; “Switch to personal” takes you back.",
    ],
  },
  "plans:subscription": {
    title: "Your plan and subscribing to Pro",
    steps: [
      "In “More”, open “My plan” to see “Pro Plan Features” and subscribe.",
      "If you subscribed before on another phone, tap “Restore purchases”.",
      "To cancel, open “Cancel Subscription”; it takes you to the store's subscriptions page.",
    ],
  },
  "settings:notifications": {
    title: "Notifications and appearance",
    steps: [
      "Open “More”, then “Settings”.",
      "Choose “Notification settings” and turn what you want on or off.",
      "In “Appearance”, choose light, dark or the same as your phone.",
    ],
  },
  "settings:personal_questions": {
    title: "Questions about you (so the assistant understands you)",
    steps: ["Open “More”, then “Settings”.", "Choose “Personal questions” and answer the ones you like."],
  },
  "settings:export": {
    title: "Export your data (Excel or CSV)",
    steps: ["Open “More”, then “Settings”.", "Choose “Export my data”.", "Choose the period and file type, and export."],
  },
  "settings:security": {
    title: "Security: PIN, fingerprint and devices",
    steps: [
      "Open “More”, then “Settings”.",
      "In “Security and privacy”, turn on the PIN or fingerprint.",
      "In “Signed-in devices”, see your devices and sign out of any of them.",
    ],
  },
  "settings:privacy": {
    title: "My data, privacy and deleting the account",
    steps: [
      "Open “More”, then “Settings”.",
      "Choose “Data & Privacy” (where AI reading can be turned off) or “Terms and privacy”.",
      "To delete your account, tap “Delete my account” in “Settings”; it asks you to confirm.",
    ],
  },
  "support:help": {
    title: "Help and support",
    steps: ["In “More”, open “Help center”.", "Search the common questions, or open a new support request."],
  },
  "notifications:inbox": {
    title: "Notifications inbox",
    steps: ["Open “More” and tap the bell or “Notifications”."],
  },
  "whatsapp:link": {
    title: "Link the assistant on WhatsApp",
    steps: [
      "Open “More”, then “WhatsApp assistant”.",
      "Tap link; WhatsApp opens with a code ready — send it as a message and you're done.",
      "On the same screen you can unlink it, or turn the monthly report and reminders on or off.",
    ],
  },
};
