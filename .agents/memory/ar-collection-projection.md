---
name: AR collection date projection
description: How the cash forecast decides WHEN an AR invoice will be collected
---

Projected AR collection date = the invoice's OWN invoice date + the customer's
uploaded "Average Days to Pay" (counted FROM the invoice date). Customers with no
uploaded number default to net 30 (invoiceDate + 30).

**Why:** The business tracks a per-customer average days-to-pay measured from the
invoice date and wants that number to drive timing directly. A uniform net-30
fallback keeps un-profiled customers reasonable without smearing them into the
current week.

**How to apply:**
- The uploaded averages live in `ar_customer_history` (customerName +
  avgDaysToPay). They are imported via a SEPARATE "Import Avg Days to Pay" button
  in the AR Aging section on the Cash Forecast page — NOT on the AR Aging page
  (that page stays read-only, derived only from the aging detail).
- Importing the aging detail does NOT recompute or overwrite the averages; the
  two importers are independent. `/api/ar-customer-history/calculate` still exists
  but is unused/legacy.
- Join the avg-days report to the aging report by COMPANY ID first, not name:
  the two exports spell customer names slightly differently, so name-only
  matching mis-aligns them. Company id is the identity for ar_customer_history
  (name is not unique); match by id when present, fall back to normalizeVendorKey
  name only for rows with no id, and a no-id row must never overwrite an id-keyed
  row of the same name.
- Match customers with the shared normalizeVendorKey (trim/collapse/lowercase)
  as the fallback when no company id is present.
- The forecast still clamps past-due projections to today (overdue = collect
  soon) — keep that clamp.
- Per-invoice amount contribution is unchanged; this only shifts *timing*, so
  total AR inflow over the full horizon must stay identical.
