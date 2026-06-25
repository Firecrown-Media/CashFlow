---
name: Ramp bill outstanding balance
description: How to compute the true open AP balance from a Ramp bill payload (credits + payments, not just gross).
---

Ramp's bill `amount` (a money object `{amount, minor_unit_conversion_rate}`) is the **gross** invoice total, not the outstanding balance.

A bill can still have `payment_status: "OPEN"` while carrying a **partial payment**. The amount already paid/applied lives in fields that are SEPARATE from each other:
- `applied_vendor_credits` — array of money objects (vendor credits applied).
- `payment` — a single object whose `.amount` is a money object (applied/scheduled payment). May also appear as a `payments` array on other bills.

**Rule:** outstanding balance owed = `abs(gross) - sum(applied_vendor_credits) - sum(payment/payments amounts)`, clamped at `>= 0`.

**Why:** real-world bug — Omeda INV-42028 was gross $301,639.44 with a $103,200.00 `payment` applied; AP aging must show the $198,439.44 net, not the gross. The code originally only subtracted credits, so any bill with a payment-but-still-OPEN was overstated.

**How to apply:** see `extractAppliedCredits` + `extractAppliedPayments` in `server/ramp.ts`. Residual caveat: this nets ALL values under `payment`/`payments`, so if Ramp ever returns purely *scheduled/unsettled* payments there, AP could be understated — revisit if that surfaces.
