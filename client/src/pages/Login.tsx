import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Wallet, AlertCircle } from "lucide-react";
import { SiGoogle } from "react-icons/si";

export default function Login() {
  const params = new URLSearchParams(window.location.search);
  const error = params.get("error");

  return (
    <div className="min-h-screen flex items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="text-center">
          <div className="flex items-center justify-center gap-3 text-primary mb-2">
            <Wallet className="w-8 h-8" />
            <h1 className="font-bold text-2xl tracking-tight">CashTrack</h1>
          </div>
          <CardTitle>Sign in</CardTitle>
          <CardDescription>Use your Google account to continue</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {error === "not-allowed" && (
            <div className="flex items-start gap-2 p-3 rounded-md border border-destructive/40 bg-destructive/10 text-sm text-destructive" data-testid="alert-not-allowed">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <div>
                Your Google account isn't on the allowed list. Ask an administrator to add your email.
              </div>
            </div>
          )}
          <Button
            asChild
            className="w-full"
            size="lg"
            data-testid="button-google-signin"
          >
            <a href="/api/auth/google">
              <SiGoogle className="w-4 h-4 mr-2" />
              Sign in with Google
            </a>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
