import { z } from "zod";
import { insertCategorySchema, insertTransactionSchema, insertRuleSchema, transactions, categories, rules } from "./schema";

export const errorSchemas = {
  validation: z.object({
    message: z.string(),
    field: z.string().optional(),
  }),
  notFound: z.object({
    message: z.string(),
  }),
  internal: z.object({
    message: z.string(),
  }),
};

export const api = {
  transactions: {
    list: {
      method: "GET" as const,
      path: "/api/transactions",
      responses: {
        200: z.array(z.custom<typeof transactions.$inferSelect>()),
      },
    },
    create: {
      method: "POST" as const,
      path: "/api/transactions",
      input: insertTransactionSchema,
      responses: {
        201: z.custom<typeof transactions.$inferSelect>(),
        400: errorSchemas.validation,
      },
    },
    update: {
      method: "PATCH" as const,
      path: "/api/transactions/:id",
      input: z.object({ categoryId: z.number() }),
      responses: {
        200: z.custom<typeof transactions.$inferSelect>(),
        404: errorSchemas.notFound,
      },
    },
    batchUpdate: {
      method: "PATCH" as const,
      path: "/api/transactions/batch/update",
      input: z.object({ ids: z.array(z.number()), categoryId: z.number() }),
      responses: {
        200: z.object({ message: z.string(), updatedCount: z.number() }),
      },
    },
    batchDelete: {
      method: "DELETE" as const,
      path: "/api/transactions/batch/delete",
      input: z.object({ ids: z.array(z.number()) }),
      responses: {
        200: z.object({ message: z.string(), deletedCount: z.number() }),
      },
    },
    uploadCsv: {
      method: "POST" as const,
      path: "/api/transactions/upload-csv",
      responses: {
        200: z.object({ 
          message: z.string(), 
          importedCount: z.number(), 
          skippedCount: z.number(),
          errors: z.array(z.object({
            row: z.number(),
            description: z.string(),
            reason: z.string(),
          })).optional(),
        }),
        400: z.object({ message: z.string(), error: z.string().optional() }),
      },
    },
    autoCode: {
      method: "POST" as const,
      path: "/api/transactions/auto-code",
      responses: {
        200: z.object({ message: z.string(), processedCount: z.number() }),
      },
    },
  },
  categories: {
    list: {
      method: "GET" as const,
      path: "/api/categories",
      responses: {
        200: z.array(z.custom<typeof categories.$inferSelect>()),
      },
    },
    create: {
      method: "POST" as const,
      path: "/api/categories",
      input: insertCategorySchema,
      responses: {
        201: z.custom<typeof categories.$inferSelect>(),
        400: errorSchemas.validation,
      },
    },
    update: {
      method: "PATCH" as const,
      path: "/api/categories/:id",
      input: z.object({ name: z.string().min(1) }),
      responses: {
        200: z.custom<typeof categories.$inferSelect>(),
        404: errorSchemas.notFound,
      },
    },
    delete: {
      method: "DELETE" as const,
      path: "/api/categories/:id",
      responses: {
        200: z.object({ message: z.string() }),
        404: errorSchemas.notFound,
      },
    },
  },
  rules: {
    list: {
      method: "GET" as const,
      path: "/api/rules",
      responses: {
        200: z.array(z.custom<typeof rules.$inferSelect>()),
      },
    },
    create: {
      method: "POST" as const,
      path: "/api/rules",
      input: insertRuleSchema,
      responses: {
        201: z.custom<typeof rules.$inferSelect>(),
        400: errorSchemas.validation,
      },
    },
  },
};

export function buildUrl(path: string, params?: Record<string, string | number>): string {
  let url = path;
  if (params) {
    Object.entries(params).forEach(([key, value]) => {
      if (url.includes(`:${key}`)) {
        url = url.replace(`:${key}`, String(value));
      }
    });
  }
  return url;
}
