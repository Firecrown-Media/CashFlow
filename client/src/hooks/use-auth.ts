import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";

interface AuthUser {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  role: string;
}

async function fetchUser(): Promise<AuthUser | null> {
  const response = await fetch("/api/auth/user", {
    credentials: "include",
  });

  if (response.status === 401) {
    return null;
  }

  if (!response.ok) {
    throw new Error(`${response.status}: ${response.statusText}`);
  }

  return response.json();
}

async function login(credentials: { email: string; password: string }): Promise<AuthUser> {
  console.log("[AUTH] Login attempt starting for:", credentials.email);
  console.log("[AUTH] Request URL:", window.location.origin + "/api/auth/login");
  
  try {
    const response = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(credentials),
    });

    console.log("[AUTH] Response status:", response.status);
    
    if (!response.ok) {
      const error = await response.json();
      console.log("[AUTH] Login failed:", error);
      throw new Error(error.message || "Login failed");
    }

    const user = await response.json();
    console.log("[AUTH] Login success:", user);
    return user;
  } catch (err) {
    console.error("[AUTH] Login error:", err);
    throw err;
  }
}

async function logout(): Promise<void> {
  await fetch("/api/auth/logout", {
    method: "POST",
    credentials: "include",
  });
}

async function checkSetupRequired(): Promise<{ setupRequired: boolean }> {
  const response = await fetch("/api/auth/setup-required");
  return response.json();
}

async function setupAdmin(data: { email: string; password: string; firstName?: string; lastName?: string }): Promise<AuthUser> {
  const response = await fetch("/api/auth/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(data),
  });

  if (!response.ok) {
    const error = await response.json();
    throw new Error(error.message || "Setup failed");
  }

  return response.json();
}

export function useAuth() {
  const queryClient = useQueryClient();
  const { data: user, isLoading, isFetching, status } = useQuery<AuthUser | null>({
    queryKey: ["/api/auth/user"],
    queryFn: fetchUser,
    retry: false,
    staleTime: 1000 * 60 * 5, // 5 minutes
  });

  // Consider loading if we haven't completed the first fetch yet
  const isAuthLoading = isLoading || (status === "pending" && isFetching);

  const loginMutation = useMutation({
    mutationFn: login,
    onSuccess: (data) => {
      queryClient.setQueryData(["/api/auth/user"], data);
    },
  });

  const logoutMutation = useMutation({
    mutationFn: logout,
    onSuccess: () => {
      queryClient.setQueryData(["/api/auth/user"], null);
      queryClient.clear();
    },
  });

  return {
    user,
    isLoading: isAuthLoading,
    isAuthenticated: !!user,
    isAdmin: user?.role === "admin",
    login: loginMutation.mutateAsync,
    loginError: loginMutation.error,
    isLoggingIn: loginMutation.isPending,
    logout: logoutMutation.mutate,
    isLoggingOut: logoutMutation.isPending,
  };
}

export function useSetupRequired() {
  return useQuery({
    queryKey: ["/api/auth/setup-required"],
    queryFn: checkSetupRequired,
  });
}

export function useSetupAdmin() {
  const queryClient = useQueryClient();
  
  return useMutation({
    mutationFn: setupAdmin,
    onSuccess: (data) => {
      queryClient.setQueryData(["/api/auth/user"], data);
      queryClient.invalidateQueries({ queryKey: ["/api/auth/setup-required"] });
    },
  });
}
