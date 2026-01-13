import { Link, useLocation } from "wouter";
import { LayoutDashboard, Tags, GitBranch, Wallet, BarChart3, LogOut, LogIn, Shield, Building2, TrendingUp } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";

export function Sidebar() {
  const [location] = useLocation();
  const { user, isLoading, isAuthenticated } = useAuth();

  const links = [
    { href: "/", label: "Dashboard", icon: LayoutDashboard },
    { href: "/analytics", label: "Analytics", icon: BarChart3 },
    { href: "/forecast", label: "Cash Forecast", icon: TrendingUp },
    { href: "/categories", label: "Categories", icon: Tags },
    { href: "/rules", label: "Rules engine", icon: GitBranch },
    { href: "/subsidiaries", label: "Subsidiaries", icon: Building2 },
    { href: "/allowed-users", label: "Allowed Users", icon: Shield },
  ];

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
            >
              <Icon className="w-5 h-5" />
              {link.label}
            </Link>
          );
        })}
      </nav>

      <div className="p-4 border-t border-border">
        {isLoading ? (
          <div className="bg-secondary/50 rounded-xl p-4">
            <p className="text-xs text-muted-foreground">Loading...</p>
          </div>
        ) : isAuthenticated && user ? (
          <div className="bg-secondary/50 rounded-xl p-4">
            <div className="flex items-center gap-3">
              <Avatar className="h-8 w-8">
                <AvatarImage src={user.profileImageUrl || undefined} />
                <AvatarFallback>
                  {user.firstName?.[0] || user.email?.[0] || "U"}
                </AvatarFallback>
              </Avatar>
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-foreground truncate">
                  {user.firstName || user.email || "User"}
                </p>
                {user.email && (
                  <p className="text-xs text-muted-foreground truncate">{user.email}</p>
                )}
              </div>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="w-full mt-3 justify-start"
              onClick={() => window.location.href = "/api/logout"}
              data-testid="button-logout"
            >
              <LogOut className="w-4 h-4 mr-2" />
              Log out
            </Button>
          </div>
        ) : (
          <Button
            className="w-full"
            onClick={() => window.location.href = "/api/login"}
            data-testid="button-login"
          >
            <LogIn className="w-4 h-4 mr-2" />
            Log in
          </Button>
        )}
      </div>
    </div>
  );
}
