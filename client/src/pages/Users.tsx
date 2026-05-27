import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { AllowedUser } from "@shared/schema";
import { Sidebar } from "@/components/Sidebar";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Loader2, Trash2, UserPlus, Users as UsersIcon } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

export default function Users() {
  const { toast } = useToast();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "limited">("admin");

  const { data: users, isLoading } = useQuery<AllowedUser[]>({
    queryKey: ["/api/allowed-users"],
  });

  const addMut = useMutation({
    mutationFn: async (input: { email: string; role: "admin" | "limited" }) => {
      const res = await apiRequest("POST", "/api/allowed-users", input);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/allowed-users"] });
      setEmail("");
      toast({ title: "Added", description: "User added to allow-list." });
    },
    onError: (e: any) => {
      toast({ title: "Could not add user", description: e?.message ?? "Error", variant: "destructive" });
    },
  });

  const delMut = useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/allowed-users/${id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/allowed-users"] });
      toast({ title: "Removed", description: "User removed from allow-list." });
    },
  });

  function onAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim()) return;
    addMut.mutate({ email: email.trim(), role });
  }

  return (
    <div className="min-h-screen bg-background">
      <Sidebar />
      <main className="ml-64 p-8">
        <div className="max-w-4xl mx-auto space-y-6">
          <div className="flex items-center gap-3">
            <UsersIcon className="w-7 h-7 text-primary" />
            <div>
              <h1 className="text-2xl font-bold tracking-tight">Allowed Users</h1>
              <p className="text-sm text-muted-foreground">Only the emails listed below can sign in with Google.</p>
            </div>
          </div>

          <Card>
            <CardHeader>
              <CardTitle>Add an email</CardTitle>
              <CardDescription>The user will be able to sign in next time they hit the login page.</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={onAdd} className="flex flex-col sm:flex-row gap-3">
                <Input
                  type="email"
                  placeholder="person@company.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="flex-1"
                  data-testid="input-allowed-email"
                  required
                />
                <Select value={role} onValueChange={(v) => setRole(v as "admin" | "limited")}>
                  <SelectTrigger className="w-[140px]" data-testid="select-allowed-role">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="admin">Admin</SelectItem>
                    <SelectItem value="limited">Limited</SelectItem>
                  </SelectContent>
                </Select>
                <Button type="submit" disabled={addMut.isPending} data-testid="button-add-allowed">
                  {addMut.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserPlus className="w-4 h-4 mr-2" />}
                  Add
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Allow-list</CardTitle>
            </CardHeader>
            <CardContent>
              {isLoading ? (
                <div className="flex justify-center py-8"><Loader2 className="w-5 h-5 animate-spin" /></div>
              ) : !users || users.length === 0 ? (
                <p className="text-sm text-muted-foreground text-center py-6">No allowed users yet.</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Email</TableHead>
                      <TableHead className="w-[120px]">Role</TableHead>
                      <TableHead className="w-[80px] text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {users.map((u) => (
                      <TableRow key={u.id} data-testid={`row-allowed-${u.id}`}>
                        <TableCell className="font-medium">{u.email}</TableCell>
                        <TableCell>
                          <Badge variant={u.role === "admin" ? "default" : "secondary"}>{u.role}</Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => delMut.mutate(u.id)}
                            disabled={delMut.isPending}
                            data-testid={`button-remove-allowed-${u.id}`}
                          >
                            <Trash2 className="w-4 h-4 text-destructive" />
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </div>
      </main>
    </div>
  );
}
