---
name: Entity scope 0 = default entity
description: Durable decision for per-entity cash tracking scope normalization
---

Default-entity data is stored as `entity_id = 0` in unique-indexed tables and as `null` in nullable-entity tables.

**Why:** Postgres treats NULLs as distinct in unique indexes, which silently breaks upsert/replace semantics; and mixing `0` with the real default entity id would split the same logical scope across two keys.

**How to apply:** Any new entity-scoped table or endpoint must normalize identically on read AND write (never write the default entity's real id where 0 is the convention), keep replace/clear operations scoped to a single entity, validate entity ids server-side, and scope AR by the customer→entity mapping (survives re-imports) rather than tagging imported rows. Intercompany transfer receivers must be validated against the EFFECTIVE owner (null → default).
