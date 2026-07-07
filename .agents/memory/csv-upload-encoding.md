---
name: CSV upload encoding (Excel exports)
description: Why CSV uploads silently import 0 rows or fail, and how to decode them
---

Uploaded CSVs must NOT be decoded with `buffer.toString("utf-8")` alone. Excel
exports break that assumption:
- "CSV UTF-8 (Comma delimited)" → UTF-8 **with BOM** (EF BB BF)
- "Unicode Text (.txt)" → **UTF-16LE with BOM** (FF FE), often tab-delimited
- "CSV (Comma delimited)" → **Windows-1252 / Latin-1**, no BOM

**Why:** Decoding UTF-16 as UTF-8 yields garbage interleaved with NUL bytes, so
the header names never match the column aliases and every row is skipped —
importedCount 0 with no obvious error. Latin-1 files with accented names decode
to replacement chars and mismatch too. A leading BOM also corrupts the first
header name so that column silently won't match.

**How to apply:** Route all CSV import buffers through `decodeCsvBuffer()` in
server/routes.ts (sniffs UTF-16 LE/BE BOM, UTF-16LE-without-BOM via NUL bytes,
Latin-1 fallback when UTF-8 yields \uFFFD, always strips leading BOM). All four
import routes (transactions, ap-aging, ar-aging, ar-customer-history) use it —
add any new CSV importer to the same helper instead of re-decoding inline.
