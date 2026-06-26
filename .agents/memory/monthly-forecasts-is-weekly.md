---
name: monthly_forecasts table holds WEEKLY typed forecast
description: The monthly_forecasts table / `month` field / /api/monthly-forecasts route now store weekly data despite the name.
---

The typed/imported "Import Forecast from Excel" feature on the Forecast page
was migrated from by-month to by-week. To avoid a risky column/table rename +
DB migration, the names were kept but the SEMANTICS changed.

**The rule:** `monthly_forecasts.month`, the `/api/monthly-forecasts` routes,
storage `*MonthlyForecast*` methods, and the `MonthlyForecast` type all now hold
a **Sunday week-start date "YYYY-MM-DD"**, NOT a month "YYYY-MM". Treat any
mention of "monthly forecast" in this codebase as weekly typed-forecast data.

**Why:** the user asked to replace the monthly typed forecast with a weekly one
(shown only in the Weekly view). Renaming the table/column/route/type across
frontend + backend + a DB migration was higher risk than reinterpreting the
field, so the low-churn path was chosen and documented with code comments.

**Weekly vs monthly view must always match:** the typed forecast shows in BOTH
views. computeForecast merges excelByWeek whenever no vendor filter is active;
the weekly view buckets each week into its Sunday week-start period, the monthly
view rolls each week up into startOfMonth(weekDate) keyed "yyyy-MM" (same key the
monthly invoice/manual events use, so they merge into one period). Ending balance
is identical across views by construction. Merge stays suppressed under a vendor
filter so the vendor breakdown stays AP-scoped.

**How to apply:**
- Week-start = Sunday everywhere (weekStartKey normalizes any date to its Sunday)
  to align typed weeks with the weekly view's getDay()-based event buckets.
- Backend validates `month` as `^\d{4}-\d{2}-\d{2}$` (a real calendar date).
- Frontend `isWeekKey` guard ignores any stale legacy `YYYY-MM` rows so they
  can't create malformed forecast periods; `strictDate` rejects overflow dates.
- Do NOT confuse this with the separate `weekly_forecasts` table, which powers
  the Analytics "Forecast vs Actual (Weekly)" card — different feature.
