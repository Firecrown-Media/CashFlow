import { useState } from "react";
import { useAuth, useSetupRequired, useSetupAdmin } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { Loader2, DollarSign, Eye, EyeOff } from "lucide-react";

export default function Login() {
  const { login, isLoggingIn, loginError } = useAuth();
  const { data: setupData, isLoading: setupLoading } = useSetupRequired();
  const setupAdmin = useSetupAdmin();
  const { toast } = useToast();
  
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const isSetupMode = setupData?.setupRequired;

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await login({ email, password });
    } catch (error: any) {
      toast({
        title: "Login failed",
        description: error.message || "Invalid email or password",
        variant: "destructive",
      });
    }
  };

  const handleSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await setupAdmin.mutateAsync({ email, password, firstName, lastName });
      toast({
        title: "Setup complete",
        description: "Admin account created successfully",
      });
    } catch (error: any) {
      toast({
        title: "Setup failed",
        description: error.message || "Failed to create admin account",
        variant: "destructive",
      });
    }
  };

  if (setupLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background" data-testid="loading-spinner">
        <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="flex justify-center mb-4">
            <div className="p-3 bg-primary/10 rounded-full">
              <DollarSign className="w-8 h-8 text-primary" />
            </div>
          </div>
          <CardTitle className="text-2xl" data-testid="text-login-title">
            {isSetupMode ? "Welcome to CashTrack" : "Sign in to CashTrack"}
          </CardTitle>
          <CardDescription data-testid="text-login-description">
            {isSetupMode 
              ? "Create your admin account to get started" 
              : "Enter your credentials to access your account"}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={isSetupMode ? handleSetup : handleLogin} className="space-y-4">
            {isSetupMode && (
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label htmlFor="firstName">First Name</Label>
                  <Input
                    id="firstName"
                    type="text"
                    placeholder="John"
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    data-testid="input-first-name"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="lastName">Last Name</Label>
                  <Input
                    id="lastName"
                    type="text"
                    placeholder="Doe"
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    data-testid="input-last-name"
                  />
                </div>
              </div>
            )}
            
            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                data-testid="input-email"
              />
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <div className="relative">
                <Input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  placeholder="Enter your password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  minLength={6}
                  className="pr-10"
                  data-testid="input-password"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="absolute right-0 top-0 h-full"
                  onClick={() => setShowPassword(!showPassword)}
                  data-testid="button-toggle-password"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </Button>
              </div>
            </div>

            {loginError && (
              <p className="text-sm text-destructive" data-testid="text-login-error">
                {loginError.message}
              </p>
            )}

            <Button 
              type="submit" 
              className="w-full" 
              disabled={isLoggingIn || setupAdmin.isPending}
              data-testid="button-submit-login"
            >
              {(isLoggingIn || setupAdmin.isPending) && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
              {isSetupMode ? "Create Admin Account" : "Sign In"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
