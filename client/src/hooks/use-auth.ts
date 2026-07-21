import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { getQueryFn } from "@/lib/queryClient";

export type AuthUser = {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  picture: string | null;
  role: string;
  pages: string[];
};

type Role = { id: number; name: string; pages: string[]; isSystem: boolean };

// Admin-only "preview as role" — stored in localStorage so it survives
// refreshes; a custom event keeps every useAuth() consumer in sync.
const PREVIEW_KEY = "cashtrack-preview-role";
const PREVIEW_EVENT = "cashtrack-preview-role-changed";

function getStoredPreviewRole(): string | null {
  try {
    return localStorage.getItem(PREVIEW_KEY);
  } catch {
    return null;
  }
}

function subscribePreview(cb: () => void) {
  window.addEventListener(PREVIEW_EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(PREVIEW_EVENT, cb);
    window.removeEventListener("storage", cb);
  };
}

export function setPreviewRole(roleName: string | null) {
  try {
    if (roleName) localStorage.setItem(PREVIEW_KEY, roleName);
    else localStorage.removeItem(PREVIEW_KEY);
  } catch {}
  window.dispatchEvent(new Event(PREVIEW_EVENT));
}

export function useAuth() {
  const { data, isLoading } = useQuery<AuthUser | null>({
    queryKey: ["/api/auth/me"],
    queryFn: getQueryFn({ on401: "returnNull" }),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  const user = data ?? null;
  const isAdmin = user?.role === "admin";

  const storedPreview = useSyncExternalStore(subscribePreview, getStoredPreviewRole, () => null);

  // Roles list (admin-only endpoint) so previewing knows each role's pages.
  const { data: roles = [] } = useQuery<Role[]>({
    queryKey: ["/api/roles"],
    enabled: isAdmin,
    staleTime: 5 * 60 * 1000,
  });

  // Preview is only honored for admins, and only for roles that exist.
  const previewRole =
    isAdmin && storedPreview && storedPreview !== "admin" && roles.some((r) => r.name === storedPreview)
      ? storedPreview
      : null;

  const canAccess = (page: string) => {
    if (!user) return false;
    if (previewRole) {
      const role = roles.find((r) => r.name === previewRole);
      return !!role && role.pages.includes(page);
    }
    return user.role === "admin" || (user.pages ?? []).includes(page);
  };

  return { user, isLoading, isAuthenticated: !!data, canAccess, isAdmin, previewRole, roles };
}
