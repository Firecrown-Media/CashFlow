import { useState } from "react";
import { Sidebar } from "@/components/Sidebar";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useQuery, useMutation } from "@tanstack/react-query";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { api } from "@shared/routes";
import { Loader2, Trash2, Plus, Building2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import type { Subsidiary } from "@shared/schema";

export default function Subsidiaries() {
  const { toast } = useToast();
  const { data: subsidiaries, isLoading } = useQuery<Subsidiary[]>({
    queryKey: ["/api/subsidiaries"],
  });

  const addMutation = useMutation({
    mutationFn: async (name: string) => {
      return apiRequest("POST", "/api/subsidiaries", { name });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/subsidiaries"] });
      toast({ title: "Subsidiary added" });
    },
    onError: (error: any) => {
      toast({
        title: "Error",
        description: error.message || "Failed to add subsidiary",
        variant: "destructive",
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => {
      return apiRequest("DELETE", `/api/subsidiaries/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/subsidiaries"] });
      queryClient.invalidateQueries({ queryKey: [api.transactions.list.path] });
      toast({ title: "Subsidiary deleted" });
    },
    onError: () => {
      toast({
        title: "Error",
        description: "Failed to delete subsidiary",
        variant: "destructive",
      });
    },
  });

  const [name, setName] = useState("");

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim()) {
      addMutation.mutate(name.trim(), {
        onSuccess: () => setName(""),
      });
    }
  };

  return (
    <div className="flex min-h-screen bg-background font-sans">
      <Sidebar />
      <main className="flex-1 ml-64 p-8 max-w-5xl">
        <div className="mb-8">
          <h2 className="text-3xl font-bold tracking-tight flex items-center gap-3">
            <Building2 className="w-8 h-8" />
            Subsidiaries
          </h2>
          <p className="text-muted-foreground mt-1">
            Manage your subsidiaries. Transactions can be assigned to subsidiaries for better organization.
          </p>
        </div>

        <div className="grid gap-8 md:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Add Subsidiary</CardTitle>
              <CardDescription>Create a new subsidiary to assign to transactions.</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSubmit} className="space-y-4">
                <Input
                  type="text"
                  placeholder="Subsidiary name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  data-testid="input-subsidiary-name"
                />
                <Button type="submit" disabled={addMutation.isPending || !name.trim()} className="w-full">
                  {addMutation.isPending ? (
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  ) : (
                    <Plus className="w-4 h-4 mr-2" />
                  )}
                  Add Subsidiary
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Subsidiaries</CardTitle>
              <CardDescription>
                {isLoading ? "Loading..." : `${subsidiaries?.length || 0} subsidiaries`}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {isLoading ? (
                <div className="flex justify-center py-8">
                  <Loader2 className="animate-spin text-muted-foreground" />
                </div>
              ) : (
                <div className="space-y-2">
                  {subsidiaries?.map((subsidiary) => (
                    <div
                      key={subsidiary.id}
                      className="flex items-center justify-between gap-3 p-3 rounded-lg border border-border bg-secondary/20"
                    >
                      <span className="text-sm font-medium truncate">{subsidiary.name}</span>
                      <Button
                        size="icon"
                        variant="ghost"
                        onClick={() => deleteMutation.mutate(subsidiary.id)}
                        disabled={deleteMutation.isPending}
                        data-testid={`button-delete-subsidiary-${subsidiary.id}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </Button>
                    </div>
                  ))}
                  {subsidiaries?.length === 0 && (
                    <div className="text-center py-8 text-muted-foreground text-sm">
                      No subsidiaries added yet.
                      <br />
                      Add a subsidiary to assign transactions to different business units.
                    </div>
                  )}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        <Card className="mt-8">
          <CardContent className="pt-6">
            <div className="flex items-start gap-4">
              <div className="p-2 bg-primary/10 rounded-lg">
                <Building2 className="w-5 h-5 text-primary" />
              </div>
              <div>
                <h4 className="font-medium">How it works</h4>
                <p className="text-sm text-muted-foreground mt-1">
                  Create subsidiaries to categorize transactions by business unit or entity.
                  You can assign a subsidiary to transactions on the Dashboard.
                  Deleting a subsidiary will remove it from all associated transactions.
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
