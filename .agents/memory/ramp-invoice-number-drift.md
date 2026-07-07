---
name: Ramp invoice number drift orphans invoice-keyed data
description: Why anything keyed on AP invoice number can silently break after a Ramp sync
---

Ramp's per-bill invoice number is NOT stable across syncs. It is derived by
falling back through `invoice_number -> number -> id` (server/ramp.ts), so the
same bill can come back under a different string when the `invoice_number`
field gets populated/edited in Ramp, or when a plan was first created on a
CSV-imported version of the bill.

**Consequence:** any data keyed by (vendor + invoice number) — payment plans
(ap_installments), and the sync's override/category/creditCard restore — can
silently orphan itself when the invoice number drifts. Plans still exist in the
DB but no longer match a bill, so the forecast falls back to a whole-bill
outflow and the plan looks "lost".

**How to apply:** when re-import can change the invoice number, don't rely on
exact key match alone. Re-attach by a secondary stable signal — unique
(normalized vendor + same amount) — and only when the match is unambiguous and
the target doesn't already own that data. This is how Ramp sync re-attaches
payment plans (rekeyApInstallments).
