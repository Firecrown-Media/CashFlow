import { Switch, Route } from "wouter";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/not-found";
import Dashboard from "@/pages/Dashboard";
import Categories from "@/pages/Categories";
import Rules from "@/pages/Rules";
import Analytics from "@/pages/Analytics";
import Users from "@/pages/Users";
import Subsidiaries from "@/pages/Subsidiaries";
import Forecast from "@/pages/Forecast";
import Login from "@/pages/Login";
import { useAuth } from "@/hooks/use-auth";
import { Loader2 } from "lucide-react";

function Router() {
  const { isAdmin } = useAuth();
  
  return (
    <Switch>
      <Route path="/" component={Dashboard} />
      <Route path="/analytics" component={Analytics} />
      <Route path="/forecast" component={Forecast} />
      <Route path="/categories" component={Categories} />
      <Route path="/rules" component={Rules} />
      <Route path="/subsidiaries" component={Subsidiaries} />
      {isAdmin && <Route path="/users" component={Users} />}
      <Route component={NotFound} />
    </Switch>
  );
}

function AppContent() {
  const { isAuthenticated, isLoading: authLoading, user } = useAuth();

  console.log("[APP] Auth state:", { isAuthenticated, authLoading, user });

  if (authLoading) {
    console.log("[APP] Still loading auth...");
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!isAuthenticated) {
    console.log("[APP] Not authenticated, showing login");
    return <Login />;
  }

  console.log("[APP] Authenticated, showing router");
  return <Router />;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <AppContent />
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
