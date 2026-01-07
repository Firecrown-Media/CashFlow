import type { Express } from "express";
import type { Server } from "http";
import { storage } from "./storage";
import { api } from "@shared/routes";
import { z } from "zod";
import OpenAI from "openai";
import multer from "multer";
import Papa from "papaparse";
import { setupAuth, registerAuthRoutes } from "./replit_integrations/auth";

// Initialize OpenAI client - replit ai integration provides the key implicitly if set up, 
// but usually we need to pass the key or use the proxy. 
// With 'javascript_openai_ai_integrations' blueprint, standard OpenAI SDK works if env var is set.
// However, since we are in a blueprint environment, let's just assume we can use it if the user enabled it.
// We'll wrap it in try-catch to be safe.

export async function registerRoutes(
  httpServer: Server,
  app: Express
): Promise<Server> {
  // Set up authentication BEFORE other routes
  await setupAuth(app);
  registerAuthRoutes(app);

  // Set up multer for file uploads
  const upload = multer({ storage: multer.memoryStorage() });

  // Transactions
  app.get(api.transactions.list.path, async (req, res) => {
    const items = await storage.getTransactions();
    res.json(items);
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

      const csvContent = req.file.buffer.toString("utf-8");
      const parsed = Papa.parse(csvContent, { header: true, skipEmptyLines: true });

      if (!parsed.data || parsed.data.length === 0) {
        return res.status(400).json({ message: "CSV file is empty or invalid" });
      }

      // Get all categories for matching
      const allCategories = await storage.getCategories();
      const categoryMap = new Map(allCategories.map(c => [c.name.toLowerCase(), c.id]));

      let importedCount = 0;
      const errors: Array<{ row: number; description: string; reason: string }> = [];

      for (let rowIndex = 0; rowIndex < (parsed.data as Record<string, string>[]).length; rowIndex++) {
        const row = (parsed.data as Record<string, string>[])[rowIndex];
        
        try {
          // Parse CSV columns: date, amount, description, category (optional)
          const dateStr = row.date || row.Date || "";
          const amountStr = row.amount || row.Amount || "";
          const description = row.description || row.Description || "";
          const categoryStr = row.category || row.Category || "";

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

          await storage.createTransaction({
            date,
            amount: amountStr,
            description,
            categoryId,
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
    const item = await storage.createCategory(req.body);
    res.status(201).json(item);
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

  // Rules
  app.get(api.rules.list.path, async (req, res) => {
    const items = await storage.getRules();
    res.json(items);
  });

  app.post(api.rules.create.path, async (req, res) => {
    const item = await storage.createRule(req.body);
    res.status(201).json(item);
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
