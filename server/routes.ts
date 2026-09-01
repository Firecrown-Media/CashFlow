import type { Express, Request, Response, NextFunction } from "express";
import type { Server } from "http";
import { storage } from "./storage";
import { api } from "@shared/routes";
import { normalizeVendorName } from "./storage";
import { z } from "zod";
import OpenAI from "openai";
import multer from "multer";
import Papa from "papaparse";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import { Pool } from "pg";
import { Resend } from "resend";
import { fetchRampBills, fetchRampEntities, type RampEntity } from "./ramp";

// Upsert app entities from Ramp's entity list: match by ramp entity id, create
// missing ones, and refresh names for ramp-linked rows. Also makes sure exactly
// one default entity exists (prefers one whose name contains "Firecrown").
async function syncEntitiesFromRamp(rampEntities: RampEntity[]): Promise<{ created: number; updated: number; total: number }> {
  await storage.ensureDefaultEntity();
  let created = 0;
  let updated = 0;
  const existing = await storage.getEntities();
  const byRampId = new Map(existing.filter(e => e.rampEntityId).map(e => [e.rampEntityId as string, e]));
  const byName = new Map(existing.map(e => [e.name.trim().toLowerCase(), e]));
  for (const re of rampEntities) {
    const match = byRampId.get(re.id);
    if (match) {
      if (match.name !== re.name) {
        await storage.updateEntity(match.id, { name: re.name });
        updated++;
      }
      continue;
    }
    // Link an existing same-named entity (e.g. the seeded default) to Ramp.
    const nameMatch = byName.get(re.name.trim().toLowerCase())
      ?? existing.find(e => !e.rampEntityId && /firecrown/i.test(e.name) && /firecrown/i.test(re.name));
    if (nameMatch && !nameMatch.rampEntityId) {
      await storage.linkEntityToRamp(nameMatch.id, re.id, re.name);
      byRampId.set(re.id, nameMatch);
      updated++;
      continue;
    }
    const row = await storage.createEntity({ name: re.name, rampEntityId: re.id });
    byRampId.set(re.id, row);
    created++;
  }
  const total = (await storage.getEntities()).length;
  return { created, updated, total };
}

// One-time, idempotent migration of the legacy Motion Museum LOC
// (mm_loc_settings + mm_loc_draws) into the general lines_of_credit /
// loc_entries tables. Legacy tables are left in place (read-only history);
// the migrated facility is keyed by name so restarts never duplicate it.
export const MM_LOC_NAME = "Motion Museum Line of Credit";
const MM_LOC_MIGRATION_KEY = "mm-loc-to-lines-of-credit";
export async function migrateMotionMuseumLoc(): Promise<void> {
  try {
    // The legacy snapshot, inserts, and durable completion marker all happen
    // atomically under an advisory lock inside storage — safe across
    // concurrent instances, restarts, renames, and deletions.
    const outcome = await storage.migrateMmLocTransactionally(MM_LOC_MIGRATION_KEY, MM_LOC_NAME);
    if (outcome === "migrated") console.log("[migrate] Motion Museum LOC migrated into lines_of_credit");
  } catch (err: any) {
    console.error(`[migrate] Motion Museum LOC migration failed: ${err?.message || err}`);
  }
}

// An entity scope of 0 means "default entity"; any other value must reference
// an existing entity row so financial data can't be written to a phantom entity.
async function isValidEntityScope(id: number): Promise<boolean> {
  if (id === 0) return true;
  return (await storage.getEntities()).some((e) => e.id === id);
}
import { setupGoogleAuth, requireAuth, requireAdmin, requirePageAccess } from "./auth";
import { insertAllowedUserSchema, insertApInstallmentSchema, insertApVendorPrioritySchema, insertRoleSchema, insertCreditCardSchema, insertCreditCardPaymentSchema, insertLineOfCreditSchema, insertLocEntrySchema, billFirstSeenKey } from "@shared/schema";

// Extend express-session types
declare module "express-session" {
  interface SessionData {
    userId?: string;
  }
}

// Decode an uploaded CSV buffer into a UTF-8 string, tolerating the encodings
// Excel commonly produces. Sniffs a byte-order mark for UTF-16 LE/BE (Excel's
// "Unicode Text" export) and UTF-8, and falls back to Latin-1 when a plain
// "CSV (Comma delimited)" export contains non-UTF-8 bytes. Always strips a
// leading BOM so the first header name matches.
function decodeCsvBuffer(buffer: Buffer): string {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.toString("utf16le").replace(/^\uFEFF/, "");
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer);
    swapped.swap16();
    return swapped.toString("utf16le").replace(/^\uFEFF/, "");
  }
  // No UTF-16 BOM but lots of NUL bytes usually means UTF-16LE without a BOM.
  if (buffer.length >= 2 && buffer.includes(0x00)) {
    return buffer.toString("utf16le").replace(/^\uFEFF/, "");
  }
  const utf8 = buffer.toString("utf8").replace(/^\uFEFF/, "");
  // A replacement char means the bytes weren't valid UTF-8; retry as Latin-1.
  if (utf8.includes("\uFFFD")) {
    return buffer.toString("latin1").replace(/^\uFEFF/, "");
  }
  return utf8;
}

// Look up a value from a parsed CSV row by trying several candidate header
// names, comparing after stripping surrounding quotes/whitespace and lowercasing.
// This tolerates messy exports where a header comes through like ` "Company"`
// (embedded quotes) or with stray spacing, which would otherwise never match an
// exact-string alias and cause every row to be silently skipped.
function getCsvField(row: Record<string, string>, candidates: string[]): string {
  const norm = (s: string) => s.replace(/["']/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  const keys = Object.keys(row);
  // Try candidates in priority order so the first-listed header wins even if a
  // lower-priority alias appears earlier among the row's columns.
  for (const cand of candidates) {
    const nc = norm(cand);
    for (const key of keys) {
      if (norm(key) === nc) {
        const val = row[key];
        if (val != null && String(val).trim() !== "") return String(val);
      }
    }
  }
  return "";
}


export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  // Set up session handling with PostgreSQL store
  const PgSession = connectPgSimple(session);
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
  });

  app.use(
    session({
      store: new PgSession({
        pool,
        tableName: "sessions",
        createTableIfMissing: true,
      }),
      secret: (() => {
        if (!process.env.SESSION_SECRET) {
          throw new Error("SESSION_SECRET environment variable is required");
        }
        return process.env.SESSION_SECRET;
      })(),
      resave: false,
      saveUninitialized: false,
      cookie: {
        secure: process.env.NODE_ENV === "production",
        httpOnly: true,
        maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
      },
    })
  );

  // Google SSO
  setupGoogleAuth(app);

  // Allowed users (admin only)
  app.get("/api/login-events", requireAdmin, async (_req, res) => {
    res.json(await storage.getLoginEvents());
  });

  app.get("/api/allowed-users", requireAdmin, async (_req, res) => {
    const list = await storage.getAllowedUsers();
    res.json(list);
  });
  // A role name is valid if it's the built-in "admin" or an existing role row.
  const isKnownRole = async (name: string) =>
    name === "admin" || !!(await storage.getRoleByName(name));
  app.post("/api/allowed-users", requireAdmin, async (req, res) => {
    try {
      const parsed = insertAllowedUserSchema.parse(req.body);
      if (parsed.role && !(await isKnownRole(parsed.role))) {
        return res.status(400).json({ message: `Unknown role "${parsed.role}"` });
      }
      const created = await storage.addAllowedUser(parsed);
      res.status(201).json(created);
    } catch (e: any) {
      if (e?.code === "23505") return res.status(400).json({ message: "Email already allowed" });
      res.status(400).json({ message: e?.message ?? "Invalid input" });
    }
  });
  app.patch("/api/allowed-users/:id", requireAdmin, async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ message: "Invalid id" });
    const role = typeof req.body?.role === "string" ? req.body.role.trim() : "";
    if (!role) return res.status(400).json({ message: "Role is required" });
    if (!(await isKnownRole(role))) return res.status(400).json({ message: `Unknown role "${role}"` });
    const updated = await storage.updateAllowedUserRole(id, role);
    if (!updated) return res.status(404).json({ message: "User not found" });
    res.json(updated);
  });
  app.delete("/api/allowed-users/:id", requireAdmin, async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ message: "Invalid id" });
    await storage.removeAllowedUser(id);
    res.json({ ok: true });
  });

  // Roles (admin only) — seed built-in roles, then expose CRUD.
  await storage.ensureSystemRoles();
  await migrateMotionMuseumLoc();
  app.get("/api/roles", requireAdmin, async (_req, res) => {
    const list = await storage.getRoles();
    res.json(list);
  });
  app.post("/api/roles", requireAdmin, async (req, res) => {
    try {
      const parsed = insertRoleSchema.parse(req.body);
      const created = await storage.createRole(parsed);
      res.status(201).json(created);
    } catch (e: any) {
      if (e?.code === "23505") return res.status(400).json({ message: "A role with that name already exists" });
      res.status(400).json({ message: e?.message ?? "Invalid input" });
    }
  });
  app.patch("/api/roles/:id", requireAdmin, async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ message: "Invalid id" });
    const existing = (await storage.getRoles()).find((r) => r.id === id);
    if (!existing) return res.status(404).json({ message: "Role not found" });
    // The built-in "admin" role is always full access and can't be changed.
    if (existing.name === "admin") return res.status(400).json({ message: "The admin role can't be changed" });
    try {
      const parsed = insertRoleSchema.partial().parse(req.body);
      // Built-in roles (e.g. "limited") can have pages adjusted but not renamed.
      const name = existing.isSystem ? undefined : parsed.name;
      const updated = await storage.updateRole(id, { name, pages: parsed.pages });
      // If a custom role was renamed, repoint everyone assigned to the old name
      // so their access doesn't silently break.
      if (name && name !== existing.name) {
        await storage.renameRoleAssignments(existing.name, name);
      }
      res.json(updated);
    } catch (e: any) {
      if (e?.code === "23505") return res.status(400).json({ message: "A role with that name already exists" });
      res.status(400).json({ message: e?.message ?? "Invalid input" });
    }
  });
  app.delete("/api/roles/:id", requireAdmin, async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ message: "Invalid id" });
    const existing = (await storage.getRoles()).find((r) => r.id === id);
    if (!existing) return res.status(404).json({ message: "Role not found" });
    if (existing.isSystem) return res.status(400).json({ message: "Built-in roles can't be deleted" });
    // Don't orphan people: block deletion while the role is still assigned.
    const assigned = await storage.countRoleAssignments(existing.name);
    if (assigned > 0) {
      return res.status(400).json({
        message: `This role is assigned to ${assigned} ${assigned === 1 ? "person" : "people"}. Reassign them before deleting it.`,
      });
    }
    await storage.deleteRole(id);
    res.json({ ok: true });
  });

  // Gate every other /api route behind login + page-level permissions. Anything
  // above (/api/auth/*, /api/allowed-users, /api/roles) has its own auth handling.
  app.use("/api", (req, res, next) => {
    if (req.path.startsWith("/auth/")) return next();
    if (req.path.startsWith("/allowed-users")) return next();
    if (req.path.startsWith("/roles")) return next();
    if (!req.isAuthenticated || !req.isAuthenticated()) {
      return res.status(401).json({ message: "Not authenticated" });
    }
    requirePageAccess(req, res, next);
  });

  // Legacy email/password auth endpoints — disabled now that Google SSO is the only entry point.
  app.post("/api/auth/login", (_req, res) => res.status(410).json({ message: "Email/password login disabled. Use Google SSO." }));
  app.post("/api/auth/setup", (_req, res) => res.status(410).json({ message: "Local setup disabled. Use Google SSO." }));
  app.get("/api/auth/setup-required", (_req, res) => res.json({ setupRequired: false }));
  app.get("/api/auth/user", (_req, res) => res.status(410).json({ message: "Use /api/auth/me" }));

  // Set up multer for file uploads
  const upload = multer({ storage: multer.memoryStorage() });

  // Transactions
  app.get(api.transactions.list.path, async (req, res) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    const items = await storage.getTransactions();
    res.json(items);
  });

  // Export transactions as CSV (server-side generation)
  app.get("/api/transactions/export", async (req, res) => {
    try {
      const transactions = await storage.getTransactions();
      const categories = await storage.getCategories();
      const subsidiaries = await storage.getSubsidiaries();
      const categoryById = new Map(categories.map(c => [c.id, c.name]));
      const subsidiaryById = new Map(subsidiaries.map(s => [s.id, s.name]));

      const escapeCsvField = (value: string): string => {
        const escaped = value.replace(/"/g, '""');
        return `"${escaped}"`;
      };

      const headers = ["Date", "Description", "Amount", "Category", "Subsidiary", "Status"].map(escapeCsvField);
      const rows = transactions.map(t => {
        const category = t.categoryId ? categoryById.get(t.categoryId) || "" : "";
        const subsidiary = t.subsidiaryId ? subsidiaryById.get(t.subsidiaryId) || "" : "";
        const dateStr = new Date(t.date).toISOString().split('T')[0];
        return [
          escapeCsvField(dateStr),
          escapeCsvField(t.description),
          escapeCsvField(String(t.amount)),
          escapeCsvField(category),
          escapeCsvField(subsidiary),
          escapeCsvField(t.status)
        ].join(",");
      });

      const csvContent = [headers.join(","), ...rows].join("\r\n");
      const filename = `CashTrackExport.csv`;

      // Add UTF-8 BOM for Excel compatibility
      const BOM = "\uFEFF";
      const csvWithBom = BOM + csvContent;

      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.send(Buffer.from(csvWithBom, "utf-8"));
    } catch (error) {
      console.error("Export error:", error);
      res.status(500).json({ message: "Failed to export transactions" });
    }
  });

  app.post(api.transactions.create.path, async (req, res) => {
    try {
      const input = api.transactions.create.input.parse(req.body);
      const item = await storage.createTransaction(input);
      res.status(201).json(item);
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(400).json({
          message: err.errors[0].message,
          field: err.errors[0].path.join('.'),
        });
      } else {
        res.status(500).json({ message: "Internal server error" });
      }
    }
  });

  app.patch(api.transactions.update.path, async (req, res) => {
    const id = parseInt(req.params.id);
    const { categoryId } = req.body;
    const updated = await storage.updateTransactionCategory(id, categoryId);
    if (!updated) {
      return res.status(404).json({ message: "Transaction not found" });
    }
    
    // Auto-create a rule? "Memorize how transactions should be coded"
    // For now, let's keep it manual rule creation to avoid noise, 
    // or we could add a "create rule" toggle in the frontend.
    
    res.json(updated);
  });

  // Batch update categories
  app.patch(api.transactions.batchUpdate.path, async (req, res) => {
    try {
      const input = api.transactions.batchUpdate.input.parse(req.body);
      const updatedCount = await storage.batchUpdateTransactionCategory(input.ids, input.categoryId);
      res.json({ message: "Batch update complete", updatedCount });
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(400).json({ message: err.errors[0].message });
      } else {
        res.status(500).json({ message: "Internal server error" });
      }
    }
  });

  // Batch update subsidiaries
  app.patch("/api/transactions/batch/subsidiary", async (req, res) => {
    try {
      const input = z.object({
        ids: z.array(z.number()),
        subsidiaryId: z.number().nullable(),
      }).parse(req.body);
      const updatedCount = await storage.batchUpdateTransactionSubsidiary(input.ids, input.subsidiaryId);
      res.json({ message: "Batch subsidiary update complete", updatedCount });
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(400).json({ message: err.errors[0].message });
      } else {
        res.status(500).json({ message: "Internal server error" });
      }
    }
  });

  // Batch delete transactions
  app.delete(api.transactions.batchDelete.path, async (req, res) => {
    try {
      const input = api.transactions.batchDelete.input.parse(req.body);
      const deletedCount = await storage.batchDeleteTransactions(input.ids);
      res.json({ message: "Batch delete complete", deletedCount });
    } catch (err) {
      if (err instanceof z.ZodError) {
        res.status(400).json({ message: err.errors[0].message });
      } else {
        res.status(500).json({ message: "Internal server error" });
      }
    }
  });

  // Helper function to parse dates in MM/DD/YYYY format
  function parseDate(dateStr: string): Date | null {
    // Try MM/DD/YYYY format first
    const mmddyyyyRegex = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
    const mmddyyyyMatch = dateStr.match(mmddyyyyRegex);
    if (mmddyyyyMatch) {
      const [, month, day, year] = mmddyyyyMatch;
      const date = new Date(parseInt(year), parseInt(month) - 1, parseInt(day));
      if (!isNaN(date.getTime())) {
        return date;
      }
    }

    // Fall back to standard Date parsing (ISO, YYYY-MM-DD, etc.)
    const date = new Date(dateStr);
    if (!isNaN(date.getTime())) {
      return date;
    }

    return null;
  }

  // CSV Upload
  app.post(api.transactions.uploadCsv.path, upload.single("file"), async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ message: "No file provided" });
      }

      const csvContent = decodeCsvBuffer(req.file.buffer);
      const parsed = Papa.parse(csvContent, { header: true, skipEmptyLines: true });

      if (!parsed.data || parsed.data.length === 0) {
        return res.status(400).json({ message: "CSV file is empty or invalid" });
      }

      // Get all categories for matching
      const allCategories = await storage.getCategories();
      const categoryMap = new Map(allCategories.map(c => [c.name.toLowerCase(), c.id]));

      // Get all subsidiaries for matching
      const allSubsidiaries = await storage.getSubsidiaries();
      const subsidiaryMap = new Map(allSubsidiaries.map(s => [s.name.toLowerCase(), s.id]));

      let importedCount = 0;
      const errors: Array<{ row: number; description: string; reason: string }> = [];

      for (let rowIndex = 0; rowIndex < (parsed.data as Record<string, string>[]).length; rowIndex++) {
        const row = (parsed.data as Record<string, string>[])[rowIndex];
        
        try {
          // Parse CSV columns: date, amount, description, category (optional), subsidiary (optional)
          const dateStr = row.date || row.Date || "";
          const amountStr = row.amount || row.Amount || "";
          const description = row.description || row.Description || "";
          const categoryStr = row.category || row.Category || "";
          const subsidiaryStr = row.subsidiary || row.Subsidiary || row.entity || row.Entity || row["Company"] || row["company"] || row["Legal Entity"] || row["legal_entity"] || "";

          // Validate fields
          const validationErrors: string[] = [];
          
          if (!description || description.trim() === "") {
            validationErrors.push("missing description");
          }
          
          if (!amountStr || amountStr.trim() === "") {
            validationErrors.push("missing amount");
          } else if (isNaN(Number(amountStr))) {
            validationErrors.push(`invalid amount "${amountStr}" (must be a number)`);
          }
          
          if (!dateStr || dateStr.trim() === "") {
            validationErrors.push("missing date");
          } else {
            const date = parseDate(dateStr);
            if (!date) {
              validationErrors.push(`invalid date "${dateStr}" (expected MM/DD/YYYY format)`);
            }
          }

          if (validationErrors.length > 0) {
            errors.push({
              row: rowIndex + 2, // +2 because row 1 is header, array is 0-indexed
              description: description || "(empty)",
              reason: validationErrors.join("; "),
            });
            continue;
          }

          const date = parseDate(dateStr)!;
          const amount = Number(amountStr);
          const type = amount >= 0 ? "inflow" : "outflow";
          
          // Try to match category if provided
          let categoryId: number | undefined = undefined;
          if (categoryStr && categoryStr.trim() !== "") {
            categoryId = categoryMap.get(categoryStr.toLowerCase());
          }

          let subsidiaryId: number | null = null;
          if (subsidiaryStr && subsidiaryStr.trim() !== "") {
            const subLower = subsidiaryStr.trim().toLowerCase();
            const exactMatch = subsidiaryMap.get(subLower);
            if (exactMatch) {
              subsidiaryId = exactMatch;
            } else {
              for (const [subName, subId] of subsidiaryMap.entries()) {
                if (subLower.includes(subName) || subName.includes(subLower)) {
                  subsidiaryId = subId;
                  break;
                }
              }
            }
          }

          await storage.createTransaction({
            date,
            amount: amountStr,
            description,
            categoryId,
            subsidiaryId,
            type,
            status: categoryId ? "categorized" : "uncategorized",
          });
          importedCount++;
        } catch (err) {
          errors.push({
            row: rowIndex + 2,
            description: (row.description || row.Description || "(empty)").substring(0, 50),
            reason: err instanceof Error ? err.message : "Unknown error occurred",
          });
        }
      }

      res.json({
        message: "CSV import complete",
        importedCount,
        skippedCount: errors.length,
        errors: errors.length > 0 ? errors : undefined,
      });
    } catch (err) {
      console.error("CSV upload error:", err);
      res.status(400).json({
        message: "Failed to parse CSV file",
        error: err instanceof Error ? err.message : "Unknown error",
      });
    }
  });

  // Auto Code Logic
  app.post(api.transactions.autoCode.path, async (req, res) => {
    // Get all transactions that are marked as uncategorized
    const allTransactions = await storage.getTransactions();
    const uncategorized = allTransactions.filter(t => t.status === "uncategorized");
    const rules = await storage.getRules();
    let processedCount = 0;

    for (const transaction of uncategorized) {
      // 1. Try exact keyword matching from rules
      const matchedRule = rules.find(r => 
        transaction.description.toLowerCase().includes(r.keyword.toLowerCase())
      );

      if (matchedRule) {
        await storage.updateTransactionCategory(transaction.id, matchedRule.categoryId);
        processedCount++;
      } else if (process.env.OPENAI_API_KEY || process.env.AI_INTEGRATIONS_OPENAI_API_KEY) {
        // 2. Try AI if API key is present
        try {
          const apiKey = process.env.OPENAI_API_KEY || process.env.AI_INTEGRATIONS_OPENAI_API_KEY;
          const openai = new OpenAI({ apiKey });
          const categories = await storage.getCategories();
          if (categories.length > 0) {
            const prompt = `
              Categorize this transaction: "${transaction.description}" amount ${transaction.amount}.
              Available categories: ${categories.map(c => c.name).join(", ")}.
              Return only the exact category name from the list, or "Unknown" if unsure.
            `;
            
            const completion = await openai.chat.completions.create({
              messages: [{ role: "user", content: prompt }],
              model: "gpt-4o",
            });

            const suggestedCategoryName = completion.choices[0].message.content?.trim();
            const category = categories.find(c => c.name === suggestedCategoryName);

            if (category) {
              await storage.updateTransactionCategory(transaction.id, category.id);
              processedCount++;
            }
          }
        } catch (error) {
          console.error("AI Auto-coding error:", error);
        }
      }
    }

    res.json({ message: "Auto-coding complete", processedCount });
  });

  // Categories
  app.get(api.categories.list.path, async (req, res) => {
    const items = await storage.getCategories();
    res.json(items);
  });

  app.post(api.categories.create.path, async (req, res) => {
    try {
      const item = await storage.createCategory(req.body);
      res.status(201).json(item);
    } catch (error: any) {
      console.error("Error creating category:", error);
      if (error.code === "23505") {
        return res.status(400).json({ message: "Category already exists" });
      }
      res.status(500).json({ message: "Failed to create category" });
    }
  });

  app.get("/api/categories/orphan-labels", async (_req, res) => {
    try {
      const labels = await storage.getOrphanCategoryLabels();
      res.json(labels);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to fetch orphan category labels" });
    }
  });

  app.post("/api/categories/merge", async (req, res) => {
    try {
      const { from, into } = req.body;
      const intoName = String(into || "").trim();
      if (!intoName) {
        return res.status(400).json({ message: "A target category (into) is required." });
      }
      const fromNames: string[] = Array.isArray(from)
        ? from.map((f: any) => String(f || "").trim()).filter(Boolean)
        : [];
      const sources = fromNames.filter((f) => f.toLowerCase() !== intoName.toLowerCase());
      if (sources.length === 0) {
        return res.status(400).json({ message: "Pick at least one different category to merge in." });
      }
      const result = await storage.mergeCategories(sources, intoName);
      res.json(result);
    } catch (error: any) {
      console.error("Error merging categories:", error);
      res.status(500).json({ message: error.message || "Failed to merge categories" });
    }
  });

  app.patch("/api/categories/:id", async (req, res) => {
    const id = parseInt(req.params.id);
    const { name } = api.categories.update.input.parse(req.body);
    const updated = await storage.updateCategory(id, name);
    if (!updated) {
      return res.status(404).json({ message: "Category not found" });
    }
    res.json(updated);
  });

  app.delete("/api/categories/:id", async (req, res) => {
    const id = parseInt(req.params.id);
    await storage.deleteCategory(id);
    res.json({ message: "Category deleted" });
  });

  // Subsidiaries
  app.get("/api/subsidiaries", async (req, res) => {
    const items = await storage.getSubsidiaries();
    res.json(items);
  });

  app.post("/api/subsidiaries", async (req, res) => {
    try {
      const { name } = req.body;
      if (!name || typeof name !== "string") {
        return res.status(400).json({ message: "Name is required" });
      }
      const item = await storage.createSubsidiary({ name });
      res.status(201).json(item);
    } catch (error: any) {
      if (error.code === "23505") {
        return res.status(400).json({ message: "Subsidiary already exists" });
      }
      res.status(500).json({ message: "Failed to create subsidiary" });
    }
  });

  app.delete("/api/subsidiaries/:id", async (req, res) => {
    const id = parseInt(req.params.id);
    await storage.deleteSubsidiary(id);
    res.json({ message: "Subsidiary deleted" });
  });

  app.patch("/api/transactions/:id/subsidiary", async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (isNaN(id)) {
        return res.status(400).json({ message: "Invalid transaction ID" });
      }
      const bodySchema = z.object({ subsidiaryId: z.number().nullable() });
      const { subsidiaryId } = bodySchema.parse(req.body);
      
      if (subsidiaryId !== null) {
        const subsidiary = await storage.getSubsidiaryById(subsidiaryId);
        if (!subsidiary) {
          return res.status(400).json({ message: "Subsidiary not found" });
        }
      }
      
      const updated = await storage.updateTransactionSubsidiary(id, subsidiaryId);
      if (!updated) {
        return res.status(404).json({ message: "Transaction not found" });
      }
      res.json(updated);
    } catch (err) {
      if (err instanceof z.ZodError) {
        return res.status(400).json({ message: err.errors[0].message });
      }
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // Rules
  app.get(api.rules.list.path, async (req, res) => {
    const items = await storage.getRules();
    res.json(items);
  });

  app.post(api.rules.create.path, async (req, res) => {
    const item = await storage.createRule(req.body);
    res.status(201).json(item);
  });

  // Cash Forecast routes
  app.get("/api/forecasts", async (req, res) => {
    const forecasts = await storage.getCashForecasts();
    res.json(forecasts);
  });

  app.get("/api/forecasts/:id", async (req, res) => {
    const id = parseInt(req.params.id);
    const forecast = await storage.getCashForecastById(id);
    if (!forecast) {
      return res.status(404).json({ message: "Forecast not found" });
    }
    res.json(forecast);
  });

  app.post("/api/forecasts", async (req, res) => {
    try {
      const data = {
        ...req.body,
        startDate: req.body.startDate ? new Date(req.body.startDate) : new Date(),
      };
      const forecast = await storage.createCashForecast(data);
      res.status(201).json(forecast);
    } catch (error: any) {
      res.status(400).json({ message: error.message || "Failed to create forecast" });
    }
  });

  app.patch("/api/forecasts/:id", async (req, res) => {
    const id = parseInt(req.params.id);
    const forecast = await storage.updateCashForecast(id, req.body);
    if (!forecast) {
      return res.status(404).json({ message: "Forecast not found" });
    }
    res.json(forecast);
  });

  app.delete("/api/forecasts/:id", async (req, res) => {
    const id = parseInt(req.params.id);
    await storage.deleteCashForecast(id);
    res.json({ message: "Forecast deleted" });
  });

  // Forecast Adjustments
  app.get("/api/forecasts/:forecastId/adjustments", async (req, res) => {
    const forecastId = parseInt(req.params.forecastId);
    const adjustments = await storage.getCashForecastAdjustments(forecastId);
    res.json(adjustments);
  });

  app.post("/api/forecasts/:forecastId/adjustments", async (req, res) => {
    try {
      const forecastId = parseInt(req.params.forecastId);
      const adjustment = await storage.createCashForecastAdjustment({
        ...req.body,
        forecastId,
        effectiveDate: req.body.effectiveDate ? new Date(req.body.effectiveDate) : new Date(),
      });
      res.status(201).json(adjustment);
    } catch (error: any) {
      res.status(400).json({ message: error.message || "Failed to create adjustment" });
    }
  });

  app.patch("/api/forecasts/adjustments/:id", async (req, res) => {
    const id = parseInt(req.params.id);
    const adjustment = await storage.updateCashForecastAdjustment(id, req.body);
    if (!adjustment) {
      return res.status(404).json({ message: "Adjustment not found" });
    }
    res.json(adjustment);
  });

  app.delete("/api/forecasts/adjustments/:id", async (req, res) => {
    const id = parseInt(req.params.id);
    await storage.deleteCashForecastAdjustment(id);
    res.json({ message: "Adjustment deleted" });
  });

  // Bank Balance routes
  app.get("/api/must-pay-settings", async (req, res) => {
    const settings = await storage.getMustPaySettings();
    res.json(settings || { id: 0, weeklyInflow: "875000" });
  });

  app.put("/api/must-pay-settings", async (req, res) => {
    try {
      const { weeklyInflow } = req.body;
      const num = Number(weeklyInflow);
      if (weeklyInflow === undefined || weeklyInflow === null || String(weeklyInflow).trim() === "" || !isFinite(num) || num < 0) {
        return res.status(400).json({ message: "weeklyInflow must be a non-negative number" });
      }
      const settings = await storage.upsertMustPayWeeklyInflow(String(num));
      res.json(settings);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to update must-pay settings" });
    }
  });

  // Motion Museum line of credit
  app.get("/api/mm-loc-settings", async (req, res) => {
    const settings = await storage.getMmLocSettings();
    res.json(settings || { id: 0, creditLimit: "0" });
  });

  // Once the legacy LOC is migrated into lines_of_credit, the legacy tables
  // are frozen history. Each write runs under the migration's advisory lock
  // (see storage.withMmLocWriteLock) so a write either lands before the
  // migration snapshots — and is included — or is rejected with 410.
  const mmLocFrozen = (res: any) =>
    res.status(410).json({ message: "The Motion Museum line of credit is now managed on the Available Credit page" });

  app.put("/api/mm-loc-settings", async (req, res) => {
    try {
      const { creditLimit } = req.body;
      const num = Number(creditLimit);
      if (creditLimit === undefined || creditLimit === null || String(creditLimit).trim() === "" || !isFinite(num) || num < 0) {
        return res.status(400).json({ message: "creditLimit must be a non-negative number" });
      }
      const updated = await storage.upsertMmLocCreditLimitLocked(MM_LOC_MIGRATION_KEY, String(num));
      if (updated === null) return mmLocFrozen(res);
      res.json(updated);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to update credit limit" });
    }
  });

  app.get("/api/mm-loc-draws", async (req, res) => {
    res.json(await storage.getMmLocDraws());
  });

  app.post("/api/mm-loc-draws", async (req, res) => {
    try {
      const { date, amount, type, note } = req.body;
      if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || isNaN(new Date(String(date)).getTime())) {
        return res.status(400).json({ message: "date must be a valid YYYY-MM-DD date" });
      }
      const num = Number(amount);
      if (!isFinite(num) || num <= 0) {
        return res.status(400).json({ message: "amount must be a positive number" });
      }
      if (type !== "draw" && type !== "repayment") {
        return res.status(400).json({ message: 'type must be "draw" or "repayment"' });
      }
      const kind = type;
      const created = await storage.addMmLocDrawLocked(MM_LOC_MIGRATION_KEY, {
        date: String(date),
        amount: String(num),
        type: kind,
        note: note ? String(note).trim() || null : null,
      });
      if (created === null) return mmLocFrozen(res);
      res.json(created);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to add line of credit entry" });
    }
  });

  app.delete("/api/mm-loc-draws/:id", async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return res.status(400).json({ message: "Invalid id" });
      const removed = await storage.deleteMmLocDrawLocked(MM_LOC_MIGRATION_KEY, id);
      if (removed === null) return mmLocFrozen(res);
      res.json({ removed: true });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to delete line of credit entry" });
    }
  });

  // Lines of credit (general, entity-scoped)
  app.get("/api/lines-of-credit", async (req, res) => {
    res.json(await storage.getLinesOfCredit());
  });

  app.post("/api/lines-of-credit", async (req, res) => {
    try {
      const parsed = insertLineOfCreditSchema.parse(req.body);
      if (parsed.entityId != null && !(await isValidEntityScope(parsed.entityId))) {
        return res.status(400).json({ message: "Unknown entity" });
      }
      res.json(await storage.createLineOfCredit(parsed));
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.errors[0]?.message || "Invalid line of credit" });
      }
      res.status(500).json({ message: error.message || "Failed to create line of credit" });
    }
  });

  app.patch("/api/lines-of-credit/:id", async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return res.status(400).json({ message: "Invalid id" });
      const parsed = insertLineOfCreditSchema.partial().parse(req.body);
      if (parsed.entityId != null && !(await isValidEntityScope(parsed.entityId))) {
        return res.status(400).json({ message: "Unknown entity" });
      }
      const updated = await storage.updateLineOfCredit(id, parsed);
      if (!updated) return res.status(404).json({ message: "Line of credit not found" });
      res.json(updated);
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.errors[0]?.message || "Invalid line of credit" });
      }
      res.status(500).json({ message: error.message || "Failed to update line of credit" });
    }
  });

  app.delete("/api/lines-of-credit/:id", async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return res.status(400).json({ message: "Invalid id" });
      const removed = await storage.deleteLineOfCredit(id);
      if (!removed) return res.status(404).json({ message: "Line of credit not found" });
      res.json({ removed: true });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to delete line of credit" });
    }
  });

  app.get("/api/loc-entries", async (req, res) => {
    res.json(await storage.getLocEntries());
  });

  app.post("/api/loc-entries", async (req, res) => {
    try {
      const parsed = insertLocEntrySchema.parse(req.body);
      const locs = await storage.getLinesOfCredit();
      if (!locs.some(l => l.id === parsed.locId)) {
        return res.status(400).json({ message: "Line of credit not found" });
      }
      res.json(await storage.createLocEntry(parsed));
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: error.errors[0]?.message || "Invalid entry" });
      }
      res.status(500).json({ message: error.message || "Failed to add entry" });
    }
  });

  app.delete("/api/loc-entries/:id", async (req, res) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id)) return res.status(400).json({ message: "Invalid id" });
      const removed = await storage.deleteLocEntry(id);
      if (!removed) return res.status(404).json({ message: "Entry not found" });
      res.json({ removed: true });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to delete entry" });
    }
  });

  app.get("/api/must-pay-week-inflows", async (req, res) => {
    res.json(await storage.getMustPayWeekInflows());
  });

  app.put("/api/must-pay-week-inflows", async (req, res) => {
    try {
      const { weekStart, amount } = req.body;
      if (!weekStart || !/^\d{4}-\d{2}-\d{2}$/.test(String(weekStart)) || isNaN(new Date(String(weekStart)).getTime())) {
        return res.status(400).json({ message: "weekStart must be a valid YYYY-MM-DD date" });
      }
      if (amount === undefined || amount === null || String(amount).trim() === "") {
        // Blank amount clears the override for that week (falls back to default)
        await storage.deleteMustPayWeekInflow(String(weekStart));
        return res.json({ cleared: true });
      }
      const num = Number(amount);
      if (!isFinite(num) || num < 0) {
        return res.status(400).json({ message: "amount must be a non-negative number" });
      }
      res.json(await storage.upsertMustPayWeekInflow(String(weekStart), String(num)));
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to update week inflow" });
    }
  });

  // Back-compat: single "bank balance" = the SUM across all entities.
  app.get("/api/bank-balance", async (req, res) => {
    const balances = await storage.getBankBalances();
    const total = balances.reduce((s, b) => s + (Number(b.amount) || 0), 0);
    const latest = balances.reduce<Date | null>((d, b) => {
      const u = b.updatedAt ? new Date(b.updatedAt) : null;
      return u && (!d || u > d) ? u : d;
    }, null);
    res.json({ id: 0, amount: String(total), updatedAt: latest ?? new Date() });
  });

  // Per-entity bank balances (entityId 0 = default entity's pre-existing row)
  app.get("/api/bank-balances", async (_req, res) => {
    res.json(await storage.getBankBalances());
  });

  app.put("/api/bank-balance", async (req, res) => {
    try {
      const { amount, entityId } = req.body;
      if (amount === undefined || amount === null) {
        return res.status(400).json({ message: "Amount is required" });
      }
      const ent = entityId === undefined || entityId === null ? 0 : parseInt(String(entityId));
      if (!Number.isInteger(ent) || ent < 0 || !(await isValidEntityScope(ent))) {
        return res.status(400).json({ message: "Invalid entityId" });
      }
      const balance = await storage.upsertBankBalance(String(amount), ent);
      res.json(balance);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to update bank balance" });
    }
  });

  // Entities (per-entity cash tracking)
  app.get("/api/entities", async (_req, res) => {
    try {
      await storage.ensureDefaultEntity();
      res.json(await storage.getEntities());
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to load entities" });
    }
  });

  app.post("/api/entities", async (req, res) => {
    try {
      const name = String(req.body?.name || "").trim();
      if (!name) return res.status(400).json({ message: "Entity name is required" });
      const existing = await storage.getEntities();
      if (existing.some((e) => e.name.trim().toLowerCase() === name.toLowerCase())) {
        return res.status(400).json({ message: "An entity with that name already exists" });
      }
      res.status(201).json(await storage.createEntity({ name }));
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to create entity" });
    }
  });

  app.patch("/api/entities/:id", async (req, res) => {
    try {
      if (!/^\d+$/.test(req.params.id)) return res.status(400).json({ message: "Invalid id" });
      const id = parseInt(req.params.id);
      const updates: { name?: string; active?: boolean; sortOrder?: number } = {};
      if (req.body?.name !== undefined) {
        const name = String(req.body.name).trim();
        if (!name) return res.status(400).json({ message: "Entity name cannot be empty" });
        updates.name = name;
      }
      if (req.body?.active !== undefined) updates.active = Boolean(req.body.active);
      if (req.body?.sortOrder !== undefined) {
        const so = parseInt(String(req.body.sortOrder));
        if (!Number.isInteger(so)) return res.status(400).json({ message: "Invalid sortOrder" });
        updates.sortOrder = so;
      }
      const updated = await storage.updateEntity(id, updates);
      if (!updated) return res.status(404).json({ message: "Entity not found" });
      res.json(updated);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to update entity" });
    }
  });

  // Pull the entity list from Ramp and upsert app entities by ramp entity id.
  app.post("/api/entities/sync-ramp", async (_req, res) => {
    try {
      const rampEntities = await fetchRampEntities();
      const result = await syncEntitiesFromRamp(rampEntities);
      res.json(result);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to sync entities from Ramp" });
    }
  });

  // AR customer -> entity assignments (survive AR re-imports)
  app.get("/api/ar-customer-entities", async (_req, res) => {
    res.json(await storage.getArCustomerEntities());
  });

  app.put("/api/ar-customer-entities", async (req, res) => {
    try {
      const customerName = String(req.body?.customerName || "").trim();
      const entityId = parseInt(String(req.body?.entityId));
      if (!customerName) return res.status(400).json({ message: "customerName is required" });
      if (!Number.isInteger(entityId) || entityId <= 0 || !(await isValidEntityScope(entityId))) {
        return res.status(400).json({ message: "Invalid entityId" });
      }
      res.json(await storage.upsertArCustomerEntity(customerName, entityId));
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to save customer entity" });
    }
  });

  app.delete("/api/ar-customer-entities", async (req, res) => {
    try {
      const customerName = String(req.body?.customerName || "").trim();
      if (!customerName) return res.status(400).json({ message: "customerName is required" });
      const removed = await storage.deleteArCustomerEntity(customerName);
      res.json({ removed });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to remove customer entity" });
    }
  });

  // AR publication -> entity mapping (takes precedence over customer mapping)
  app.get("/api/ar-pub-entities", async (_req, res) => {
    res.json(await storage.getArPubEntities());
  });

  app.put("/api/ar-pub-entities", async (req, res) => {
    try {
      const pubName = String(req.body?.pubName || "").trim();
      const entityId = parseInt(String(req.body?.entityId));
      if (!pubName) return res.status(400).json({ message: "pubName is required" });
      if (!Number.isInteger(entityId) || entityId <= 0 || !(await isValidEntityScope(entityId))) {
        return res.status(400).json({ message: "Invalid entityId" });
      }
      res.json(await storage.upsertArPubEntity(pubName, entityId));
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to save publication entity" });
    }
  });

  app.delete("/api/ar-pub-entities", async (req, res) => {
    try {
      const pubName = String(req.body?.pubName || "").trim();
      if (!pubName) return res.status(400).json({ message: "pubName is required" });
      const removed = await storage.deleteArPubEntity(pubName);
      res.json({ removed });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to remove publication entity" });
    }
  });

  // Credit Card routes
  app.get("/api/credit-cards", async (req, res) => {
    const cards = await storage.getCreditCards();
    res.json(cards);
  });

  app.post("/api/credit-cards", async (req, res) => {
    try {
      const data = insertCreditCardSchema.parse(req.body);
      if (data.entityId != null && !(await isValidEntityScope(data.entityId))) {
        return res.status(400).json({ message: "Invalid entityId" });
      }
      const card = await storage.createCreditCard(data);
      res.status(201).json(card);
    } catch (error: any) {
      res.status(400).json({ message: error.message || "Failed to create credit card" });
    }
  });

  app.patch("/api/credit-cards/:id", async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const data = insertCreditCardSchema.partial().parse(req.body);
      if (data.entityId != null && !(await isValidEntityScope(data.entityId))) {
        return res.status(400).json({ message: "Invalid entityId" });
      }
      const card = await storage.updateCreditCard(id, data);
      if (!card) {
        return res.status(404).json({ message: "Credit card not found" });
      }
      res.json(card);
    } catch (error: any) {
      res.status(400).json({ message: error.message || "Failed to update credit card" });
    }
  });

  app.delete("/api/credit-cards/:id", async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const deleted = await storage.deleteCreditCard(id);
      if (!deleted) {
        return res.status(404).json({ message: "Credit card not found" });
      }
      res.json({ message: "Credit card deleted" });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to delete credit card" });
    }
  });

  // Credit Card Payments (scheduled paydowns) routes
  app.get("/api/credit-card-payments", async (_req, res) => {
    const payments = await storage.getCreditCardPayments();
    res.json(payments);
  });

  app.post("/api/credit-card-payments", async (req, res) => {
    try {
      const data = insertCreditCardPaymentSchema.parse(req.body);
      const cards = await storage.getCreditCards();
      if (!cards.some(c => c.id === data.creditCardId)) {
        return res.status(404).json({ message: "Credit card not found" });
      }
      const payment = await storage.createCreditCardPayment(data);
      res.status(201).json(payment);
    } catch (error: any) {
      res.status(400).json({ message: error.message || "Failed to create credit card payment" });
    }
  });

  app.patch("/api/credit-card-payments/:id/paid", async (req, res) => {
    try {
      const id = /^\d+$/.test(req.params.id) ? parseInt(req.params.id, 10) : NaN;
      if (Number.isNaN(id) || id <= 0) {
        return res.status(400).json({ message: "Invalid payment id" });
      }
      const paid = z.object({ paid: z.boolean() }).parse(req.body).paid;
      const updated = await storage.setCreditCardPaymentPaid(id, paid);
      if (!updated) {
        return res.status(404).json({ message: "Credit card payment not found" });
      }
      res.json(updated);
    } catch (error: any) {
      res.status(400).json({ message: error.message || "Failed to update credit card payment" });
    }
  });

  app.delete("/api/credit-card-payments/:id", async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (Number.isNaN(id)) {
        return res.status(400).json({ message: "Invalid payment id" });
      }
      const deleted = await storage.deleteCreditCardPayment(id);
      if (!deleted) {
        return res.status(404).json({ message: "Credit card payment not found" });
      }
      res.json({ message: "Credit card payment deleted" });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to delete credit card payment" });
    }
  });

  // AP Aging routes
  app.get("/api/ap-aging", async (req, res) => {
    const items = await storage.getApAging();
    res.json(items);
  });

  app.patch("/api/ap-aging/:id/entity", async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (Number.isNaN(id)) {
        return res.status(400).json({ message: "Invalid AP aging id" });
      }
      const { entityId } = req.body;
      if (entityId === null || entityId === undefined) {
        return res.status(400).json({ message: "entityId is required" });
      }
      const resolvedEntityId = parseInt(entityId);
      if (Number.isNaN(resolvedEntityId)) {
        return res.status(400).json({ message: "Invalid entity id" });
      }
      // 0 is accepted as "default entity scope" by isValidEntityScope, but the
      // UI always sends a real entity ID; reject 0 so we always store the real ID.
      if (resolvedEntityId === 0 || !(await isValidEntityScope(resolvedEntityId))) {
        return res.status(404).json({ message: "Entity not found" });
      }
      const updated = await storage.updateApAgingEntity(id, resolvedEntityId);
      if (!updated) {
        return res.status(404).json({ message: "AP aging entry not found" });
      }
      // Persist the override so it survives future Ramp syncs/CSV re-imports.
      // Bills with invoice "N/A" are excluded — they lack a stable identity key
      // and can't be reliably matched across syncs.
      // Every explicit selection (including the default entity) is stored so
      // a Ramp sync cannot silently override the user's choice.
      if (updated.invoiceNumber && updated.invoiceNumber !== "N/A") {
        await storage.upsertApEntityOverride(updated.vendorName, updated.invoiceNumber, resolvedEntityId);
      }
      res.json(updated);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to update entity" });
    }
  });

  app.patch("/api/ap-aging/:id/credit-card", async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (Number.isNaN(id)) {
        return res.status(400).json({ message: "Invalid AP aging id" });
      }
      const { creditCardId } = req.body;

      let resolvedCardId: number | null = null;
      if (creditCardId !== null && creditCardId !== undefined) {
        resolvedCardId = parseInt(creditCardId);
        if (Number.isNaN(resolvedCardId)) {
          return res.status(400).json({ message: "Invalid credit card id" });
        }
        // Charging a bill to a card must always draw down a real card's limit,
        // so reject IDs that don't reference an existing card.
        const cards = await storage.getCreditCards();
        if (!cards.some((c) => c.id === resolvedCardId)) {
          return res.status(404).json({ message: "Credit card not found" });
        }
      }

      const updated = await storage.updateApAgingCreditCard(id, resolvedCardId);
      if (!updated) {
        return res.status(404).json({ message: "AP aging entry not found" });
      }
      res.json(updated);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to update credit card" });
    }
  });

  app.patch("/api/ap-aging/bulk-credit-card", async (req, res) => {
    try {
      const { ids, creditCardId } = req.body;
      if (!Array.isArray(ids) || ids.length === 0) {
        return res.status(400).json({ message: "ids array is required" });
      }
      const parsedIds = ids.map((id: any) => parseInt(id));
      if (parsedIds.some((id: number) => Number.isNaN(id))) {
        return res.status(400).json({ message: "ids must all be valid integers" });
      }
      const uniqueIds = Array.from(new Set(parsedIds));

      let resolvedCardId: number | null = null;
      if (creditCardId !== null && creditCardId !== undefined) {
        resolvedCardId = parseInt(creditCardId);
        if (Number.isNaN(resolvedCardId)) {
          return res.status(400).json({ message: "Invalid credit card id" });
        }
        const cards = await storage.getCreditCards();
        if (!cards.some((c) => c.id === resolvedCardId)) {
          return res.status(404).json({ message: "Credit card not found" });
        }
      }

      const updated = await storage.updateApAgingCreditCardBatch(uniqueIds, resolvedCardId);
      res.json({ message: `Updated ${updated.length} entries`, count: updated.length });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to bulk update credit card" });
    }
  });

  // New-bill review: when each bill was first imported + when the user last
  // marked bills reviewed. Lazily backfills first-seen for any current bills
  // that predate the feature (they get first-seen = now).
  app.get("/api/ap-aging/first-seen", async (_req, res) => {
    try {
      const bills = await storage.getApAging();
      await storage.recordBillsFirstSeen(
        bills.map(b => billFirstSeenKey(b.vendorName, b.invoiceNumber, b.invoiceDate, b.dueDate))
      );
      const [rows, review] = await Promise.all([
        storage.getBillFirstSeen(),
        storage.getApReviewSettings(),
      ]);
      res.json({ firstSeen: rows, lastReviewedAt: review?.lastReviewedAt ?? null });
    } catch (err) {
      console.error("First-seen fetch error:", err);
      res.status(500).json({ message: "Failed to load bill review data" });
    }
  });

  app.post("/api/ap-aging/mark-reviewed", async (_req, res) => {
    try {
      const settings = await storage.markApBillsReviewed();
      res.json({ lastReviewedAt: settings.lastReviewedAt });
    } catch (err) {
      console.error("Mark reviewed error:", err);
      res.status(500).json({ message: "Failed to mark bills reviewed" });
    }
  });

  app.post("/api/ap-aging/import", upload.single("file"), async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ message: "No file provided" });
      }

      const csvContent = decodeCsvBuffer(req.file.buffer);
      const parsed = Papa.parse(csvContent, { header: true, skipEmptyLines: true });

      if (!parsed.data || parsed.data.length === 0) {
        return res.status(400).json({ message: "CSV file is empty or invalid" });
      }

      const existingAp = await storage.getApAging();
      const overrideMap = new Map<string, { overridePayDate?: Date; category?: string; creditCardId?: number }>();
      const vendorCategoryMap = new Map<string, string>();
      // Seed vendor memory from the persistent table first, then layer any
      // categories from current AP rows on top.
      const savedVendorCats = await storage.getVendorCategories();
      savedVendorCats.forEach(v => vendorCategoryMap.set(normalizeVendorName(v.vendorName), v.category));
      existingAp.forEach(ap => {
        if (ap.category) {
          vendorCategoryMap.set(normalizeVendorName(ap.vendorName), ap.category);
        }
        if (ap.invoiceNumber && ap.invoiceNumber !== "N/A") {
          const key = `${ap.vendorName}||${ap.invoiceNumber}`;
          const saved: { overridePayDate?: Date; category?: string; creditCardId?: number } = {};
          if (ap.overridePayDate) saved.overridePayDate = new Date(ap.overridePayDate);
          if (ap.category) saved.category = ap.category;
          if (ap.creditCardId) saved.creditCardId = ap.creditCardId;
          if (saved.overridePayDate || saved.category || saved.creditCardId) {
            overrideMap.set(key, saved);
          }
        }
      });

      await storage.clearApAging();

      const batchId = `ap_${Date.now()}`;
      const items: any[] = [];
      const errors: Array<{ row: number; reason: string }> = [];

      for (let i = 0; i < (parsed.data as Record<string, string>[]).length; i++) {
        const row = (parsed.data as Record<string, string>[])[i];
        try {
          const vendorName = row["Vendor Name"] || row["vendor_name"] || row["Vendor"] || row["Name"] || "";
          const invoiceNumber = row["Invoice Number"] || row["invoice_number"] || row["Invoice #"] || row["Invoice"] || row["Num"] || "";
          const invoiceDateStr = row["Invoice Date"] || row["invoice_date"] || row["Bill Date"] || row["Date"] || "";
          const dueDateStr = row["Due Date"] || row["due_date"] || row["Bill Due At"] || row["Due"] || "";
          const amountStr = row["Amount"] || row["amount"] || row["Total Due"] || row["total_due"] || row["Total"] || row["Balance"] || row["Open Balance"] || row["Subtotal"] || "";
          const category = row["Category"] || row["category"] || row["Type"] || row["type"] || "";

          if (!vendorName.trim()) {
            errors.push({ row: i + 2, reason: "Missing vendor name" });
            continue;
          }

          const invoiceDate = parseDate(invoiceDateStr);
          const dueDate = parseDate(dueDateStr);
          const amount = parseFloat(amountStr.replace(/[,$]/g, ""));

          if (!invoiceDate) {
            errors.push({ row: i + 2, reason: `Invalid invoice date "${invoiceDateStr}"` });
            continue;
          }
          if (!dueDate) {
            errors.push({ row: i + 2, reason: `Invalid due date "${dueDateStr}"` });
            continue;
          }
          if (isNaN(amount)) {
            errors.push({ row: i + 2, reason: `Invalid amount "${amountStr}"` });
            continue;
          }

          items.push({
            vendorName: vendorName.trim(),
            invoiceNumber: invoiceNumber.trim() || "N/A",
            invoiceDate,
            dueDate,
            amount: String(Math.abs(amount)),
            category: category.trim() || null,
            status: "pending",
            importBatchId: batchId,
          });
        } catch (err) {
          errors.push({ row: i + 2, reason: err instanceof Error ? err.message : "Unknown error" });
        }
      }

      const created = await storage.createApAgingBatch(items);
      // Remember when each bill was FIRST imported (survives clear/reimport).
      await storage.recordBillsFirstSeen(created.map(e => billFirstSeenKey(e.vendorName, e.invoiceNumber, e.invoiceDate, e.dueDate)));

      let overridesRestored = 0;
      for (const entry of created) {
        let needsUpdate = false;
        let restoreOverride: Date | null = null;
        let restoreCategory: string | null = null;
        let restoreCreditCardId: number | null = null;

        if (entry.invoiceNumber !== "N/A") {
          const key = `${entry.vendorName}||${entry.invoiceNumber}`;
          const saved = overrideMap.get(key);
          if (saved) {
            if (saved.overridePayDate) restoreOverride = saved.overridePayDate;
            if (saved.category && !entry.category) restoreCategory = saved.category;
            if (saved.creditCardId) restoreCreditCardId = saved.creditCardId;
            needsUpdate = true;
          }
        }

        if (!entry.category && !restoreCategory) {
          const vendorCategory = vendorCategoryMap.get(normalizeVendorName(entry.vendorName));
          if (vendorCategory) {
            restoreCategory = vendorCategory;
            needsUpdate = true;
          }
        }

        if (needsUpdate) {
          if (restoreOverride) await storage.updateApAgingOverrideDate(entry.id, restoreOverride);
          if (restoreCategory) await storage.updateApAgingCategory(entry.id, restoreCategory);
          if (restoreCreditCardId) await storage.updateApAgingCreditCard(entry.id, restoreCreditCardId);
          overridesRestored++;
        }
      }

      res.json({
        message: "AP Aging import complete",
        importedCount: created.length,
        skippedCount: errors.length,
        overridesRestored,
        errors: errors.length > 0 ? errors : undefined,
      });
    } catch (err) {
      console.error("AP Aging import error:", err);
      res.status(400).json({ message: "Failed to parse CSV file" });
    }
  });

  app.patch("/api/ap-aging/:id/override-date", async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const { overridePayDate } = req.body;
      const updated = await storage.updateApAgingOverrideDate(
        id,
        overridePayDate ? new Date(overridePayDate) : null
      );
      if (!updated) {
        return res.status(404).json({ message: "AP aging entry not found" });
      }
      res.json(updated);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to update override date" });
    }
  });

  app.patch("/api/ap-aging/bulk-override-date", async (req, res) => {
    try {
      const { ids, overridePayDate } = req.body;
      if (!Array.isArray(ids) || ids.length === 0) {
        return res.status(400).json({ message: "ids array is required" });
      }
      const parsedIds = ids.map((id: any) => parseInt(id)).filter((id: number) => !isNaN(id));
      const date = overridePayDate ? new Date(overridePayDate) : null;
      const count = await storage.updateApAgingOverrideDateBatch(parsedIds, date);
      res.json({ message: `Updated ${count} entries`, count });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to bulk update override dates" });
    }
  });

  app.patch("/api/ap-aging/bulk-push-date", async (req, res) => {
    try {
      const { ids, days } = req.body;
      if (!Array.isArray(ids) || ids.length === 0) {
        return res.status(400).json({ message: "ids array is required" });
      }
      const numDays = Number(days);
      if (!Number.isInteger(numDays) || numDays <= 0) {
        return res.status(400).json({ message: "days must be a positive whole number" });
      }
      const parsedIds = ids.map((id: any) => parseInt(id)).filter((id: number) => !isNaN(id));
      if (parsedIds.length === 0) {
        return res.status(400).json({ message: "no valid ids provided" });
      }
      const count = await storage.pushApAgingOverrideDateBatch(parsedIds, numDays);
      res.json({ message: `Updated ${count} entries`, count });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to push out pay dates" });
    }
  });

  app.patch("/api/ap-aging/:id/category", async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const { category } = req.body;
      const newCategory: string | null = category ? String(category).trim() || null : null;

      const updated = await storage.updateApAgingCategory(id, newCategory);
      if (!updated) {
        return res.status(404).json({ message: "AP aging entry not found" });
      }

      // Persist vendor -> category memory and propagate to every other open
      // bill for the same vendor so the user's choice "sticks" going forward.
      // Clearing a category also clears it on the vendor's other open bills
      // and removes the memory, so behavior is symmetric with setting it.
      const propagatedCount = await storage.setApAgingCategoryByVendor(updated.vendorName, newCategory);
      if (newCategory) {
        await storage.upsertVendorCategory(updated.vendorName, newCategory);
      } else {
        await storage.deleteVendorCategory(updated.vendorName);
      }

      res.json({ ...updated, category: newCategory, propagatedCount });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to update category" });
    }
  });

  app.patch("/api/ap-aging/bulk-category", async (req, res) => {
    try {
      const { ids, category, skipVendorPropagation } = req.body;
      if (!Array.isArray(ids) || ids.length === 0) {
        return res.status(400).json({ message: "ids array is required" });
      }
      const parsedIds = ids.map((id: any) => parseInt(id)).filter((id: number) => !isNaN(id));
      const newCategory: string | null = category ? String(category).trim() || null : null;

      const updated = await storage.updateApAgingCategoryBatch(parsedIds, newCategory);

      // Update vendor memory and propagate to other open bills for every
      // distinct vendor in the selection, so behavior matches the per-row
      // category update. When skipVendorPropagation is set, only the selected
      // bills are changed and vendor memory is left untouched, so the
      // vendor's other open bills keep their current category.
      let propagatedCount = 0;
      if (!skipVendorPropagation) {
        const uniqueVendors = Array.from(new Set(updated.map(u => u.vendorName)));
        for (const vendor of uniqueVendors) {
          propagatedCount += await storage.setApAgingCategoryByVendor(vendor, newCategory);
          if (newCategory) {
            await storage.upsertVendorCategory(vendor, newCategory);
          } else {
            await storage.deleteVendorCategory(vendor);
          }
        }
      } else {
        propagatedCount = updated.length;
      }

      res.json({ message: `Updated ${updated.length} entries`, count: updated.length, propagatedCount });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to bulk update categories" });
    }
  });

  app.delete("/api/ap-aging", async (req, res) => {
    await storage.clearApAging();
    res.json({ message: "AP aging data cleared" });
  });

  // AP Installments (payment plans)
  app.get("/api/ap-installments", async (_req, res) => {
    try {
      const installments = await storage.getApInstallments();
      res.json(installments);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to fetch installments" });
    }
  });

  // Replace the full set of installments for a single invoice. An empty
  // installments array clears the plan (reverts to single-bill behavior).
  app.put("/api/ap-installments", async (req, res) => {
    try {
      const { vendorName, invoiceNumber, installments } = req.body;
      if (!vendorName || typeof vendorName !== "string") {
        return res.status(400).json({ message: "vendorName is required" });
      }
      if (!invoiceNumber || typeof invoiceNumber !== "string") {
        return res.status(400).json({ message: "invoiceNumber is required" });
      }
      if (!Array.isArray(installments)) {
        return res.status(400).json({ message: "installments array is required" });
      }

      const items = installments.map((item: any) =>
        insertApInstallmentSchema.parse({
          vendorName,
          invoiceNumber,
          payDate: item.payDate,
          amount: item.amount,
        })
      );

      // Reject plans that exceed the bill total (you can't schedule more than
      // you owe). Under-total plans are allowed — the forecast represents the
      // unscheduled remainder at the bill's normal pay date.
      const allBills = await storage.getApAging();
      const normVendor = vendorName.trim().toLowerCase().replace(/\s+/g, " ");
      const bill = allBills.find(
        b => b.vendorName.trim().toLowerCase().replace(/\s+/g, " ") === normVendor && b.invoiceNumber.trim() === invoiceNumber.trim()
      );
      if (bill) {
        const planSum = items.reduce((sum, i) => sum + Number(i.amount), 0);
        if (planSum > Number(bill.amount) + 0.01) {
          return res.status(400).json({ message: "Installments total exceeds the bill amount" });
        }
      }

      const saved = await storage.replaceApInstallments(vendorName, invoiceNumber, items);
      res.json(saved);
    } catch (error: any) {
      res.status(400).json({ message: error.message || "Failed to save installments" });
    }
  });

  app.delete("/api/ap-installments", async (req, res) => {
    try {
      const vendorName = String(req.query.vendorName || "");
      const invoiceNumber = String(req.query.invoiceNumber || "");
      if (!vendorName || !invoiceNumber) {
        return res.status(400).json({ message: "vendorName and invoiceNumber are required" });
      }
      await storage.deleteApInstallmentsForInvoice(vendorName, invoiceNumber);
      res.json({ message: "Payment plan cleared" });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to clear installments" });
    }
  });

  // AP Vendor Priority flags (AP team flags vendors reaching out + sets status)
  app.get("/api/ap-vendor-priorities", async (_req, res) => {
    try {
      const priorities = await storage.getApVendorPriorities();
      res.json(priorities);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to fetch vendor priorities" });
    }
  });

  app.put("/api/ap-vendor-priorities", async (req, res) => {
    try {
      const parsed = insertApVendorPrioritySchema.parse(req.body);
      const saved = await storage.upsertApVendorPriority(parsed.vendorName, parsed.status, parsed.note ?? null, parsed.invoiceNumbers ?? null);
      res.json(saved);
    } catch (error: any) {
      res.status(400).json({ message: error.message || "Failed to save vendor priority" });
    }
  });

  app.delete("/api/ap-vendor-priorities", async (req, res) => {
    try {
      const vendorName = String(req.query.vendorName || "");
      if (!vendorName) {
        return res.status(400).json({ message: "vendorName is required" });
      }
      const removed = await storage.deleteApVendorPriority(vendorName);
      if (!removed) return res.status(404).json({ message: "Vendor flag not found" });
      res.json({ message: "Vendor flag removed" });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to remove vendor priority" });
    }
  });

  // Monthly cash balance routes
  app.get("/api/monthly-cash-balances", async (_req, res) => {
    const items = await storage.getMonthlyCashBalances();
    res.json(items);
  });

  app.post("/api/monthly-cash-balances", async (req, res) => {
    try {
      const monthRaw = String(req.body?.month ?? "");
      const amountRaw = req.body?.amount;
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthRaw)) {
        return res.status(400).json({ message: "Month must be in YYYY-MM format (01-12)" });
      }
      const amount = parseFloat(String(amountRaw).replace(/[,$]/g, ""));
      if (isNaN(amount)) {
        return res.status(400).json({ message: "Amount must be a number" });
      }
      const saved = await storage.upsertMonthlyCashBalance(monthRaw, String(amount));
      res.json(saved);
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to save monthly cash balance" });
    }
  });

  app.delete("/api/monthly-cash-balances/:id", async (req, res) => {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ message: "Invalid id" });
    const ok = await storage.deleteMonthlyCashBalance(id);
    if (!ok) return res.status(404).json({ message: "Not found" });
    res.json({ message: "Deleted" });
  });

  app.get("/api/weekly-forecasts", async (req, res) => {
    const weekStart = typeof req.query.weekStart === "string" ? req.query.weekStart : undefined;
    const entityIdRaw = typeof req.query.entityId === "string" ? req.query.entityId : undefined;
    if (weekStart && !/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) {
      return res.status(400).json({ message: "weekStart must be YYYY-MM-DD" });
    }
    const entityId = entityIdRaw === undefined ? undefined : Number(entityIdRaw);
    if (entityId !== undefined && (!Number.isInteger(entityId) || entityId < 0 || !(await isValidEntityScope(entityId)))) {
      return res.status(400).json({ message: "entityId must reference a valid entity" });
    }
    const items = await storage.getWeeklyForecasts(weekStart, entityId);
    res.json(items);
  });

  app.post("/api/weekly-forecasts", async (req, res) => {
    try {
      const weekStart = String(req.body?.weekStart ?? "");
      const entityId = Number(req.body?.entityId ?? 0);
      const categoryId = Number(req.body?.categoryId);
      const amountRaw = req.body?.amount;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) {
        return res.status(400).json({ message: "weekStart must be YYYY-MM-DD" });
      }
      if (!Number.isInteger(categoryId) || !(await storage.getCategories()).some((category) => category.id === categoryId)) {
        return res.status(400).json({ message: "categoryId must reference a valid category" });
      }
      if (!Number.isInteger(entityId) || entityId < 0 || !(await isValidEntityScope(entityId))) {
        return res.status(400).json({ message: "entityId must reference a valid entity" });
      }
      const amount = parseFloat(String(amountRaw).replace(/[,$]/g, ""));
      if (isNaN(amount)) {
        return res.status(400).json({ message: "Amount must be a number" });
      }
      const saved = await storage.upsertWeeklyForecast(weekStart, entityId, categoryId, String(amount));
      res.json(saved);
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to save weekly forecast" });
    }
  });

  app.delete("/api/weekly-forecasts/:id", async (req, res) => {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ message: "Invalid id" });
    const ok = await storage.deleteWeeklyForecast(id);
    if (!ok) return res.status(404).json({ message: "Not found" });
    res.json({ message: "Deleted" });
  });

  app.get("/api/pnl-entries", async (req, res) => {
    const month = typeof req.query.month === "string" ? req.query.month : undefined;
    if (month && !/^\d{4}-\d{2}$/.test(month)) {
      return res.status(400).json({ message: "month must be YYYY-MM" });
    }
    const items = await storage.getPnlEntries(month);
    res.json(items);
  });

  app.post("/api/pnl-entries", async (req, res) => {
    try {
      const month = String(req.body?.month ?? "");
      const categoryId = Number(req.body?.categoryId);
      const amountRaw = req.body?.amount;
      if (!/^\d{4}-\d{2}$/.test(month)) {
        return res.status(400).json({ message: "month must be YYYY-MM" });
      }
      if (!Number.isFinite(categoryId)) {
        return res.status(400).json({ message: "categoryId must be a number" });
      }
      const amount = parseFloat(String(amountRaw).replace(/[,$]/g, ""));
      if (isNaN(amount)) {
        return res.status(400).json({ message: "Amount must be a number" });
      }
      const saved = await storage.upsertPnlEntry(month, categoryId, String(amount));
      res.json(saved);
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to save P&L entry" });
    }
  });

  app.delete("/api/pnl-entries/:id", async (req, res) => {
    const id = parseInt(req.params.id);
    if (isNaN(id)) return res.status(400).json({ message: "Invalid id" });
    const ok = await storage.deletePnlEntry(id);
    if (!ok) return res.status(404).json({ message: "Not found" });
    res.json({ message: "Deleted" });
  });

  // --- P&L Excel import ---
  const normalizePnlLabel = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

  app.get("/api/pnl-mappings", async (_req, res) => {
    const items = await storage.getPnlRowMappings();
    res.json(items);
  });

  // Parse an uploaded P&L workbook: month columns like "Jan-26" become
  // "2026-01"; YTD/Budget/Variance columns are ignored. If the sheet has a
  // "Category" column, its value is captured per row — categorized rows are
  // the user's own line assignments and take priority. Duplicate labels:
  // a categorized row beats an uncategorized one (subtotal); two categorized
  // rows with the same label are summed; otherwise the LAST occurrence wins
  // (in these reports the last one is the section subtotal).
  app.post("/api/pnl-import/parse", upload.single("file"), async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ message: "No file uploaded" });
      const XLSX = await import("xlsx");
      const wb = XLSX.read(req.file.buffer, { type: "buffer" });
      const requestedSheet = typeof req.body?.sheet === "string" ? req.body.sheet : undefined;
      const sheetName = requestedSheet && wb.SheetNames.includes(requestedSheet) ? requestedSheet : wb.SheetNames[0];
      const ws = wb.Sheets[sheetName];
      if (!ws) return res.status(400).json({ message: "Workbook has no sheets" });
      const grid: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true });

      const MONTH_IDX: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
      const parseMonthHeader = (v: any): string | null => {
        if (v == null) return null;
        const s = String(v).trim();
        if (/ytd|budget|variance|total/i.test(s)) return null;
        let m = s.match(/^([A-Za-z]{3,9})[-\s/]+(\d{2,4})$/);
        if (m) {
          const mi = MONTH_IDX[m[1].slice(0, 3).toLowerCase()];
          if (!mi) return null;
          const y = m[2].length === 2 ? 2000 + parseInt(m[2]) : parseInt(m[2]);
          return `${y}-${String(mi).padStart(2, "0")}`;
        }
        m = s.match(/^(\d{4})-(\d{2})$/);
        if (m) return `${m[1]}-${m[2]}`;
        return null;
      };

      // Find the header row: the first row with at least 2 parseable month columns
      let headerRowIdx = -1;
      let monthCols: { col: number; month: string }[] = [];
      for (let i = 0; i < Math.min(grid.length, 20); i++) {
        const cols: { col: number; month: string }[] = [];
        (grid[i] ?? []).forEach((cell, ci) => {
          const mo = parseMonthHeader(cell);
          if (mo) cols.push({ col: ci, month: mo });
        });
        if (cols.length >= 2) {
          headerRowIdx = i;
          monthCols = cols;
          break;
        }
      }
      if (headerRowIdx === -1) {
        return res.status(400).json({ message: "Could not find a header row with month columns (like Jan-26, Feb-26)" });
      }

      // Optional "Category" column in the header row
      const headerRow = grid[headerRowIdx] ?? [];
      const categoryCol = headerRow.findIndex(
        (h: any) => typeof h === "string" && h.trim().toLowerCase() === "category",
      );

      // Collect data rows
      const byLabel = new Map<string, { label: string; values: Record<string, number>; category: string | null }>();
      for (let i = headerRowIdx + 1; i < grid.length; i++) {
        const row = grid[i] ?? [];
        const labelCell = row[0] ?? row[1];
        const rawLabel = labelCell == null ? "" : String(labelCell).trim();
        if (!rawLabel) continue;
        const values: Record<string, number> = {};
        let hasNumber = false;
        for (const { col, month } of monthCols) {
          const v = row[col];
          if (typeof v === "number" && isFinite(v)) {
            values[month] = v;
            if (v !== 0) hasNumber = true;
          }
        }
        if (!hasNumber) continue;
        const catCell = categoryCol >= 0 ? row[categoryCol] : null;
        const category = catCell != null && String(catCell).trim() !== "" ? String(catCell).trim() : null;
        const key = normalizePnlLabel(rawLabel);
        const existing = byLabel.get(key);
        if (existing) {
          if (existing.category && !category) continue; // keep the categorized row
          if (existing.category && category) {
            // Two categorized detail lines with the same name: sum them
            for (const [mo, v] of Object.entries(values)) {
              existing.values[mo] = (existing.values[mo] ?? 0) + v;
            }
            continue;
          }
        }
        byLabel.set(key, { label: rawLabel, values, category });
      }

      // Match file category names to app categories (case/space-insensitive)
      const cats = await storage.getCategories();
      const catIdByName = new Map(cats.map((c) => [normalizePnlLabel(c.name), c.id]));
      const rowsOut = Array.from(byLabel.values()).map((r) => ({
        ...r,
        categoryId: r.category != null ? (catIdByName.get(normalizePnlLabel(r.category)) ?? null) : null,
      }));

      res.json({
        sheetNames: wb.SheetNames,
        sheet: sheetName,
        months: monthCols.map((c) => c.month),
        hasCategoryColumn: categoryCol >= 0,
        rows: rowsOut,
      });
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to parse Excel file" });
    }
  });

  // Apply an import: save the row->category mappings, then total the mapped
  // rows per category per month and upsert pnl_entries (stored as positive
  // magnitudes, matching manual entry). Zero totals are skipped so months
  // without data are left untouched.
  app.post("/api/pnl-import/apply", async (req, res) => {
    try {
      const mappings = req.body?.mappings;
      const rows = req.body?.rows;
      const months = req.body?.months;
      if (!Array.isArray(mappings) || !Array.isArray(rows) || !Array.isArray(months)) {
        return res.status(400).json({ message: "mappings, rows and months are required" });
      }
      const validMonths = months.filter((m: any) => typeof m === "string" && /^\d{4}-\d{2}$/.test(m));

      // Save mappings (normalized label -> categoryId or null=ignore)
      const mapByLabel = new Map<string, number | null>();
      for (const m of mappings) {
        const label = typeof m?.rowLabel === "string" ? normalizePnlLabel(m.rowLabel) : "";
        if (!label) continue;
        const cid = m?.categoryId == null ? null : Number(m.categoryId);
        if (cid !== null && !Number.isFinite(cid)) continue;
        mapByLabel.set(label, cid);
        await storage.upsertPnlRowMapping(label, cid);
      }

      // Total per category per month
      const totals = new Map<string, number>(); // `${month}|${categoryId}` -> net sum
      for (const r of rows) {
        const label = typeof r?.label === "string" ? normalizePnlLabel(r.label) : "";
        if (!label) continue;
        const cid = mapByLabel.get(label);
        if (cid == null) continue;
        const values = r?.values ?? {};
        for (const month of validMonths) {
          const v = Number(values[month]);
          if (!isFinite(v) || v === 0) continue;
          const key = `${month}|${cid}`;
          totals.set(key, (totals.get(key) ?? 0) + v);
        }
      }

      // Overwrite: clear ALL saved P&L amounts for the months covered by the
      // report (including manually entered ones), then write the new totals.
      await storage.deletePnlEntriesForMonths(validMonths);

      let saved = 0;
      for (const [key, net] of Array.from(totals.entries())) {
        const [month, cidStr] = key.split("|");
        const amount = Math.abs(net);
        if (amount === 0) continue;
        await storage.upsertPnlEntry(month, parseInt(cidStr), amount.toFixed(2));
        saved++;
      }

      res.json({ saved, mappingsSaved: mapByLabel.size, months: validMonths });
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Failed to apply P&L import" });
    }
  });

  app.post("/api/ap-aging/sync-ramp", async (req, res) => {
    try {
      const { bills, skipped, rawCount, skipReasons } = await fetchRampBills();

      // Keep the entity list in sync with Ramp so every bill can be assigned to
      // its owning entity. If the entity sync fails we ABORT before touching AP
      // data: silently defaulting every bill's entity would produce a
      // successful-looking sync with wrong per-entity forecasts.
      let entityByRampId = new Map<string, number>();
      try {
        await syncEntitiesFromRamp(await fetchRampEntities());
        const appEntities = await storage.getEntities();
        entityByRampId = new Map(
          appEntities.filter(e => e.rampEntityId).map(e => [e.rampEntityId as string, e.id]),
        );
      } catch (entityErr: any) {
        console.error("Ramp sync aborted: entity sync failed:", entityErr);
        return res.status(502).json({
          message: `Ramp entity sync failed — AP data left untouched. ${entityErr?.message || ""}`.trim(),
        });
      }

      const existingAp = await storage.getApAging();
      const overrideMap = new Map<string, { overridePayDate?: Date; category?: string; creditCardId?: number }>();
      const vendorCategoryMap = new Map<string, string>();
      const savedVendorCats = await storage.getVendorCategories();
      savedVendorCats.forEach(v => vendorCategoryMap.set(normalizeVendorName(v.vendorName), v.category));
      existingAp.forEach((ap) => {
        if (ap.category) vendorCategoryMap.set(normalizeVendorName(ap.vendorName), ap.category);
        if (ap.invoiceNumber && ap.invoiceNumber !== "N/A") {
          const key = `${ap.vendorName}||${ap.invoiceNumber}`;
          const saved: { overridePayDate?: Date; category?: string; creditCardId?: number } = {};
          if (ap.overridePayDate) saved.overridePayDate = new Date(ap.overridePayDate);
          if (ap.category) saved.category = ap.category;
          if (ap.creditCardId) saved.creditCardId = ap.creditCardId;
          if (saved.overridePayDate || saved.category || saved.creditCardId) overrideMap.set(key, saved);
        }
      });

      await storage.clearApAging();

      const batchId = `ramp_${Date.now()}`;
      const items = bills.map((b) => ({
        vendorName: b.vendorName,
        invoiceNumber: b.invoiceNumber || "N/A",
        invoiceDate: b.invoiceDate,
        dueDate: b.dueDate,
        amount: String(b.amount),
        category: null,
        status: "pending",
        importBatchId: batchId,
        // null = default entity (also used when Ramp doesn't report an entity)
        entityId: (b.rampEntityId && entityByRampId.get(b.rampEntityId)) || null,
      }));

      const created = await storage.createApAgingBatch(items);
      // Remember when each bill was FIRST imported (survives clear/reimport).
      await storage.recordBillsFirstSeen(created.map(e => billFirstSeenKey(e.vendorName, e.invoiceNumber, e.invoiceDate, e.dueDate)));

      // Load user-chosen entity overrides (survive syncs; keyed by vendor+invoice).
      const entityOverrideRows = await storage.getApEntityOverrides();
      const entityOverrideMap = new Map<string, number>();
      entityOverrideRows.forEach((r) => {
        entityOverrideMap.set(`${r.vendorName}||${r.invoiceNumber}`, r.entityId);
      });

      let overridesRestored = 0;
      for (const entry of created) {
        let restoreOverride: Date | null = null;
        let restoreCategory: string | null = null;
        let restoreCreditCardId: number | null = null;
        let restoreEntityId: number | null = null;

        if (entry.invoiceNumber !== "N/A") {
          const key = `${entry.vendorName}||${entry.invoiceNumber}`;
          const saved = overrideMap.get(key);
          if (saved) {
            if (saved.overridePayDate) restoreOverride = saved.overridePayDate;
            if (saved.category && !entry.category) restoreCategory = saved.category;
            if (saved.creditCardId) restoreCreditCardId = saved.creditCardId;
          }
          // Entity override wins over Ramp's auto-assigned entity.
          const overrideEntity = entityOverrideMap.get(key);
          if (overrideEntity !== undefined) restoreEntityId = overrideEntity;
        }

        if (!entry.category && !restoreCategory) {
          const vendorCategory = vendorCategoryMap.get(normalizeVendorName(entry.vendorName));
          if (vendorCategory) restoreCategory = vendorCategory;
        }

        const needsUpdate = restoreOverride || restoreCategory || restoreCreditCardId || restoreEntityId !== null;
        if (needsUpdate) {
          if (restoreOverride) await storage.updateApAgingOverrideDate(entry.id, restoreOverride);
          if (restoreCategory) await storage.updateApAgingCategory(entry.id, restoreCategory);
          if (restoreCreditCardId) await storage.updateApAgingCreditCard(entry.id, restoreCreditCardId);
          if (restoreEntityId !== null) await storage.updateApAgingEntity(entry.id, restoreEntityId);
          overridesRestored++;
        }
      }

      // Preserve payment plans across the sync. Installments live in a separate
      // table keyed by vendor + invoice number and are NOT deleted here, so a
      // plan re-attaches automatically when the same vendor + invoice comes
      // back. But Ramp can report a different invoice number for the same bill
      // (its invoice_number field may be populated/changed between syncs, or the
      // plan was first created on a CSV-imported version), which orphans the
      // plan. When a plan no longer matches any new bill by invoice number,
      // re-key it to the unique new bill from the same vendor with the same
      // amount so the plan sticks.
      let plansReattached = 0;
      try {
        const installments = await storage.getApInstallments();
        const planKeys = new Map<string, { vendorName: string; invoiceNumber: string }>();
        for (const inst of installments) {
          const key = `${normalizeVendorName(inst.vendorName)}||${inst.invoiceNumber.trim()}`;
          if (!planKeys.has(key)) planKeys.set(key, { vendorName: inst.vendorName, invoiceNumber: inst.invoiceNumber });
        }
        if (planKeys.size > 0) {
          const newKeySet = new Set(created.map(b => `${normalizeVendorName(b.vendorName)}||${b.invoiceNumber.trim()}`));
          const oldByKey = new Map(existingAp.map(b => [`${normalizeVendorName(b.vendorName)}||${b.invoiceNumber.trim()}`, b]));
          for (const [key, plan] of planKeys) {
            if (newKeySet.has(key)) continue; // plan still matches a bill; nothing to do
            const oldBill = oldByKey.get(key);
            if (!oldBill) continue; // no prior bill to compare amount against
            const oldAmount = Number(oldBill.amount);
            const planVendorKey = normalizeVendorName(plan.vendorName);
            const candidates = created.filter(b =>
              normalizeVendorName(b.vendorName) === planVendorKey &&
              Math.abs(Number(b.amount) - oldAmount) < 0.005
            );
            // Only re-key on a unique match to avoid attaching to the wrong bill,
            // and never onto a bill that already has its own plan (would merge them).
            if (candidates.length === 1) {
              const targetKey = `${normalizeVendorName(candidates[0].vendorName)}||${candidates[0].invoiceNumber.trim()}`;
              if (planKeys.has(targetKey)) continue;
              const moved = await storage.rekeyApInstallments(plan.vendorName, plan.invoiceNumber, candidates[0].vendorName, candidates[0].invoiceNumber);
              if (moved > 0) plansReattached++;
            }
          }
        }
      } catch (planErr) {
        console.error("Ramp sync: failed to preserve payment plans:", planErr);
      }

      // Drop vendor priority flags whose bills/invoices were paid off in Ramp
      // (present before this sync, gone after it).
      const flagsRemoved = await storage.removePaidVendorPriorities(existingAp, created);

      res.json({
        message: "Ramp AP aging sync complete",
        importedCount: created.length,
        skippedCount: skipped,
        rawCount,
        overridesRestored,
        plansReattached,
        flagsRemoved,
        skipReasons,
      });
    } catch (err: any) {
      console.error("Ramp AP sync error:", err);
      res.status(500).json({ message: err?.message || "Failed to sync from Ramp" });
    }
  });

  // AR Aging routes
  app.get("/api/ar-aging", async (req, res) => {
    const items = await storage.getArAging();
    res.json(items);
  });

  app.post("/api/ar-aging/import", upload.single("file"), async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ message: "No file provided" });
      }

      const csvContent = decodeCsvBuffer(req.file.buffer);
      const parsed = Papa.parse(csvContent, { header: true, skipEmptyLines: true });

      if (!parsed.data || parsed.data.length === 0) {
        return res.status(400).json({ message: "CSV file is empty or invalid" });
      }

      await storage.clearArAging();

      const batchId = `ar_${Date.now()}`;
      const items: any[] = [];
      const errors: Array<{ row: number; reason: string }> = [];

      for (let i = 0; i < (parsed.data as Record<string, string>[]).length; i++) {
        const row = (parsed.data as Record<string, string>[])[i];
        try {
          const customerName = getCsvField(row, ["Customer Name", "customer_name", "Customer", "Company", "Name", "Publisher"]);
          const companyId = getCsvField(row, ["Company ID", "company_id", "CompanyID", "Company Id", "Customer ID", "ID"]).trim();
          const invoiceNumber = getCsvField(row, ["Invoice Number", "invoice_number", "Invoice #", "Invoice", "Num"]);
          const invoiceDateStr = getCsvField(row, ["Invoice Date", "invoice_date", "Bill Date", "Date"]);
          const dueDateStr = getCsvField(row, ["Due Date", "due_date", "Bill Due At", "Due"]);
          const amountStr = getCsvField(row, ["Amount", "amount", "Total Due", "total_due", "Total", "Balance", "Open Balance", "Subtotal"]);
          const daysPastDueStr = getCsvField(row, ["Days Past Due", "days_past_due", "Past Due", "Days Outstanding", "DPD"]);
          const collectionsStr = getCsvField(row, ["Collections", "In Collections", "Collection Status"]);
          const collectionsAmount = parseFloat((collectionsStr || "").replace(/[,$]/g, "")) || 0;
          // An amount in the "Collections" aging bucket means the invoice is in
          // collections and should not be projected as an inflow.
          const inCollections = collectionsAmount > 0;
          const writeOffStr = getCsvField(row, ["Write Off", "Write-Off", "write_off", "Written Off", "Writeoff", "Bad Debt"]);
          const writeOffAmount = parseFloat((writeOffStr || "").replace(/[,$]/g, "")) || 0;
          // An amount in the "Write Off" aging bucket means the invoice has been
          // written off and should not be projected as an inflow.
          const writtenOff = writeOffAmount > 0;
          const pubs = getCsvField(row, ["Pub(s)", "Pubs", "Pub", "Publication", "Publications"]).trim();

          if (!customerName.trim()) {
            errors.push({ row: i + 2, reason: "Missing customer name" });
            continue;
          }

          const invoiceDate = parseDate(invoiceDateStr);
          const dueDate = parseDate(dueDateStr);
          const amount = parseFloat(amountStr.replace(/[,$]/g, ""));
          const daysPastDue = daysPastDueStr ? parseInt(daysPastDueStr) : 0;

          if (!invoiceDate) {
            errors.push({ row: i + 2, reason: `Invalid invoice date "${invoiceDateStr}"` });
            continue;
          }
          if (!dueDate) {
            errors.push({ row: i + 2, reason: `Invalid due date "${dueDateStr}"` });
            continue;
          }
          if (isNaN(amount)) {
            errors.push({ row: i + 2, reason: `Invalid amount "${amountStr}"` });
            continue;
          }

          items.push({
            customerName: customerName.trim(),
            companyId: companyId || null,
            invoiceNumber: invoiceNumber.trim() || "N/A",
            invoiceDate,
            dueDate,
            amount: String(amount),
            daysPastDue: isNaN(daysPastDue) ? 0 : daysPastDue,
            status: "open",
            inCollections,
            writtenOff,
            pubs: pubs || null,
            importBatchId: batchId,
          });
        } catch (err) {
          errors.push({ row: i + 2, reason: err instanceof Error ? err.message : "Unknown error" });
        }
      }

      const created = await storage.createArAgingBatch(items);
      res.json({
        message: "AR Aging import complete",
        importedCount: created.length,
        skippedCount: errors.length,
        errors: errors.length > 0 ? errors : undefined,
      });
    } catch (err) {
      console.error("AR Aging import error:", err);
      res.status(400).json({ message: "Failed to parse CSV file" });
    }
  });

  app.delete("/api/ar-aging", async (req, res) => {
    await storage.clearArAging();
    await storage.clearArCustomerHistory();
    res.json({ message: "AR aging data cleared" });
  });

  // AR Uncollectable Customers routes. Marking a customer uncollectable excludes
  // all of their open invoices from the cash forecast's projected AR inflows.
  app.get("/api/ar-uncollectable", async (_req, res) => {
    try {
      const rows = await storage.getArUncollectableCustomers();
      res.json(rows);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to fetch uncollectable customers" });
    }
  });

  app.post("/api/ar-uncollectable", async (req, res) => {
    try {
      const { customerName, note } = req.body ?? {};
      if (!customerName || !String(customerName).trim()) {
        return res.status(400).json({ message: "customerName is required" });
      }
      const row = await storage.addArUncollectableCustomer(String(customerName), note != null ? String(note) : null);
      res.json(row);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to mark customer uncollectable" });
    }
  });

  app.delete("/api/ar-uncollectable", async (req, res) => {
    try {
      const { customerName } = req.body ?? {};
      if (!customerName || !String(customerName).trim()) {
        return res.status(400).json({ message: "customerName is required" });
      }
      const removed = await storage.removeArUncollectableCustomer(String(customerName));
      res.json({ removed });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to unmark customer" });
    }
  });

  // AP Paid Bills routes. Marking a bill paid excludes it from the cash
  // forecast's AP outflows. Keyed by vendor + invoice number so it survives
  // Ramp syncs / CSV re-imports.
  app.get("/api/ap-paid", async (_req, res) => {
    try {
      const rows = await storage.getApPaidBills();
      res.json(rows);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to fetch paid bills" });
    }
  });

  app.post("/api/ap-paid", async (req, res) => {
    try {
      const { vendorName, invoiceNumber } = req.body ?? {};
      if (!vendorName || !String(vendorName).trim()) {
        return res.status(400).json({ message: "vendorName is required" });
      }
      if (invoiceNumber == null || !String(invoiceNumber).trim()) {
        return res.status(400).json({ message: "invoiceNumber is required" });
      }
      const row = await storage.addApPaidBill(String(vendorName), String(invoiceNumber));
      res.json(row);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to mark bill paid" });
    }
  });

  app.delete("/api/ap-paid", async (req, res) => {
    try {
      const { vendorName, invoiceNumber } = req.body ?? {};
      if (!vendorName || !String(vendorName).trim()) {
        return res.status(400).json({ message: "vendorName is required" });
      }
      if (invoiceNumber == null || !String(invoiceNumber).trim()) {
        return res.status(400).json({ message: "invoiceNumber is required" });
      }
      const removed = await storage.removeApPaidBill(String(vendorName), String(invoiceNumber));
      res.json({ removed });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to unmark bill" });
    }
  });

  // AP Partial Payment routes: apply cumulative partial payments to a bill.
  // Keyed by vendor + invoice number so amounts survive re-imports/syncs.
  app.get("/api/ap-partial", async (_req, res) => {
    try {
      const rows = await storage.getApPartialPayments();
      res.json(rows);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to fetch partial payments" });
    }
  });

  app.post("/api/ap-partial", async (req, res) => {
    try {
      const { vendorName, invoiceNumber, amount } = req.body ?? {};
      if (!vendorName || !String(vendorName).trim()) {
        return res.status(400).json({ message: "vendorName is required" });
      }
      if (invoiceNumber == null || !String(invoiceNumber).trim()) {
        return res.status(400).json({ message: "invoiceNumber is required" });
      }
      const amt = Number(amount);
      if (!Number.isFinite(amt) || amt <= 0) {
        return res.status(400).json({ message: "amount must be a positive number" });
      }
      // Validate against the matching open bill so the cumulative paid amount
      // can never reach or exceed the bill total (use "Mark as paid" for that).
      const vnorm = normalizeVendorName(String(vendorName));
      const invoice = String(invoiceNumber).trim();
      const bills = await storage.getApAging();
      const bill = bills.find(
        (b) => normalizeVendorName(b.vendorName) === vnorm && b.invoiceNumber.trim() === invoice,
      );
      if (bill) {
        const existing = await storage.getApPartialPayments();
        const prior = existing.find(
          (p) => normalizeVendorName(p.vendorName) === vnorm && p.invoiceNumber.trim() === invoice,
        );
        const alreadyPaid = prior ? Number(prior.amountPaid) : 0;
        const total = Number(bill.amount) || 0;
        if (alreadyPaid + amt >= total - 0.005) {
          return res.status(400).json({
            message: "This payment would cover the full remaining balance — use \"Mark as paid\" instead.",
          });
        }
      }
      const row = await storage.applyApPartialPayment(String(vendorName), String(invoiceNumber), amt);
      res.json(row);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to apply partial payment" });
    }
  });

  app.delete("/api/ap-partial", async (req, res) => {
    try {
      const { vendorName, invoiceNumber } = req.body ?? {};
      if (!vendorName || !String(vendorName).trim()) {
        return res.status(400).json({ message: "vendorName is required" });
      }
      if (invoiceNumber == null || !String(invoiceNumber).trim()) {
        return res.status(400).json({ message: "invoiceNumber is required" });
      }
      const removed = await storage.removeApPartialPayment(String(vendorName), String(invoiceNumber));
      res.json({ removed });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to clear partial payments" });
    }
  });

  // AP Must-Pay routes: flag bills that absolutely have to be funded. Keyed by
  // vendor + invoice number so flags survive Ramp syncs / CSV re-imports.
  app.get("/api/ap-must-pay", async (_req, res) => {
    try {
      const rows = await storage.getApMustPayBills();
      res.json(rows);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to fetch must-pay bills" });
    }
  });

  app.post("/api/ap-must-pay", async (req, res) => {
    try {
      const { vendorName, invoiceNumber } = req.body ?? {};
      if (!vendorName || !String(vendorName).trim()) {
        return res.status(400).json({ message: "vendorName is required" });
      }
      if (invoiceNumber == null || !String(invoiceNumber).trim()) {
        return res.status(400).json({ message: "invoiceNumber is required" });
      }
      const row = await storage.addApMustPayBill(String(vendorName), String(invoiceNumber));
      res.json(row);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to flag bill" });
    }
  });

  app.delete("/api/ap-must-pay", async (req, res) => {
    try {
      const { vendorName, invoiceNumber } = req.body ?? {};
      if (!vendorName || !String(vendorName).trim()) {
        return res.status(400).json({ message: "vendorName is required" });
      }
      if (invoiceNumber == null || !String(invoiceNumber).trim()) {
        return res.status(400).json({ message: "invoiceNumber is required" });
      }
      const removed = await storage.removeApMustPayBill(String(vendorName), String(invoiceNumber));
      res.json({ removed });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to unflag bill" });
    }
  });

  // Must-pay typed-forecast labels (e.g. Payroll rows imported from Excel).
  app.get("/api/must-pay-labels", async (_req, res) => {
    try {
      const rows = await storage.getMustPayLabels();
      res.json(rows);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to fetch must-pay labels" });
    }
  });

  app.post("/api/must-pay-labels", async (req, res) => {
    try {
      const { label } = req.body ?? {};
      if (!label || !String(label).trim()) {
        return res.status(400).json({ message: "label is required" });
      }
      const row = await storage.addMustPayLabel(String(label));
      res.json(row);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to flag label" });
    }
  });

  app.delete("/api/must-pay-labels", async (req, res) => {
    try {
      const { label } = req.body ?? {};
      if (!label || !String(label).trim()) {
        return res.status(400).json({ message: "label is required" });
      }
      const removed = await storage.removeMustPayLabel(String(label));
      res.json({ removed });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to unflag label" });
    }
  });

  app.get("/api/must-pay-categories", async (_req, res) => {
    try {
      const rows = await storage.getMustPayCategories();
      res.json(rows);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to fetch must-pay categories" });
    }
  });

  app.post("/api/must-pay-categories", async (req, res) => {
    try {
      const { categoryName } = req.body ?? {};
      if (!categoryName || !String(categoryName).trim()) {
        return res.status(400).json({ message: "categoryName is required" });
      }
      const row = await storage.addMustPayCategory(String(categoryName));
      res.json(row);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to flag category" });
    }
  });

  app.delete("/api/must-pay-categories", async (req, res) => {
    try {
      const { categoryName } = req.body ?? {};
      if (!categoryName || !String(categoryName).trim()) {
        return res.status(400).json({ message: "categoryName is required" });
      }
      const removed = await storage.removeMustPayCategory(String(categoryName));
      res.json({ removed });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to unflag category" });
    }
  });

  // AR Customer History routes
  app.get("/api/ar-customer-history", async (req, res) => {
    const history = await storage.getArCustomerHistory();
    res.json(history);
  });

  app.post("/api/ar-customer-history/calculate", async (req, res) => {
    try {
      const arItems = await storage.getArAging();
      const customerInvoices = new Map<string, { totalDays: number; count: number }>();

      for (const item of arItems) {
        // Average days each customer pays PAST the invoice due date. Projected
        // collection = due date + this value, so it must be measured from the
        // due date (not the invoice date).
        const daysLate = Math.max(0, item.daysPastDue || 0);

        const existing = customerInvoices.get(item.customerName) || { totalDays: 0, count: 0 };
        existing.totalDays += daysLate;
        existing.count += 1;
        customerInvoices.set(item.customerName, existing);
      }

      const results: any[] = [];
      for (const [customerName, data] of customerInvoices.entries()) {
        const avgDaysLate = Math.round(data.totalDays / data.count);
        const result = await storage.upsertArCustomerHistory(customerName, avgDaysLate, data.count);
        results.push(result);
      }

      res.json({ message: "Customer history calculated", customersUpdated: results.length, history: results });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to calculate customer history" });
    }
  });

  // Import per-customer "Average Days to Pay" from an aging SUMMARY CSV. Unlike
  // the calculate endpoint (which derives lateness from the detail), this stores
  // the customer's average days from INVOICE DATE to payment, which the forecast
  // uses to project each invoice's collection date (invoiceDate + avgDaysToPay).
  app.post("/api/ar-customer-history/import", upload.single("file"), async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ message: "No file provided" });
      }

      const csvContent = decodeCsvBuffer(req.file.buffer);
      const parsed = Papa.parse(csvContent, { header: true, skipEmptyLines: true });

      if (!parsed.data || parsed.data.length === 0) {
        return res.status(400).json({ message: "CSV file is empty or invalid" });
      }

      await storage.clearArCustomerHistory();

      const rows = parsed.data as Record<string, string>[];
      let importedCount = 0;
      let skippedCount = 0;

      for (const row of rows) {
        const customerName = getCsvField(row, ["Customer Name", "customer_name", "Customer", "Company", "Name", "Publisher"]).trim();
        const companyId = getCsvField(row, ["ID", "Company ID", "company_id", "CompanyID", "Company Id", "Customer ID"]).trim();
        const avgStr = getCsvField(row, ["Average Days to Pay", "Avg Days to Pay", "Average Days To Pay", "average_days_to_pay", "avg_days_to_pay", "Days to Pay", "Days To Pay", "ADP", "Avg Pay", "Average Pay"]);
        const countStr = getCsvField(row, ["Invoice Count", "invoice_count", "Invoices", "Count", "# Invoices"]);

        if (!customerName) {
          skippedCount++;
          continue;
        }

        const avgDaysToPay = Math.round(parseFloat((avgStr || "").replace(/[,]/g, "")));
        if (!Number.isFinite(avgDaysToPay)) {
          skippedCount++;
          continue;
        }

        const invoiceCount = countStr ? parseInt(countStr.replace(/[,]/g, "")) || 0 : 0;
        await storage.upsertArCustomerHistory(customerName, Math.max(0, avgDaysToPay), invoiceCount, companyId || null);
        importedCount++;
      }

      res.json({ message: "Customer payment history imported", importedCount, skippedCount });
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to import customer history" });
    }
  });

  // Manual Outflows routes
  app.get("/api/manual-outflows", async (req, res) => {
    const outflows = await storage.getManualOutflows();
    res.json(outflows);
  });

  app.post("/api/manual-outflows", async (req, res) => {
    try {
      const { name, amount, frequency, startDate, endDate, direction, category, mustPay, entityId, transferToEntityId } = req.body;
      if (!name || !amount || !startDate) {
        return res.status(400).json({ message: "Name, amount, and start date are required" });
      }
      const validFrequencies = ["once", "weekly", "biweekly", "twice_monthly", "bimonthly", "monthly"];
      const freq = frequency || "once";
      if (!validFrequencies.includes(freq)) {
        return res.status(400).json({ message: `Invalid frequency. Must be one of: ${validFrequencies.join(", ")}` });
      }
      const dir = direction === "inflow" ? "inflow" : "outflow";
      const ownerEntity = Number.isInteger(entityId) && entityId > 0 ? entityId : null;
      if (ownerEntity !== null && !(await isValidEntityScope(ownerEntity))) {
        return res.status(400).json({ message: "Invalid entityId" });
      }
      let transferTo: number | null = null;
      if (Number.isInteger(transferToEntityId) && transferToEntityId > 0) {
        if (!(await isValidEntityScope(transferToEntityId))) {
          return res.status(400).json({ message: "Invalid transferToEntityId" });
        }
        // Compare against the EFFECTIVE owner (null/0 = default entity) so a
        // transfer can never end up with both legs in the same entity.
        const effectiveOwner = ownerEntity ?? (await storage.ensureDefaultEntity()).id;
        if (transferToEntityId === effectiveOwner) {
          return res.status(400).json({ message: "Transfer must go to a different entity" });
        }
        transferTo = transferToEntityId;
      }
      const outflow = await storage.createManualOutflow({
        name: name.trim(),
        amount: String(Math.abs(parseFloat(String(amount).replace(/[,$]/g, "")))),
        direction: dir,
        category: category && String(category).trim() ? String(category).trim() : null,
        frequency: freq,
        mustPay: dir === "outflow" && mustPay === true,
        startDate: new Date(startDate),
        endDate: endDate ? new Date(endDate) : null,
        entityId: ownerEntity,
        transferToEntityId: transferTo,
      });
      res.json(outflow);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to create manual outflow" });
    }
  });

  app.patch("/api/manual-outflows/:id", async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const { name, amount, frequency, startDate, endDate, direction, category, mustPay, entityId, transferToEntityId } = req.body;
      const updates: Record<string, any> = {};
      if (mustPay !== undefined) updates.mustPay = mustPay === true;
      if (entityId !== undefined) {
        const owner = Number.isInteger(entityId) && entityId > 0 ? entityId : null;
        if (owner !== null && !(await isValidEntityScope(owner))) {
          return res.status(400).json({ message: "Invalid entityId" });
        }
        updates.entityId = owner;
        // Changing the owner without touching the receiver can still create a
        // same-entity transfer against the persisted receiver — check it too.
        if (transferToEntityId === undefined) {
          const existing = await storage.getManualOutflows().then(rows => rows.find(r => r.id === id));
          if (!existing) return res.status(404).json({ message: "Manual outflow not found" });
          if (existing.transferToEntityId != null) {
            const effectiveOwner = owner ?? (await storage.ensureDefaultEntity()).id;
            if (existing.transferToEntityId === effectiveOwner) {
              return res.status(400).json({ message: "Transfer must go to a different entity" });
            }
          }
        }
      }
      if (transferToEntityId !== undefined) {
        if (Number.isInteger(transferToEntityId) && transferToEntityId > 0) {
          if (!(await isValidEntityScope(transferToEntityId))) {
            return res.status(400).json({ message: "Invalid transferToEntityId" });
          }
          // Validate against the EFFECTIVE owner after this update: the new
          // owner if provided, else the persisted row's owner (null = default).
          const existing = await storage.getManualOutflows().then(rows => rows.find(r => r.id === id));
          if (!existing) return res.status(404).json({ message: "Manual outflow not found" });
          const ownerAfter = updates.entityId !== undefined ? updates.entityId : existing.entityId;
          const effectiveOwner = ownerAfter ?? (await storage.ensureDefaultEntity()).id;
          if (transferToEntityId === effectiveOwner) {
            return res.status(400).json({ message: "Transfer must go to a different entity" });
          }
          updates.transferToEntityId = transferToEntityId;
        } else {
          updates.transferToEntityId = null;
        }
      }
      if (name !== undefined) updates.name = String(name).trim();
      if (amount !== undefined) updates.amount = String(Math.abs(parseFloat(String(amount).replace(/[,$]/g, ""))));
      if (direction !== undefined) updates.direction = direction === "inflow" ? "inflow" : "outflow";
      if (category !== undefined) updates.category = category && String(category).trim() ? String(category).trim() : null;
      if (frequency !== undefined) {
        const validFrequencies = ["once", "weekly", "biweekly", "twice_monthly", "bimonthly", "monthly"];
        if (!validFrequencies.includes(frequency)) {
          return res.status(400).json({ message: `Invalid frequency. Must be one of: ${validFrequencies.join(", ")}` });
        }
        updates.frequency = frequency;
      }
      if (startDate !== undefined) updates.startDate = new Date(startDate);
      if (endDate !== undefined) updates.endDate = endDate ? new Date(endDate) : null;
      const updated = await storage.updateManualOutflow(id, updates);
      if (!updated) return res.status(404).json({ message: "Manual outflow not found" });
      res.json(updated);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to update manual outflow" });
    }
  });

  app.delete("/api/manual-outflows/:id", async (req, res) => {
    const id = parseInt(req.params.id);
    await storage.deleteManualOutflow(id);
    res.json({ message: "Manual outflow deleted" });
  });

  // Monthly Forecasts (Excel-imported long-term forecast)
  app.get("/api/monthly-forecasts", async (_req, res) => {
    const items = await storage.getMonthlyForecasts();
    res.json(items);
  });

  app.post("/api/monthly-forecasts/bulk", async (req, res) => {
    try {
      const { forecasts, mode } = req.body;
      if (!Array.isArray(forecasts)) {
        return res.status(400).json({ message: "forecasts must be an array" });
      }
      const bulkEntityId = req.body?.entityId !== undefined ? parseInt(String(req.body.entityId)) : 0;
      if (!Number.isInteger(bulkEntityId) || bulkEntityId < 0 || !(await isValidEntityScope(bulkEntityId))) {
        return res.status(400).json({ message: "Invalid entityId" });
      }
      const rows: { month: string; label: string; amount: string; entityId: number }[] = [];
      const seen = new Set<string>();
      for (const f of forecasts) {
        // `month` actually holds a week-start date "YYYY-MM-DD" (see schema).
        const month = String(f?.month || "").trim();
        const label = String(f?.label || "").trim();
        const amountNum = parseFloat(String(f?.amount).replace(/[,$]/g, ""));
        if (!/^\d{4}-\d{2}-\d{2}$/.test(month)) {
          return res.status(400).json({ message: `Invalid week "${month}". Expected YYYY-MM-DD.` });
        }
        if (!label) {
          return res.status(400).json({ message: "Each forecast row needs a category name." });
        }
        if (!Number.isFinite(amountNum)) {
          return res.status(400).json({ message: `Invalid amount for ${label} (${month}).` });
        }
        const key = `${month}::${label.toLowerCase()}`;
        if (seen.has(key)) {
          return res.status(400).json({ message: `Duplicate category "${label}" for ${month}.` });
        }
        seen.add(key);
        rows.push({ month, label, amount: String(amountNum), entityId: bulkEntityId });
      }
      const saved = mode === "merge"
        ? await storage.mergeMonthlyForecasts(rows)
        : await storage.replaceMonthlyForecasts(rows, bulkEntityId);
      res.json(saved);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to save monthly forecasts" });
    }
  });

  // Typed by-period grid: replaces exactly the rectangular scope (months x labels)
  // the grid owns, leaving any Excel-imported months/labels outside it untouched.
  app.post("/api/monthly-forecasts/grid", async (req, res) => {
    try {
      const { months, labels, forecasts } = req.body;
      if (!Array.isArray(months) || !Array.isArray(labels) || !Array.isArray(forecasts)) {
        return res.status(400).json({ message: "months, labels and forecasts must be arrays" });
      }
      const gridEntityId = req.body?.entityId !== undefined ? parseInt(String(req.body.entityId)) : 0;
      if (!Number.isInteger(gridEntityId) || gridEntityId < 0 || !(await isValidEntityScope(gridEntityId))) {
        return res.status(400).json({ message: "Invalid entityId" });
      }
      const monthList: string[] = [];
      for (const m of months) {
        const month = String(m || "").trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(month)) {
          return res.status(400).json({ message: `Invalid week "${month}". Expected YYYY-MM-DD.` });
        }
        monthList.push(month);
      }
      const labelList: string[] = labels.map((l: any) => String(l || "").trim()).filter(Boolean);
      const rows: { month: string; label: string; amount: string; entityId: number }[] = [];
      const seen = new Set<string>();
      for (const f of forecasts) {
        // `month` actually holds a week-start date "YYYY-MM-DD" (see schema).
        const month = String(f?.month || "").trim();
        const label = String(f?.label || "").trim();
        const amountNum = parseFloat(String(f?.amount).replace(/[,$]/g, ""));
        if (!/^\d{4}-\d{2}-\d{2}$/.test(month)) {
          return res.status(400).json({ message: `Invalid week "${month}". Expected YYYY-MM-DD.` });
        }
        if (!label) {
          return res.status(400).json({ message: "Each forecast row needs a category name." });
        }
        if (!Number.isFinite(amountNum)) {
          return res.status(400).json({ message: `Invalid amount for ${label} (${month}).` });
        }
        if (amountNum === 0) continue;
        const key = `${month}::${label.toLowerCase()}`;
        if (seen.has(key)) {
          return res.status(400).json({ message: `Duplicate category "${label}" for ${month}.` });
        }
        seen.add(key);
        rows.push({ month, label, amount: String(amountNum), entityId: gridEntityId });
      }
      const saved = await storage.replaceMonthlyForecastScope(monthList, labelList, rows, gridEntityId);
      res.json(saved);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to save forecast grid" });
    }
  });

  app.delete("/api/monthly-forecasts", async (req, res) => {
    // Scope the clear to one entity (0 = default scope) unless explicitly "all".
    const raw = req.body?.entityId;
    if (raw === "all") {
      await storage.deleteAllMonthlyForecasts();
    } else {
      const ent = raw !== undefined && raw !== null ? parseInt(String(raw)) : 0;
      if (!Number.isInteger(ent) || ent < 0) {
        return res.status(400).json({ message: "Invalid entityId" });
      }
      await storage.deleteAllMonthlyForecasts(ent);
    }
    res.json({ message: "Monthly forecasts cleared" });
  });

  // Delete a single forecast line by its label — either everywhere, or only
  // for weeks within an optional [from, to] date range (YYYY-MM-DD week keys).
  app.delete("/api/monthly-forecasts/by-label", async (req, res) => {
    try {
      const { label, from, to, entityId } = req.body || {};
      if (!label || typeof label !== "string" || !label.trim()) {
        return res.status(400).json({ message: "label is required" });
      }
      const dateRe = /^\d{4}-\d{2}-\d{2}$/;
      if ((from && !dateRe.test(from)) || (to && !dateRe.test(to))) {
        return res.status(400).json({ message: "from/to must be YYYY-MM-DD" });
      }
      let entScope: number | undefined = undefined;
      if (entityId !== undefined && entityId !== null) {
        entScope = parseInt(String(entityId));
        if (!Number.isInteger(entScope) || entScope < 0) {
          return res.status(400).json({ message: "Invalid entityId" });
        }
      }
      const deleted = await storage.deleteMonthlyForecastsByLabel(label.trim(), from, to, entScope);
      res.json({ deleted });
    } catch (error) {
      console.error("Delete forecast by label error:", error);
      res.status(500).json({ message: "Failed to delete forecast rows" });
    }
  });

  // Expected Billings (feeds projected AR collections in the cash forecast)
  app.get("/api/expected-billings", async (_req, res) => {
    const items = await storage.getExpectedBillings();
    res.json(items);
  });

  app.post("/api/expected-billings", async (req, res) => {
    try {
      const month = String(req.body?.month || "").trim();
      const amountNum = parseFloat(String(req.body?.amount).replace(/[,$]/g, ""));
      if (!/^\d{4}-\d{2}$/.test(month)) {
        return res.status(400).json({ message: `Invalid month "${month}". Expected YYYY-MM.` });
      }
      if (!Number.isFinite(amountNum) || amountNum < 0) {
        return res.status(400).json({ message: "Amount must be a number of 0 or more." });
      }
      const billingEntityId = req.body?.entityId !== undefined ? parseInt(String(req.body.entityId)) : 0;
      if (!Number.isInteger(billingEntityId) || billingEntityId < 0 || !(await isValidEntityScope(billingEntityId))) {
        return res.status(400).json({ message: "Invalid entityId" });
      }
      const saved = await storage.upsertExpectedBilling(month, String(amountNum), billingEntityId);
      res.json(saved);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to save expected billing" });
    }
  });

  app.delete("/api/expected-billings/:id", async (req, res) => {
    const id = parseInt(req.params.id);
    if (!Number.isFinite(id)) return res.status(400).json({ message: "Invalid id" });
    await storage.deleteExpectedBilling(id);
    res.json({ message: "Expected billing deleted" });
  });

  // Collection curve: % of a month's billings collected N months later
  app.get("/api/collection-rates", async (_req, res) => {
    const items = await storage.getBillingCollectionRates();
    res.json(items);
  });

  app.put("/api/collection-rates", async (req, res) => {
    try {
      const { rates } = req.body;
      if (!Array.isArray(rates)) {
        return res.status(400).json({ message: "rates must be an array" });
      }
      const rows: { monthOffset: number; percent: string }[] = [];
      const seen = new Set<number>();
      let total = 0;
      for (const r of rates) {
        const monthOffset = parseInt(String(r?.monthOffset));
        const pct = parseFloat(String(r?.percent).replace(/[,%]/g, ""));
        if (!Number.isInteger(monthOffset) || monthOffset < 0 || monthOffset > 11) {
          return res.status(400).json({ message: "Month offset must be between 0 and 11." });
        }
        if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
          return res.status(400).json({ message: "Each percent must be between 0 and 100." });
        }
        if (seen.has(monthOffset)) {
          return res.status(400).json({ message: "Duplicate month offset." });
        }
        seen.add(monthOffset);
        total += pct;
        if (pct > 0) rows.push({ monthOffset, percent: String(pct) });
      }
      if (total > 100.001) {
        return res.status(400).json({ message: `Percentages add up to ${total.toFixed(1)}% — they can't exceed 100%.` });
      }
      const saved = await storage.replaceBillingCollectionRates(rows);
      res.json(saved);
    } catch (error: any) {
      res.status(500).json({ message: error.message || "Failed to save collection rates" });
    }
  });

  // Seed Data
  await seedDatabase();

  return httpServer;
}

async function seedDatabase() {
  const categories = await storage.getCategories();
  if (categories.length === 0) {
    const groceries = await storage.createCategory({ name: "Groceries" });
    const rent = await storage.createCategory({ name: "Rent" });
    const utilities = await storage.createCategory({ name: "Utilities" });
    const entertainment = await storage.createCategory({ name: "Entertainment" });
    
    // Seed Rules
    await storage.createRule({ keyword: "Whole Foods", categoryId: groceries.id });
    await storage.createRule({ keyword: "Netflix", categoryId: entertainment.id });

    // Seed Transactions
    await storage.createTransaction({ 
      date: new Date(), 
      amount: "-120.50", 
      description: "Whole Foods Market", 
      categoryId: groceries.id,
      type: "outflow"
    });
    await storage.createTransaction({ 
      date: new Date(), 
      amount: "-15.99", 
      description: "Netflix Subscription",
      type: "outflow"
    }); // Uncategorized, but rule exists
    await storage.createTransaction({ 
      date: new Date(), 
      amount: "-45.00", 
      description: "Unknown Vendor",
      type: "outflow"
    });
  }
}
