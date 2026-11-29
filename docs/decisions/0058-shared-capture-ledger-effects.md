# 0058. Shared effects for captured and recorded payments

Status: accepted.

## Decision

Keep the bank reader responsible for the completed payment, its amount, direction and source evidence.
Use the shared ledger writer for financial meaning and the durable commitment queue for captured and
typed payments. Check the capture linking feature at processing time. A narrow recent scan covers bank
rows saved before the writer queued them.

When a refund matches one captured purchase, use its compatible stored taxonomy purpose. A broad historical
filing stays broad. The refund still follows the ledger's negative-expense convention.

Use the saved item's clause when evaluating a commitment. A model proposal or a learned bank sender can
suggest a question. Automatic linkage requires independent evidence plus amount, ownership, direction and
an eligible occurrence. The same amount in another item cannot borrow that evidence. Card repayments can
only pay card commitments and excluded own movements cannot settle an obligation.

These changes use the existing ledger schema and decision 0056's recovery queue.
