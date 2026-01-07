import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import type { AllowedUser } from "@shared/schema";

export function useAllowedUsers() {
  return useQuery<AllowedUser[]>({
    queryKey: ["/api/allowed-users"],
    queryFn: async () => {
      const res = await fetch("/api/allowed-users");
      if (!res.ok) throw new Error("Failed to fetch allowed users");
      return res.json();
    },
  });
}

export function useAddAllowedUser() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async (email: string) => {
      const res = await fetch("/api/allowed-users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });

      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.message || "Failed to add user");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/allowed-users"] });
      toast({
        title: "Success",
        description: "User added to allowed list",
      });
    },
    onError: (error) => {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message,
      });
    }
  });
}

export function useRemoveAllowedUser() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async (id: number) => {
      const res = await fetch(`/api/allowed-users/${id}`, {
        method: "DELETE",
      });

      if (!res.ok) {
        throw new Error("Failed to remove user");
      }
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/allowed-users"] });
      toast({
        title: "Success",
        description: "User removed from allowed list",
      });
    },
    onError: (error) => {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message,
      });
    }
  });
}

export function useCheckAccess() {
  return useQuery<{ allowed: boolean; reason: string }>({
    queryKey: ["/api/check-access"],
    queryFn: async () => {
      const res = await fetch("/api/check-access", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to check access");
      return res.json();
    },
    retry: false,
  });
}
