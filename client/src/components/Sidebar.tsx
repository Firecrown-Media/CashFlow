import { Link, useLocation } from "wouter";
import { LayoutDashboard, Tags, GitBranch, Wallet, BarChart3, Building2, TrendingUp } from "lucide-react";

export function Sidebar() {
  const [location] = useLocation();

  const links = [
    { href: "/", label: "Dashboard", icon: LayoutDashboard },
    { href: "/analytics", label: "Analytics", icon: BarChart3 },
    { href: "/forecast", label: "Cash Forecast", icon: TrendingUp },
    { href: "/categories", label: "Categories", icon: Tags },
    { href: "/rules", label: "Rules engine", icon: GitBranch },
    { href: "/subsidiaries", label: "Subsidiaries", icon: Building2 },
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
    </div>
  );
}
