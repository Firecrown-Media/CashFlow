---
name: drizzle-kit push interactive column prompts
description: Why drizzle db:push stalls on rename-vs-create prompts and how to apply column changes non-interactively
---

When a Drizzle column changes type (e.g. `text` -> `text[]`) or is otherwise
ambiguous, `npm run db:push` (drizzle-kit push) shows an interactive
arrow-key prompt: "Is <col> created or renamed from another column?". This
prompt reads the raw TTY — piping newlines (`printf '\n' | ...`) does NOT
select an option, so the push stalls and never applies.

**How to apply:** Don't fight the prompt. Run the DDL directly against the DB
(via the `executeSql` callback in code execution) — e.g.
`ALTER TABLE t ADD COLUMN new_col <type>; ALTER TABLE t DROP COLUMN old_col;`
— then run `npm run db:push` once more to confirm it reports no pending diff
(`Changes applied` with nothing to do). Choose "create column" semantics when
the type changes, since a rename can't convert the old column's data to the
new type.

**Why:** A type change isn't a true rename; Postgres can't auto-cast
`text` -> `text[]`. Adding the new column + dropping the old keeps the schema
clean. Watch for data loss on the dropped column — backfill first if the old
values matter (`new_col = ARRAY[old_col]` for single->array).
