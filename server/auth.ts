import type { Express, Request, Response, NextFunction } from "express";
import passport from "passport";
import { Strategy as GoogleStrategy, type Profile } from "passport-google-oauth20";
import { storage } from "./storage";
import type { User } from "@shared/schema";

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
      res.redirect("/");
    });
  });

  app.get("/api/auth/me", (req, res) => {
    if (!req.isAuthenticated || !req.isAuthenticated()) {
      return res.status(401).json({ message: "Not authenticated" });
    }
    res.json(req.user);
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
