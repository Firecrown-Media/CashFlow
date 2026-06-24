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

export function useAuth() {
  const { data, isLoading } = useQuery<AuthUser | null>({
    queryKey: ["/api/auth/me"],
    queryFn: getQueryFn({ on401: "returnNull" }),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
  const user = data ?? null;
  const canAccess = (page: string) =>
    !!user && (user.role === "admin" || (user.pages ?? []).includes(page));
  return { user, isLoading, isAuthenticated: !!data, canAccess };
}
