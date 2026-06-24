---
name: Page-based access control (roles)
description: How named roles gate page/feature access in CashTrack, and the rules to keep it from breaking.
---

# Named roles & page access

Roles gate which pages/features a user can use. `roles` table has `pages text[]`; the shared `APP_PAGES` catalog in `shared/schema.ts` is the single source of page keys. `admin` is a hardcoded super-role (full access, never stored-gated). `allowed_users.role` is the source of truth and is copied into `users.role` on login; changing it must propagate to both tables so it takes effect without re-login.

## Default-open authorization is deliberate
`requirePageAccess` (server/auth.ts) grants access if the user's role has ANY page mapped to the request's path prefix (`PATH_PAGE_MAP`). **Unmapped `/api` endpoints fall through as allowed for any authenticated user.**

**Why:** this is an internal, fully allow-listed tool; reference-data GETs and page-agnostic endpoints must stay reachable, and flipping to default-deny would silently 403 any endpoint not yet mapped.

**How to apply:** when adding a NEW page-specific or sensitive endpoint, you MUST add its prefix to `PATH_PAGE_MAP`, or it will be open to every authenticated user. An endpoint shared by multiple pages must map to ALL of those pages (e.g. `/pnl-entries` → `["analytics","forecast"]`) or users with only one of them get a broken page.

## Role lifecycle integrity (don't orphan users)
- Assigning a role to a user validates it exists (or is `admin`) — reject unknown names, else the user gets zero pages.
- Renaming a custom role must cascade the new name onto `allowed_users.role` and `users.role`.
- Deleting a custom role must be blocked while anyone is still assigned to it.
- Built-in roles: `admin` immutable; `limited` (and other `isSystem`) can have pages edited but not renamed/deleted.

Note: integration routes (`registerChatRoutes`/`registerImageRoutes`) are exported but NOT wired into routes.ts, so they don't factor into the gate.
