---
name: AR collection date projection
description: How the cash forecast decides WHEN an AR invoice will be collected
---

Projected AR collection date = the invoice's OWN due date + the customer's
average days paid past due (floored at 0), NOT invoiceDate + some average age.

**Why:** Anchoring on invoiceDate + an age-derived "avg days to pay" smears
every open invoice into the current week — future-dated invoices (e.g. due in
August) get projected before today and then clamped to today, so they wrongly
appear as collected "this week." Due-date anchoring keeps each invoice in the
period around its own due date.

**How to apply:**
- Customer lateness is computed live from AR aging (`daysPastDue`, max(0,·)),
  averaged per customer using the normalized customer key, EXCLUDING
  in-collections / written-off / credit (amount<=0) rows so they don't bias it.
- The forecast still clamps past-due projections to today (overdue = collect
  soon) — keep that clamp.
- Per-invoice amount contribution is unchanged; this only shifts *timing*, so
  total AR inflow over the full horizon must stay identical.
