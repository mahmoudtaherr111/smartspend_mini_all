# 0079. The WhatsApp report goes out when each person's own month closes, from the ledger; a year of a paid plan gets one too

Date: 2026-12-16. Builds on 0038 (the outbox and consents) and 0078 (the assistant on WhatsApp).

## Context
The monthly report job ran at 02:00 on the 1st for every Pro user: it wrote a report with a model for each of them
(paid whether or not anyone read it; the WhatsApp template carries only the month, the total and the largest
category), and the message reached people at night about the calendar month, while many people's month runs from
payday (the 10th, the 25th). The owner decided the report goes out at the end of each person's own month, and that a
paid subscriber who completes a year with the app gets a yearly one.

## Decision
1. **Hourly, per person.** The job runs every hour and sends only inside the Cairo hours from `whatsapp_report_hour`
   (10) to 21:00. A person is due when their own financial month (resolved with their payday, as every figure in the
   app) closed in the last three days, they agreed to reports, their plan has `whatsapp_report`, and no monthly report
   went to them since it closed (the outbox row is the proof).
2. **Figures, not prose.** The template's figures come from the finance layer; no model writes a report in the job.
   The written analysis is made when the person opens it in the app.
3. **Within Meta's limits.** At most `whatsapp_report_max_per_run` a run; whoever is left is due the next hour or the
   next day within the three days.
4. **A year of a paid plan** (`smartspend_yearly_report`, utility): on the anniversary of the first paid month, once a
   year, the year's records, spending and largest category; off with `whatsapp_yearly_report_enabled`.

## Consequences
- No model cost for reports nobody opens; a payday month is reported when it actually closes, in the day.
- `monthly_reports` rows written by the job carry figures only; the call's `reports` tool finds no written text in them
  and uses the in-app analysis when there is one.
- The yearly template must be approved by Meta before it can be sent (the console submits it).
