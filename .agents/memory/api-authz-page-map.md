---
name: API authz page map
description: How role/page access is enforced for backend API routes, and the trap with unmapped route prefixes.
---

Backend page-access enforcement lives in `requirePageAccess` (server/auth.ts), driven by `PATH_PAGE_MAP` (an array of `{ prefix, pages }`). A request is allowed if the user's role grants ANY of the mapped pages for the matching prefix.

**Rule:** when adding a new `/api/<thing>` route family, add a `PATH_PAGE_MAP` entry for `/<thing>` mapped to the page(s) that should gate it.

**Why:** unmapped prefixes do NOT default-deny — they fall through as "open to any authenticated user." So forgetting to map a new admin/forecast-only endpoint silently exposes it to every logged-in user (e.g. credit-cards CRUD was initially reachable by users without Forecast access).

**How to apply:** admin role bypasses the check entirely; reference-data GETs (categories/subsidiaries) are always allowed. Map new endpoints to the page that owns the feature (e.g. credit-cards -> ["forecast"]).
