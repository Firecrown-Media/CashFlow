---
name: Live forecast parity (Analytics ↔ Cash Forecast)
description: Constraints for keeping Analytics' Cash vs Forecast report numerically identical to the Cash Forecast tab.
---

The Analytics "Forecast vs Actual (Weekly)" report computes its forecast live via a shared hook that re-runs the Cash Forecast pipeline (queries → shared engine). There are no snapshots by explicit user choice: past weeks show the latest current forecast.

**Rules:**
- Any change to Cash Forecast preprocessing (AR date projection, pay-day weights, billing collection spread, typed-forecast grouping) must go into the shared engine's pure helpers, not just the Forecast page's memos — otherwise Analytics silently diverges.
- Parity gotcha: the Forecast tab's default weekly view hides 2027+ items (`showBeyond2026: false`); the live hook must use the same default or totals won't match.
- Week convention: Sunday-start weeks everywhere; transaction timestamps must be bucketed by UTC calendar date (matching the rest of Analytics), while forecast dates are local calendar dates.
- Forecast categories are name strings (AP categories, recurring labels, typed lines) matched to transaction categories by normalized name; excluded categories (Internal, Owner's Loan, Motion Museum) must be applied by name on the forecast side and by id on the actual side, and net totals must be summed from the displayed rows so the table reconciles.

**Why:** Code review caught real divergences (beyond-2026 policy, timezone week boundaries, excluded-category net mismatch) after an e2e test had already shown exact parity for the happy path.
