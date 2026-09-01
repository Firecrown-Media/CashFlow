import { Link, useLocation } from "wouter";
import { LayoutDashboard, Tags, GitBranch, Wallet, BarChart3, Building2, TrendingUp, Users, LogOut, Flag, Receipt, ReceiptText, Landmark, ShieldAlert, Eye, EyeOff, CreditCard } from "lucide-react";
import { useAuth, setPreviewRole } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiRequest, queryClient } from "@/lib/queryClient";

export function Sidebar() {
  const [location] = useLocation();
  const { user, canAccess, isAdmin, previewRole, roles } = useAuth();

  const allLinks = [
    { href: "/", label: "Dashboard", icon: LayoutDashboard, page: "dashboard" },
    { href: "/analytics", label: "Analytics", icon: BarChart3, page: "analytics" },
    { href: "/forecast", label: "Cash Forecast", icon: TrendingUp, page: "forecast" },
    { href: "/available-credit", label: "Available Credit", icon: CreditCard, page: "available-credit" },
    { href: "/must-pay-forecast", label: "Must-Pay Forecast", icon: ShieldAlert, page: "must-pay-forecast", altPage: "forecast" },
    { href: "/ar-aging", label: "AR Aging", icon: Receipt, page: "ar-aging" },
    { href: "/ap-aging", label: "AP Aging", icon: ReceiptText, page: "ap-aging" },
    { href: "/ap-priority", label: "AP Priority", icon: Flag, page: "ap-priority" },
    { href: "/motion-museum", label: "Motion Museum", icon: Landmark, page: "motion-museum" },
    { href: "/categories", label: "Categories", icon: Tags, page: "categories" },
    { href: "/rules", label: "Rules engine", icon: GitBranch, page: "rules" },
    { href: "/subsidiaries", label: "Subsidiaries", icon: Building2, page: "subsidiaries" },
    { href: "/users", label: "Users & Roles", icon: Users, page: "users" },
  ];
  const links = allLinks.filter((l: any) => canAccess(l.page) || (l.altPage && canAccess(l.altPage)));

  async function logout() {
    setPreviewRole(null);
    await apiRequest("POST", "/api/auth/logout");
    queryClient.clear();
    window.location.href = "/login";
  }

  const initials = ((user?.firstName?.[0] ?? "") + (user?.lastName?.[0] ?? "")).toUpperCase() || (user?.email?.[0]?.toUpperCase() ?? "?");

  return (
    <div className="w-64 border-r border-border bg-card h-screen fixed left-0 top-0 flex flex-col shadow-sm z-10">
      <div className="p-8 pb-4">
        <div className="flex items-center gap-3 text-primary">
          <Wallet className="w-8 h-8" />
          <h1 className="font-bold text-xl tracking-tight">CashTrack</h1>
        </div>
        <p className="text-xs text-muted-foreground mt-1 ml-11">Intelligent Banking</p>
      </div>

      <nav className="flex-1 px-4 py-6 space-y-2">
        {links.map((link) => {
          const Icon = link.icon;
          const isActive = location === link.href;
          return (
            <Link
              key={link.href}
              href={link.href}
              className={`
                flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition-all duration-200
                ${
                  isActive
                    ? "bg-primary text-primary-foreground shadow-md shadow-primary/10"
                    : "text-muted-foreground hover:bg-secondary hover:text-foreground"
                }
              `}
              data-testid={`link-${link.label.toLowerCase().replace(/\s+/g, "-")}`}
            >
              <Icon className="w-5 h-5" />
              {link.label}
            </Link>
          );
        })}
      </nav>

      {isAdmin && (
        <div className="border-t border-border px-4 py-3">
          {previewRole ? (
            <div className="rounded-lg bg-amber-500/10 border border-amber-500/40 p-2 space-y-2">
              <p className="text-xs font-medium text-amber-600 dark:text-amber-400 flex items-center gap-1.5" data-testid="text-previewing-role">
                <Eye className="w-3.5 h-3.5" /> Previewing as "{previewRole}"
              </p>
              <Button
                variant="outline"
                size="sm"
                className="w-full h-7 text-xs"
                onClick={() => setPreviewRole(null)}
                data-testid="button-exit-preview"
              >
                <EyeOff className="w-3.5 h-3.5 mr-1.5" /> Back to my view
              </Button>
            </div>
          ) : (
            <Select value="__own__" onValueChange={(v) => setPreviewRole(v === "__own__" ? null : v)}>
              <SelectTrigger className="h-8 text-xs" data-testid="select-preview-role">
                <span className="flex items-center gap-1.5 text-muted-foreground">
                  <Eye className="w-3.5 h-3.5" /> <SelectValue placeholder="Preview as role…" />
                </span>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__own__">My view (admin)</SelectItem>
                {roles
                  .filter((r) => r.name !== "admin")
                  .map((r) => (
                    <SelectItem key={r.id} value={r.name} data-testid={`option-preview-${r.name}`}>
                      Preview as: {r.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          )}
        </div>
      )}

      {user && (
        <div className="border-t border-border p-4">
          <div className="flex items-center gap-3 mb-3">
            {user.picture ? (
              <img src={user.picture} alt="" className="w-9 h-9 rounded-full" referrerPolicy="no-referrer" />
            ) : (
              <div className="w-9 h-9 rounded-full bg-primary/10 text-primary flex items-center justify-center text-sm font-semibold">
                {initials}
              </div>
            )}
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium truncate" data-testid="text-user-name">
                {user.firstName ?? user.email}
              </p>
              <p className="text-xs text-muted-foreground truncate">{user.email}</p>
            </div>
          </div>
          <Button variant="outline" size="sm" className="w-full" onClick={logout} data-testid="button-logout">
            <LogOut className="w-4 h-4 mr-2" />
            Sign out
          </Button>
        </div>
      )}
    </div>
  );
}
