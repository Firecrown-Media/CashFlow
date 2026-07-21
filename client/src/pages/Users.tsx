import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { AllowedUser, Role, LoginEvent } from "@shared/schema";
import { APP_PAGES } from "@shared/schema";
import { Sidebar } from "@/components/Sidebar";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Loader2, Trash2, UserPlus, Users as UsersIcon, ShieldCheck, Plus, Save, History } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

const PAGE_LABELS: Record<string, string> = Object.fromEntries(APP_PAGES.map((p) => [p.key, p.label]));

export default function Users() {
  const { toast } = useToast();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("");

  const { data: users, isLoading } = useQuery<AllowedUser[]>({
    queryKey: ["/api/allowed-users"],
  });
  const { data: roles } = useQuery<Role[]>({
    queryKey: ["/api/roles"],
  });

  const roleNames = (roles ?? []).map((r) => r.name);
  // Default new users to a non-admin role to avoid accidental over-privilege.
  const effectiveRole = role || roleNames.find((r) => r !== "admin") || roleNames[0] || "limited";

  const addMut = useMutation({
    mutationFn: async (input: { email: string; role: string }) => {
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

  const changeRoleMut = useMutation({
    mutationFn: async (input: { id: number; role: string }) => {
      const res = await apiRequest("PATCH", `/api/allowed-users/${input.id}`, { role: input.role });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/allowed-users"] });
      toast({ title: "Role updated", description: "The user's role was changed." });
    },
    onError: (e: any) => {
      toast({ title: "Could not change role", description: e?.message ?? "Error", variant: "destructive" });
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
    addMut.mutate({ email: email.trim(), role: effectiveRole });
  }

  return (
    <div className="min-h-screen bg-background">
      <Sidebar />
      <main className="ml-64 p-8">
        <div className="max-w-4xl mx-auto space-y-6">
          <div className="flex items-center gap-3">
            <UsersIcon className="w-7 h-7 text-primary" />
            <div>
              <h1 className="text-2xl font-bold tracking-tight">Users &amp; Roles</h1>
              <p className="text-sm text-muted-foreground">Control who can sign in and which pages each person can use.</p>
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
                <Select value={effectiveRole} onValueChange={setRole}>
                  <SelectTrigger className="w-[160px]" data-testid="select-allowed-role">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {roleNames.map((r) => (
                      <SelectItem key={r} value={r}>{r}</SelectItem>
                    ))}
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
              <CardDescription>Change a person's role to update what they can see.</CardDescription>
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
                      <TableHead className="w-[180px]">Role</TableHead>
                      <TableHead className="w-[80px] text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {users.map((u) => (
                      <TableRow key={u.id} data-testid={`row-allowed-${u.id}`}>
                        <TableCell className="font-medium">{u.email}</TableCell>
                        <TableCell>
                          <Select
                            value={u.role}
                            onValueChange={(v) => changeRoleMut.mutate({ id: u.id, role: v })}
                          >
                            <SelectTrigger className="w-[150px]" data-testid={`select-role-${u.id}`}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {/* Include the current role even if it's not in the roles list anymore */}
                              {Array.from(new Set([u.role, ...roleNames])).map((r) => (
                                <SelectItem key={r} value={r}>{r}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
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

          <RolesManager roles={roles ?? []} />

          <LoginHistory />
        </div>
      </main>
    </div>
  );
}

function RolesManager({ roles }: { roles: Role[] }) {
  const { toast } = useToast();
  const [newName, setNewName] = useState("");
  const [newPages, setNewPages] = useState<string[]>([]);

  const createMut = useMutation({
    mutationFn: async (input: { name: string; pages: string[] }) => {
      const res = await apiRequest("POST", "/api/roles", input);
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/roles"] });
      setNewName("");
      setNewPages([]);
      toast({ title: "Role created", description: "The new role is ready to assign." });
    },
    onError: (e: any) => {
      toast({ title: "Could not create role", description: e?.message ?? "Error", variant: "destructive" });
    },
  });

  function toggleNewPage(key: string, checked: boolean) {
    setNewPages((prev) => (checked ? [...prev, key] : prev.filter((p) => p !== key)));
  }

  function onCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    createMut.mutate({ name: newName.trim(), pages: newPages });
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-5 h-5 text-primary" />
          <CardTitle>Roles &amp; permissions</CardTitle>
        </div>
        <CardDescription>
          A role is a named set of pages. Assign a role to a user above to control what they can see. The
          <span className="font-medium"> admin</span> role always has full access.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {roles.map((r) => (
          <RoleRow key={r.id} role={r} />
        ))}

        <div className="border-t border-border pt-6">
          <p className="text-sm font-medium mb-3">Create a new role</p>
          <form onSubmit={onCreate} className="space-y-3">
            <Input
              placeholder="Role name (e.g. AP Team)"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="sm:max-w-xs"
              data-testid="input-new-role-name"
              required
            />
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {APP_PAGES.map((p) => (
                <label key={p.key} className="flex items-center gap-2 text-sm cursor-pointer">
                  <Checkbox
                    checked={newPages.includes(p.key)}
                    onCheckedChange={(c) => toggleNewPage(p.key, c === true)}
                    data-testid={`checkbox-new-${p.key}`}
                  />
                  {p.label}
                </label>
              ))}
            </div>
            <Button type="submit" disabled={createMut.isPending} data-testid="button-create-role">
              {createMut.isPending ? <Loader2 className="w-4 h-4 animate-spin mr-2" /> : <Plus className="w-4 h-4 mr-2" />}
              Create role
            </Button>
          </form>
        </div>
      </CardContent>
    </Card>
  );
}

function RoleRow({ role }: { role: Role }) {
  const { toast } = useToast();
  const isAdmin = role.name === "admin";
  const [pages, setPages] = useState<string[]>(role.pages ?? []);
  const dirty = JSON.stringify([...pages].sort()) !== JSON.stringify([...(role.pages ?? [])].sort());

  const saveMut = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("PATCH", `/api/roles/${role.id}`, { pages });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/roles"] });
      queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
      toast({ title: "Saved", description: `Updated the ${role.name} role.` });
    },
    onError: (e: any) => {
      toast({ title: "Could not save", description: e?.message ?? "Error", variant: "destructive" });
    },
  });

  const delMut = useMutation({
    mutationFn: async () => {
      await apiRequest("DELETE", `/api/roles/${role.id}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/roles"] });
      toast({ title: "Role deleted", description: `Removed the ${role.name} role.` });
    },
    onError: (e: any) => {
      toast({ title: "Could not delete", description: e?.message ?? "Error", variant: "destructive" });
    },
  });

  function toggle(key: string, checked: boolean) {
    setPages((prev) => (checked ? [...prev, key] : prev.filter((p) => p !== key)));
  }

  return (
    <div className="border border-border rounded-lg p-4" data-testid={`role-${role.id}`}>
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <span className="font-semibold">{role.name}</span>
          {role.isSystem && <Badge variant="secondary">built-in</Badge>}
        </div>
        <div className="flex items-center gap-2">
          {!isAdmin && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => saveMut.mutate()}
              disabled={!dirty || saveMut.isPending}
              data-testid={`button-save-role-${role.id}`}
            >
              {saveMut.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4 mr-1" />}
              Save
            </Button>
          )}
          {!role.isSystem && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => delMut.mutate()}
              disabled={delMut.isPending}
              data-testid={`button-delete-role-${role.id}`}
            >
              <Trash2 className="w-4 h-4 text-destructive" />
            </Button>
          )}
        </div>
      </div>
      {isAdmin ? (
        <p className="text-sm text-muted-foreground">Full access to every page. This role can't be changed.</p>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {APP_PAGES.map((p) => (
            <label key={p.key} className="flex items-center gap-2 text-sm cursor-pointer">
              <Checkbox
                checked={pages.includes(p.key)}
                onCheckedChange={(c) => toggle(p.key, c === true)}
                data-testid={`checkbox-${role.id}-${p.key}`}
              />
              {p.label}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

function LoginHistory() {
  const { data: events, isLoading } = useQuery<LoginEvent[]>({
    queryKey: ["/api/login-events"],
  });

  const fmtWhen = (d: string | Date) =>
    new Date(d).toLocaleString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <History className="w-5 h-5" /> Login History
        </CardTitle>
        <CardDescription>Who has signed in and when (most recent first, last 200 sign-ins).</CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex justify-center py-8"><Loader2 className="w-5 h-5 animate-spin" /></div>
        ) : !events || events.length === 0 ? (
          <p className="text-sm text-muted-foreground text-center py-6" data-testid="text-no-logins">
            No sign-ins recorded yet. Logins are tracked from now on.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Name</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>IP Address</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {events.map((e) => (
                <TableRow key={e.id} data-testid={`row-login-${e.id}`}>
                  <TableCell className="whitespace-nowrap text-muted-foreground">{fmtWhen(e.loggedInAt)}</TableCell>
                  <TableCell className="font-medium">{e.name || "—"}</TableCell>
                  <TableCell>{e.email}</TableCell>
                  <TableCell className="text-muted-foreground">{e.ip || "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
