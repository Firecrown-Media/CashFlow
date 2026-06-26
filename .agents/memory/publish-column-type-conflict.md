---
name: Publish column-type cast conflict
description: How to resolve a publish-time "column cannot be cast automatically" error without overwriting production data.
---

When Replit Publish fails with `column "X" cannot be cast automatically to type Y`
(classic case: a dev column changed from `text` to `text[]`), the publish flow's
only built-in escape hatch is "Copy your development database schema & data to
production" — which OVERWRITES live data. Do not use it if the user wants to keep
production data.

**Rule:** never run DDL against production yourself and never script a prod
migration. Instead, remove the conflict on the dev side so publishing becomes
purely additive.

**How to apply (the pattern that worked for `ap_vendor_priorities.invoice_numbers`):**
- Revert the dev column back to the prod-compatible scalar type (e.g. `text`).
- Preserve the richer app shape (e.g. `string[]`) by JSON-encoding it into the
  text column in the storage layer (encode on write, decode on read), and keep
  the public TS type via an `Omit<... > & { field: richType }` override on the
  `$inferSelect` type so frontend/API contracts don't change.
- Make the decoder tolerant of any legacy value already in prod (e.g. the
  Postgres array-literal `{"163724"}`) so pre-existing rows still read.
- Apply the dev-side type change with `executeSql` (development) using
  `ALTER ... TYPE text USING (to_json(col)::text)`, then run `db:push` to confirm
  zero diff. After that, normal Publish applies only additive changes.

**Why:** additive schema changes (new tables, new nullable columns) publish
cleanly; only type changes that need a non-trivial cast trigger the destructive
overwrite prompt. Keeping the column type stable across dev/prod sidesteps it.
