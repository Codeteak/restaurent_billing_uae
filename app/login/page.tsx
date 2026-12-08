"use client";

import { Suspense, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { cashierLoginAction, shopLoginAction } from "@/app/actions/auth";
import { PoweredBy, YaadroMark } from "@/components/brand/PoweredBy";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "sonner";
import { Eye, EyeOff, Store, UserRound } from "lucide-react";
import { cn } from "@/lib/utils";
import { safeInternalPath } from "@/lib/validation";

type LoginMode = "shop" | "cashier";

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const nextPath = safeInternalPath(params.get("next"), "/pos");

  const [mode, setMode] = useState<LoginMode>("shop");
  const [email, setEmail] = useState("admin@yaadro.ae");
  const [password, setPassword] = useState("");
  const [pin, setPin] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showPin, setShowPin] = useState(false);
  const [pending, start] = useTransition();

  const switchMode = (next: LoginMode) => {
    setMode(next);
    setShowPassword(false);
    setShowPin(false);
  };

  const goIn = (name: string) => {
    setShowPassword(false);
    setShowPin(false);
    toast.success(`Welcome, ${name}`);
    router.replace(nextPath);
    router.refresh();
  };

  const onShopSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setShowPassword(false);
    start(async () => {
      const res = await shopLoginAction({ email, password });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      goIn(res.user.name);
    });
  };

  const onCashierSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setShowPin(false);
    start(async () => {
      const res = await cashierLoginAction({ pin });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      goIn(res.user.name);
    });
  };

  return (
    <div className="w-full max-w-md space-y-4">
      <div className="flex flex-col items-center gap-3">
        <YaadroMark variant="logo" className="h-12 w-auto" />
      </div>

      <Card className="shadow-lg border-emerald-100">
        <CardHeader>
          <CardTitle className="text-2xl">Yaadro POS</CardTitle>
          <CardDescription>
            Restaurant billing for the UAE — AED, VAT invoices, and kitchen tickets.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant={mode === "shop" ? "default" : "outline"}
              className={cn("h-11", mode === "shop" && "bg-emerald-700 hover:bg-emerald-800")}
              onClick={() => switchMode("shop")}
            >
              <Store className="size-4 mr-1.5" />
              Shop / Admin
            </Button>
            <Button
              type="button"
              variant={mode === "cashier" ? "default" : "outline"}
              className={cn("h-11", mode === "cashier" && "bg-emerald-700 hover:bg-emerald-800")}
              onClick={() => switchMode("cashier")}
            >
              <UserRound className="size-4 mr-1.5" />
              Cashier
            </Button>
          </div>

          {mode === "shop" ? (
            <form onSubmit={onShopSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="email">Shop email</Label>
                <Input
                  id="email"
                  type="email"
                  autoComplete="username"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="h-11"
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">Password</Label>
                <div className="relative">
                  <Input
                    id="password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="h-11 pe-12"
                    required
                  />
                  <button
                    type="button"
                    className="absolute inset-y-0 end-0 flex items-center justify-center min-w-11 px-3 text-muted-foreground hover:text-foreground"
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    onClick={() => setShowPassword((v) => !v)}
                  >
                    {showPassword ? <EyeOff className="size-5" /> : <Eye className="size-5" />}
                  </button>
                </div>
              </div>
              <Button
                type="submit"
                className="w-full h-11 bg-emerald-700 hover:bg-emerald-800"
                disabled={pending}
              >
                {pending ? "Signing in…" : "Sign in to shop"}
              </Button>
            </form>
          ) : (
            <form onSubmit={onCashierSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="pin">Cashier PIN</Label>
                <div className="relative">
                  <Input
                    id="pin"
                    type={showPin ? "text" : "password"}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    placeholder="4–6 digit PIN"
                    value={pin}
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    className="h-14 pe-12 text-center text-2xl tracking-[0.4em]"
                    required
                    minLength={4}
                    maxLength={6}
                  />
                  <button
                    type="button"
                    className="absolute inset-y-0 end-0 flex items-center justify-center min-w-11 px-3 text-muted-foreground hover:text-foreground"
                    aria-label={showPin ? "Hide PIN" : "Show PIN"}
                    onClick={() => setShowPin((v) => !v)}
                  >
                    {showPin ? <EyeOff className="size-5" /> : <Eye className="size-5" />}
                  </button>
                </div>
              </div>
              <Button
                type="submit"
                className="w-full h-11 bg-emerald-700 hover:bg-emerald-800"
                disabled={pending || pin.length < 4}
              >
                {pending ? "Signing in…" : "Sign in as cashier"}
              </Button>
            </form>
          )}

          <p className="text-xs text-muted-foreground text-center">
            Shop login is for owners/admins. Cashiers use PIN only — no email required.
          </p>
        </CardContent>
      </Card>

      <div className="flex justify-center">
        <PoweredBy />
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <div className="min-h-dvh flex items-center justify-center p-4 sm:p-6 safe-top safe-bottom bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-emerald-50 via-background to-amber-50">
      <Suspense fallback={<div className="text-muted-foreground">Loading…</div>}>
        <LoginForm />
      </Suspense>
    </div>
  );
}
