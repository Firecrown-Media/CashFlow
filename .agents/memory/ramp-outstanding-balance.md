---
name: Ramp bill outstanding balance
description: How to compute the true open AP balance from a Ramp bill payload — net credits and APPLIED (not scheduled) payments.
---

Ramp's bill `amount` (a money object `{amount, minor_unit_conversion_rate}`) is the **gross** invoice total, not the outstanding balance. To get the open balance for AP/cash forecasting, net out two things:

1. `applied_vendor_credits` — always subtract (vendor credits applied).
2. **Applied** payments — but NOT merely **scheduled** ones. This distinction is critical.

**Why the distinction matters:** almost every still-OPEN Ramp bill carries a *scheduled* full payout (e.g. an ACH payment with `approval_status: PENDING`/`APPROVED`, a source bank account, `paid_at: null`) that has not been released yet. Subtracting those treats unpaid bills as paid and zeroes out essentially the entire AP. (Real incident: a naive "subtract all payments" version zeroed ~540 of 549 open bills.)

**Rule for a payment to count as applied (reduce the balance):**
- It must NOT be awaiting release — skip `approval_status` of `PENDING` or `APPROVED`.
- It must NOT cover the whole remaining balance — a full payment on a still-OPEN bill is by definition a scheduled payout, because a settled one would flip the bill to `PAID` (which we already filter out). So only **partial** applied payments reduce the balance.

Net = `max(0, gross - credits - applied_partial_payments)`.

**Direction of safety:** prefer overstating AP (showing gross) over understating it (hiding a bill that's still owed). The rule above errs that way.

**Caveats:** payments live in a `payment` object and/or a `payments` array; aggregate both. Currency code is currently ignored (single-currency assumption). The status heuristic is empirical to this tenant — revisit if Ramp payload semantics differ.

**Update (Aug 2026):** a bill can stay `OPEN` for days with a full `APPROVED` ACH payment whose `effective_date`/`payment_date` has already passed — the money HAS debited the bank (real incident: invoice paid 8/3 still showed as full AP). Rule refined: an APPROVED payment with pay date <= today counts as applied (released payout), and bills whose balance nets to zero are skipped as `settled:zero-balance`. Also: `payment` and `payments` repeat the same payment object — dedupe by payment id before summing.
