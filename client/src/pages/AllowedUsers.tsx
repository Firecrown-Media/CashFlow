import { useState } from "react";
import { Sidebar } from "@/components/Sidebar";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAllowedUsers, useAddAllowedUser, useRemoveAllowedUser } from "@/hooks/use-allowed-users";
import { useToast } from "@/hooks/use-toast";
import { Loader2, Trash2, UserPlus, Shield, Copy, Check } from "lucide-react";

export default function AllowedUsers() {
  const { data: users, isLoading } = useAllowedUsers();
  const { mutate: addUser, isPending: isAdding } = useAddAllowedUser();
  const { mutate: removeUser, isPending: isRemoving } = useRemoveAllowedUser();
  const [email, setEmail] = useState("");
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const { toast } = useToast();

  const appUrl = window.location.origin;

  const copyLoginInfo = (userEmail: string, userId: number) => {
    const loginInfo = `You've been invited to CashTrack!\n\nLogin URL: ${appUrl}\nYour email: ${userEmail}\n\nClick the link above and sign in with your Replit account using this email address.`;
    navigator.clipboard.writeText(loginInfo);
    setCopiedId(userId);
    toast({ title: "Copied to clipboard", description: "Login information copied. You can now share it with the user." });
    setTimeout(() => setCopiedId(null), 2000);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (email.trim()) {
      addUser(email.trim(), {
        onSuccess: () => setEmail("")
      });
    }
  };

  return (
    <div className="flex min-h-screen bg-background font-sans">
      <Sidebar />
      <main className="flex-1 ml-64 p-8 max-w-5xl">
        <div className="mb-8">
          <h2 className="text-3xl font-bold tracking-tight flex items-center gap-3">
            <Shield className="w-8 h-8" />
            Allowed Users
          </h2>
          <p className="text-muted-foreground mt-1">
            Manage who can access this application. Only users with their email on this list can log in.
          </p>
        </div>

        <div className="grid gap-8 md:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>Add User</CardTitle>
              <CardDescription>Enter an email address to grant access.</CardDescription>
            </CardHeader>
            <CardContent>
              <form onSubmit={handleSubmit} className="space-y-4">
                <Input
                  type="email"
                  placeholder="user@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  data-testid="input-allowed-email"
                />
                <Button type="submit" disabled={isAdding || !email.trim()} className="w-full">
                  {isAdding ? (
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                  ) : (
                    <UserPlus className="w-4 h-4 mr-2" />
                  )}
                  Add User
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Allowed Users</CardTitle>
              <CardDescription>
                {isLoading ? "Loading..." : `${users?.length || 0} users have access`}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {isLoading ? (
                <div className="flex justify-center py-8">
                  <Loader2 className="animate-spin text-muted-foreground" />
                </div>
              ) : (
                <div className="space-y-2">
                  {users?.map((user) => (
                    <div 
                      key={user.id} 
                      className="flex items-center justify-between gap-3 p-3 rounded-lg border border-border bg-secondary/20"
                    >
                      <span className="text-sm font-medium truncate">{user.email}</span>
                      <div className="flex items-center gap-1">
                        <Button 
                          size="icon" 
                          variant="ghost" 
                          onClick={() => copyLoginInfo(user.email, user.id)}
                          data-testid={`button-copy-login-${user.id}`}
                          title="Copy login information"
                        >
                          {copiedId === user.id ? (
                            <Check className="w-4 h-4 text-green-600" />
                          ) : (
                            <Copy className="w-4 h-4" />
                          )}
                        </Button>
                        <Button 
                          size="icon" 
                          variant="ghost" 
                          onClick={() => removeUser(user.id)}
                          disabled={isRemoving}
                          data-testid={`button-remove-user-${user.id}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </div>
                    </div>
                  ))}
                  {users?.length === 0 && (
                    <div className="text-center py-8 text-muted-foreground text-sm">
                      No users added yet. The app is currently open to anyone who can log in.
                      <br />
                      Add an email to restrict access.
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
                <Shield className="w-5 h-5 text-primary" />
              </div>
              <div>
                <h4 className="font-medium">How it works</h4>
                <p className="text-sm text-muted-foreground mt-1">
                  When no users are in the list, anyone can access the app after logging in.
                  Once you add at least one email, only those emails will be able to access the app.
                  Users not on the list will see an "Access Denied" message after logging in.
                </p>
              </div>
            </div>
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
