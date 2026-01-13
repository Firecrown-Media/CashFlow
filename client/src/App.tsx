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
import AllowedUsers from "@/pages/AllowedUsers";
import Subsidiaries from "@/pages/Subsidiaries";
import Forecast from "@/pages/Forecast";
import AccessDenied from "@/pages/AccessDenied";
import { useAuth } from "@/hooks/use-auth";
import { useCheckAccess } from "@/hooks/use-allowed-users";
import { Loader2 } from "lucide-react";

function Router() {
  return (
    <Switch>
      <Route path="/" component={Dashboard} />
      <Route path="/analytics" component={Analytics} />
      <Route path="/forecast" component={Forecast} />
      <Route path="/categories" component={Categories} />
      <Route path="/rules" component={Rules} />
      <Route path="/subsidiaries" component={Subsidiaries} />
      <Route path="/allowed-users" component={AllowedUsers} />
      <Route component={NotFound} />
    </Switch>
  );
}

function AppContent() {
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const { data: accessCheck, isLoading: accessLoading } = useCheckAccess();

  // Show loading while checking auth and access
  if (authLoading || (isAuthenticated && accessLoading)) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  // If authenticated but not allowed, show access denied
  if (isAuthenticated && accessCheck && !accessCheck.allowed) {
    return <AccessDenied />;
  }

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
