import type { Express, Request, Response, NextFunction } from "express";
import passport from "passport";
import { Strategy as GoogleStrategy, type Profile } from "passport-google-oauth20";
import { storage } from "./storage";
import type { User } from "@shared/schema";
import { APP_PAGE_KEYS } from "@shared/schema";

declare global {
  namespace Express {
    interface User {
      id: string;
      email: string;
      firstName: string | null;
      lastName: string | null;
      picture: string | null;
      role: string;
    }
  }
}

function getCallbackUrl(req: Request): string {
  const proto = (req.headers["x-forwarded-proto"] as string)?.split(",")[0] || req.protocol;
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  return `${proto}://${host}/api/auth/google/callback`;
}

export function setupGoogleAuth(app: Express) {
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    console.warn("[auth] GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET missing — Google SSO disabled");
    return;
  }

  passport.serializeUser((user: any, done) => done(null, user.id));
  passport.deserializeUser(async (id: string, done) => {
    try {
      const user = await storage.getUserById(id);
      if (!user) return done(null, false);
      done(null, {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        picture: (user as any).picture ?? null,
        role: user.role,
      });
    } catch (e) {
      done(e as any);
    }
  });

  // Strategy uses a placeholder callbackURL; the route below sets it dynamically per-request
  passport.use(
    new GoogleStrategy(
      {
        clientID: process.env.GOOGLE_CLIENT_ID,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        callbackURL: "/api/auth/google/callback",
        passReqToCallback: true,
      },
      async (
        _req: Request,
        _accessToken: string,
        _refreshToken: string,
        profile: Profile,
        done
      ) => {
        try {
          const email = profile.emails?.[0]?.value?.toLowerCase();
          if (!email) return done(null, false, { message: "No email on Google profile" });

          // One-time bootstrap: ONLY when both allow-list and users tables are empty.
          // After any user has ever signed in, the allow-list governs access.
          const existingAllowed = await storage.getAllowedUsers();
          const existingUsers = await storage.getUsers();
          if (existingAllowed.length === 0 && existingUsers.length === 0) {
            await storage.addAllowedUser({ email, role: "admin" });
          } else {
            const allowed = await storage.isEmailAllowed(email);
            if (!allowed) {
              return done(null, false, { message: "not-allowed" });
            }
          }

          const user = await storage.upsertGoogleUser({
            googleId: profile.id,
            email,
            firstName: profile.name?.givenName ?? null,
            lastName: profile.name?.familyName ?? null,
            picture: profile.photos?.[0]?.value ?? null,
          });
          done(null, {
            id: user.id,
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
            picture: (user as any).picture ?? null,
            role: user.role,
          });
        } catch (e) {
          done(e as any);
        }
      }
    )
  );

  app.use(passport.initialize());
  app.use(passport.session());

  // Preview/development bypass: in the Replit preview (NODE_ENV !== production)
  // skip Google login so the app is usable without signing in. This runs after
  // passport sets up req.isAuthenticated, so it overrides it. Deployed
  // production (NODE_ENV=production) still requires real Google SSO.
  if (process.env.NODE_ENV !== "production") {
    app.use((req, _res, next) => {
      if (!req.user) {
        (req as any).user = {
          id: "dev-preview",
          email: "preview@local.dev",
          firstName: "Preview",
          lastName: "User",
          picture: null,
          role: "admin",
        };
      }
      req.isAuthenticated = (() => true) as any;
      next();
    });
  }

  app.get("/api/auth/google", (req, res, next) => {
    const cb = getCallbackUrl(req);
    passport.authenticate("google", {
      scope: ["profile", "email"],
      callbackURL: cb,
    } as any)(req, res, next);
  });

  app.get("/api/auth/google/callback", (req, res, next) => {
    const cb = getCallbackUrl(req);
    passport.authenticate("google", {
      callbackURL: cb,
      failureRedirect: "/login?error=not-allowed",
    } as any)(req, res, (err: any) => {
      if (err) return next(err);
      // Audit trail: record the successful sign-in (best-effort, never blocks login)
      const u = req.user as any;
      if (u?.email) {
        const name = [u.firstName, u.lastName].filter(Boolean).join(" ") || null;
        const ip = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.ip || null;
        storage
          .recordLoginEvent({ email: u.email, name, ip, userAgent: req.headers["user-agent"] || null })
          .catch((e) => console.error("Failed to record login event:", e));
      }
      res.redirect("/");
    });
  });

  app.get("/api/auth/me", async (req, res) => {
    if (!req.isAuthenticated || !req.isAuthenticated()) {
      return res.status(401).json({ message: "Not authenticated" });
    }
    const user = req.user as any;
    const pages = await getPagesForRole(user.role);
    res.json({ ...user, pages });
  });

  app.post("/api/auth/logout", (req, res, next) => {
    req.logout((err) => {
      if (err) return next(err);
      req.session.destroy(() => {
        res.clearCookie("connect.sid");
        res.json({ ok: true });
      });
    });
  });
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (req.isAuthenticated && req.isAuthenticated()) return next();
  res.status(401).json({ message: "Not authenticated" });
}

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.isAuthenticated || !req.isAuthenticated()) {
    return res.status(401).json({ message: "Not authenticated" });
  }
  if ((req.user as any)?.role !== "admin") {
    return res.status(403).json({ message: "Admin only" });
  }
  next();
}

// Resolve which pages a role can access. "admin" is the built-in super-role.
export async function getPagesForRole(role: string): Promise<string[]> {
  if (role === "admin") return [...APP_PAGE_KEYS];
  const r = await storage.getRoleByName(role);
  return r?.pages ?? [];
}

// Maps an API path (relative to the /api mount) to the page(s) that use it.
// Access is granted if the user's role includes ANY of the listed pages.
// Paths not listed here are reference/shared data and stay open to any
// authenticated user. GET requests to reference data (categories, subsidiaries)
// are always allowed so dropdowns on permitted pages never break.
const PATH_PAGE_MAP: { prefix: string; pages: string[]; method?: string }[] = [
  { prefix: "/transactions", pages: ["dashboard", "analytics"] },
  // More specific entries first: /bank-balances (per-entity list) before /bank-balance.
  { prefix: "/bank-balances", method: "GET", pages: ["dashboard", "forecast", "must-pay-forecast"] },
  { prefix: "/bank-balances", pages: ["dashboard", "forecast"] },
  { prefix: "/bank-balance", method: "GET", pages: ["dashboard", "forecast", "must-pay-forecast"] },
  { prefix: "/bank-balance", pages: ["dashboard", "forecast"] },
  // Entities (per-entity cash tracking): readable wherever cash data shows,
  // manageable from the Cash Forecast page.
  { prefix: "/entities", method: "GET", pages: ["dashboard", "forecast", "must-pay-forecast", "ap-aging", "ar-aging", "ap-priority", "available-credit"] },
  { prefix: "/entities", pages: ["forecast"] },
  { prefix: "/ar-customer-entities", method: "GET", pages: ["forecast", "ar-aging", "must-pay-forecast"] },
  { prefix: "/ar-customer-entities", pages: ["forecast"] },
  { prefix: "/ar-pub-entities", method: "GET", pages: ["forecast", "ar-aging", "must-pay-forecast"] },
  { prefix: "/ar-pub-entities", pages: ["forecast"] },
  { prefix: "/credit-cards", method: "GET", pages: ["forecast", "must-pay-forecast", "available-credit"] },
  { prefix: "/credit-cards", pages: ["forecast", "available-credit"] },
  { prefix: "/credit-card-payments", method: "GET", pages: ["forecast", "must-pay-forecast", "available-credit"] },
  { prefix: "/credit-card-payments", pages: ["forecast", "available-credit"] },
  { prefix: "/categories", pages: ["categories"] },
  { prefix: "/rules", pages: ["rules"] },
  { prefix: "/subsidiaries", pages: ["subsidiaries"] },
  { prefix: "/forecasts", pages: ["forecast"] },
  // AP Aging is a read-only page: the dedicated reader role (ap-aging) may GET the
  // list, but importing/editing AP data stays restricted to the Cash Forecast page.
  // More specific entries must come first since the first matching entry wins.
  { prefix: "/ap-aging", method: "GET", pages: ["forecast", "ap-priority", "ap-aging", "motion-museum", "must-pay-forecast", "available-credit"] },
  { prefix: "/ap-aging", pages: ["forecast", "ap-priority"] },
  { prefix: "/ap-installments", method: "GET", pages: ["forecast", "motion-museum", "must-pay-forecast"] },
  { prefix: "/ap-installments", pages: ["forecast"] },
  { prefix: "/ap-paid", method: "GET", pages: ["forecast", "motion-museum", "must-pay-forecast", "available-credit"] },
  { prefix: "/ap-paid", pages: ["forecast"] },
  { prefix: "/ap-partial", method: "GET", pages: ["forecast", "ap-aging", "motion-museum", "must-pay-forecast", "available-credit"] },
  { prefix: "/ap-partial", pages: ["forecast"] },
  { prefix: "/ap-must-pay", method: "GET", pages: ["forecast", "must-pay-forecast"] },
  { prefix: "/ap-must-pay", pages: ["forecast"] },
  { prefix: "/must-pay-labels", method: "GET", pages: ["forecast", "must-pay-forecast"] },
  { prefix: "/must-pay-labels", pages: ["forecast"] },
  { prefix: "/must-pay-categories", method: "GET", pages: ["forecast", "must-pay-forecast"] },
  { prefix: "/must-pay-categories", pages: ["forecast"] },
  // The Must-Pay Forecast page edits its own default/per-week inflow amounts,
  // so a must-pay-forecast role may read AND write these two.
  { prefix: "/must-pay-settings", pages: ["forecast", "must-pay-forecast"] },
  { prefix: "/must-pay-week-inflows", pages: ["forecast", "must-pay-forecast"] },
  // Motion Museum line of credit is managed on the Motion Museum page itself,
  // so that role may read AND write; Cash Forecast users may too.
  { prefix: "/mm-loc-settings", pages: ["motion-museum", "forecast"] },
  { prefix: "/mm-loc-draws", pages: ["motion-museum", "forecast"] },
  // General lines of credit are managed on the Available Credit page; the Cash
  // Forecast page needs read access to compute liquidity including credit.
  // motion-museum keeps read access: its page shows a read-only summary of the
  // migrated Motion Museum facility.
  { prefix: "/lines-of-credit", method: "GET", pages: ["available-credit", "forecast", "must-pay-forecast", "motion-museum"] },
  { prefix: "/lines-of-credit", pages: ["available-credit", "forecast"] },
  { prefix: "/loc-entries", method: "GET", pages: ["available-credit", "forecast", "must-pay-forecast", "motion-museum"] },
  { prefix: "/loc-entries", pages: ["available-credit", "forecast"] },
  { prefix: "/ap-vendor-priorities", pages: ["ap-priority"] },
  // AR Aging is a read-only page: the dedicated reader role (ar-aging) may GET the
  // list, but importing/clearing AR data stays restricted to the Cash Forecast page.
  // More specific entries must come first since the first matching entry wins.
  { prefix: "/ar-aging/import", pages: ["forecast"] },
  { prefix: "/ar-aging", method: "GET", pages: ["forecast", "ar-aging"] },
  { prefix: "/ar-aging", pages: ["forecast"] },
  // Marking customers uncollectable is an AR-management action, so AR Aging
  // readers may use it as well as Cash Forecast users.
  { prefix: "/ar-uncollectable", pages: ["forecast", "ar-aging"] },
  { prefix: "/ar-customer-history", pages: ["forecast"] },
  { prefix: "/manual-outflows", method: "GET", pages: ["forecast", "must-pay-forecast"] },
  { prefix: "/manual-outflows", pages: ["forecast"] },
  { prefix: "/monthly-forecasts", method: "GET", pages: ["forecast", "must-pay-forecast"] },
  { prefix: "/monthly-forecasts", pages: ["forecast"] },
  { prefix: "/expected-billings", pages: ["forecast"] },
  { prefix: "/collection-rates", pages: ["forecast"] },
  { prefix: "/weekly-forecasts", pages: ["analytics"] },
  { prefix: "/monthly-cash-balances", pages: ["analytics"] },
  { prefix: "/pnl-entries", pages: ["analytics", "forecast"] },
  { prefix: "/pnl-mappings", pages: ["analytics", "forecast"] },
  { prefix: "/pnl-import", pages: ["analytics", "forecast"] },
];

const REFERENCE_GET_PREFIXES = ["/categories", "/subsidiaries"];

export async function requirePageAccess(req: Request, res: Response, next: NextFunction) {
  const user = req.user as any;
  if (!user) return res.status(401).json({ message: "Not authenticated" });
  if (user.role === "admin") return next();

  // Reference data reads are always allowed (used in dropdowns across pages).
  if (req.method === "GET" && REFERENCE_GET_PREFIXES.some((p) => req.path.startsWith(p))) {
    return next();
  }

  const entry = PATH_PAGE_MAP.find(
    (e) => req.path.startsWith(e.prefix) && (!e.method || e.method === req.method),
  );
  if (!entry) return next(); // unmapped endpoint -> open to authenticated users

  const pages = await getPagesForRole(user.role);
  if (entry.pages.some((p) => pages.includes(p))) return next();
  return res.status(403).json({ message: "You don't have access to this feature" });
}
