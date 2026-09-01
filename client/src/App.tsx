import { Switch, Route, useLocation } from "wouter";
import { useEffect } from "react";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { Sidebar } from "@/components/Sidebar";
import { Lock } from "lucide-react";
import NotFound from "@/pages/not-found";
import Dashboard from "@/pages/Dashboard";
import Categories from "@/pages/Categories";
import Rules from "@/pages/Rules";
import Analytics from "@/pages/Analytics";
import Subsidiaries from "@/pages/Subsidiaries";
import Forecast from "@/pages/Forecast";
import ArAging from "@/pages/ArAging";
import ApAging from "@/pages/ApAging";
import ApPriority from "@/pages/ApPriority";
import MotionMuseum from "@/pages/MotionMuseum";
import AvailableCredit from "@/pages/AvailableCredit";
import Login from "@/pages/Login";
import Users from "@/pages/Users";

function MustPayForecast() {
  return <Forecast mustPayView />;
}

function AccessDenied() {
  return (
    <div className="min-h-screen bg-background">
      <Sidebar />
      <main className="ml-64 p-8">
        <div className="max-w-md mx-auto mt-24 text-center">
          <Lock className="w-10 h-10 mx-auto text-muted-foreground mb-4" />
          <h1 className="text-xl font-bold mb-2">No access to this page</h1>
          <p className="text-sm text-muted-foreground">
            You don't have permission to view this page. Use the menu on the left to go to a page you can access, or ask an admin to update your role.
          </p>
        </div>
      </main>
    </div>
  );
}

function Guarded({ page, component: Component }: { page: string | string[]; component: React.ComponentType }) {
  const { canAccess } = useAuth();
  const pages = Array.isArray(page) ? page : [page];
  if (!pages.some((p) => canAccess(p))) return <AccessDenied />;
  return <Component />;
}

function ProtectedRouter() {
  const { isLoading, isAuthenticated } = useAuth();
  const [location, setLocation] = useLocation();

  useEffect(() => {
    if (!isLoading && !isAuthenticated && location !== "/login") {
      setLocation("/login");
    } else if (!isLoading && isAuthenticated && location === "/login") {
      setLocation("/");
    }
  }, [isLoading, isAuthenticated, location, setLocation]);

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <Switch>
        <Route path="/login" component={Login} />
        <Route component={Login} />
      </Switch>
    );
  }

  return (
    <Switch>
      <Route path="/"><Guarded page="dashboard" component={Dashboard} /></Route>
      <Route path="/analytics"><Guarded page="analytics" component={Analytics} /></Route>
      <Route path="/forecast"><Guarded page="forecast" component={Forecast} /></Route>
      <Route path="/must-pay-forecast"><Guarded page={["forecast", "must-pay-forecast"]} component={MustPayForecast} /></Route>
      <Route path="/ar-aging"><Guarded page="ar-aging" component={ArAging} /></Route>
      <Route path="/ap-aging"><Guarded page="ap-aging" component={ApAging} /></Route>
      <Route path="/ap-priority"><Guarded page="ap-priority" component={ApPriority} /></Route>
      <Route path="/motion-museum"><Guarded page="motion-museum" component={MotionMuseum} /></Route>
      <Route path="/available-credit"><Guarded page="available-credit" component={AvailableCredit} /></Route>
      <Route path="/categories"><Guarded page="categories" component={Categories} /></Route>
      <Route path="/rules"><Guarded page="rules" component={Rules} /></Route>
      <Route path="/subsidiaries"><Guarded page="subsidiaries" component={Subsidiaries} /></Route>
      <Route path="/users"><Guarded page="users" component={Users} /></Route>
      <Route path="/login"><Guarded page="dashboard" component={Dashboard} /></Route>
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <ProtectedRouter />
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
