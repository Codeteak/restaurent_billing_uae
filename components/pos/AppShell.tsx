"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import {
  getCurrentUser,
  logoutAction,
  switchCashierAction,
  switchToAdminAction,
} from "@/app/actions/auth";
import type { SessionUser } from "@/lib/types";
import { cn, formatCurrency } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { PrinterStatusChip } from "@/components/pos/PrinterStatus";
import { PoweredBy, YaadroMark } from "@/components/brand/PoweredBy";
import { useShopSettings } from "@/components/pos/ShopSettingsContext";
import { toast } from "sonner";
import {
  LayoutGrid,
  ClipboardList,
  Package,
  BarChart3,
  Settings,
  LogOut,
  Wallet,
  UserRound,
  History,
} from "lucide-react";

const nav = [
  { href: "/pos", label: "POS", icon: LayoutGrid, roles: ["ADMIN", "CASHIER"] },
  { href: "/orders", label: "Orders", icon: ClipboardList, roles: ["ADMIN", "CASHIER"] },
  { href: "/session", label: "Session", icon: Wallet, roles: ["ADMIN", "CASHIER"] },
  { href: "/products", label: "Products", icon: Package, roles: ["ADMIN"] },
  { href: "/reports", label: "Reports", icon: BarChart3, roles: ["ADMIN"] },
  { href: "/activity", label: "Activity", icon: History, roles: ["ADMIN"] },
  { href: "/settings", label: "Settings", icon: Settings, roles: ["ADMIN"] },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { settings, setSettings } = useShopSettings();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [pin, setPin] = useState("");
  const [adminEmail, setAdminEmail] = useState("admin@yaadro.ae");
  const [adminPass, setAdminPass] = useState("");
  const [open, setOpen] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [pending, start] = useTransition();

  useEffect(() => {
    getCurrentUser().then(setUser);
  }, []);

  const filtered = nav.filter((n) => (user ? n.roles.includes(user.role) : false));
  const isPos = pathname === "/pos" || pathname.startsWith("/pos/");

  return (
    <div className="h-dvh max-h-dvh flex flex-col bg-background overflow-hidden">
      <header className="sticky top-0 z-40 shrink-0 border-b bg-white/95 backdrop-blur safe-top">
        <div className="mx-auto max-w-[1600px] px-2 sm:px-3 py-1.5 sm:py-2 flex items-center gap-1.5 sm:gap-2">
          <div className="min-w-0 flex items-center gap-2 flex-1 lg:flex-none">
            <YaadroMark variant="icon" className="size-8 sm:size-9 shrink-0" />
            <div className="min-w-0 hidden min-[380px]:block">
              <div className="font-semibold truncate text-sm sm:text-base max-w-[8rem] sm:max-w-[14rem]">
                {settings?.shopName || "Yaadro"}
              </div>
              <div
                className="text-[10px] sm:text-xs text-muted-foreground truncate max-w-[8rem] sm:max-w-[14rem] hidden sm:block"
                dir="rtl"
              >
                {settings?.shopNameAr}
              </div>
            </div>
          </div>

          {/* Desktop / large tablet top nav */}
          <nav className="hidden lg:flex min-w-0 items-center gap-1 flex-1 justify-center">
            {filtered.map((item) => {
              const Icon = item.icon;
              const active = pathname === item.href || pathname.startsWith(item.href + "/");
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  prefetch
                  title={item.label}
                  aria-label={item.label}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md px-3 h-11 text-sm font-medium transition-colors shrink-0",
                    active
                      ? "bg-emerald-700 text-white"
                      : "hover:bg-muted text-foreground"
                  )}
                >
                  <Icon className="size-4" />
                  {/* Labels only where they fit next to printer + user + Log out */}
                  <span className="hidden 2xl:inline">{item.label}</span>
                </Link>
              );
            })}
          </nav>

          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
            {settings && <PrinterStatusChip settings={settings} onSettingsChange={setSettings} />}
            <Dialog open={open} onOpenChange={setOpen}>
              <DialogTrigger asChild>
                <Button variant="outline" className="h-10 sm:h-11 gap-1.5 px-2 sm:px-3">
                  <UserRound className="size-4" />
                  <span className="hidden sm:inline max-w-[100px] truncate text-sm">
                    {user?.name || "…"}
                  </span>
                </Button>
              </DialogTrigger>
              <DialogContent className="max-h-[90dvh] overflow-y-auto">
                <DialogHeader>
                  <DialogTitle>Switch user</DialogTitle>
                </DialogHeader>
                <div className="space-y-4">
                  <div>
                    <div className="text-sm font-medium mb-2">Cashier PIN</div>
                    <div className="flex gap-2">
                      <Input
                        inputMode="numeric"
                        placeholder="4–6 digit PIN"
                        value={pin}
                        onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
                        className="h-11"
                      />
                      <Button
                        className="h-11"
                        disabled={pending || pin.length < 4}
                        onClick={() =>
                          start(async () => {
                            const res = await switchCashierAction({ pin });
                            if (!res.ok) {
                              toast.error(res.error);
                              return;
                            }
                            setUser(res.user);
                            setPin("");
                            setOpen(false);
                            toast.success(`Switched to ${res.user.name}`);
                            router.refresh();
                          })
                        }
                      >
                        Switch
                      </Button>
                    </div>
                  </div>
                  <div className="border-t pt-4 space-y-2">
                    <div className="text-sm font-medium">Back to Admin</div>
                    <Input
                      value={adminEmail}
                      onChange={(e) => setAdminEmail(e.target.value)}
                      className="h-11"
                      placeholder="Admin email"
                    />
                    <Input
                      type="password"
                      value={adminPass}
                      onChange={(e) => setAdminPass(e.target.value)}
                      className="h-11"
                      placeholder="Admin password"
                    />
                    <Button
                      variant="secondary"
                      className="w-full h-11"
                      disabled={pending}
                      onClick={() =>
                        start(async () => {
                          const res = await switchToAdminAction({
                            email: adminEmail,
                            password: adminPass,
                          });
                          if (!res.ok) {
                            toast.error(res.error);
                            return;
                          }
                          setUser(res.user);
                          setAdminPass("");
                          setOpen(false);
                          toast.success(`Signed in as ${res.user.name}`);
                          router.refresh();
                        })
                      }
                    >
                      Admin login
                    </Button>
                  </div>
                </div>
              </DialogContent>
            </Dialog>
            <Button
              variant="outline"
              className="h-10 sm:h-11 gap-1.5 px-2 sm:px-3 text-red-700 border-red-200 hover:bg-red-50 hover:text-red-800"
              onClick={() => setConfirmLogout(true)}
            >
              <LogOut className="size-4" />
              <span className="text-sm">Log out</span>
            </Button>
            <Dialog open={confirmLogout} onOpenChange={(o) => !pending && setConfirmLogout(o)}>
              <DialogContent className="max-w-sm">
                <DialogHeader>
                  <DialogTitle>Log out?</DialogTitle>
                  <DialogDescription>
                    {user?.name ? `${user.name} will be logged out of this device.` : "You will be logged out of this device."}{" "}
                    You will need the password or PIN to log in again.
                  </DialogDescription>
                </DialogHeader>
                <DialogFooter className="flex-row gap-2 sm:justify-end">
                  <Button
                    variant="outline"
                    className="h-11 flex-1 sm:flex-none"
                    disabled={pending}
                    onClick={() => setConfirmLogout(false)}
                    autoFocus
                  >
                    Cancel
                  </Button>
                  <Button
                    className="h-11 flex-1 sm:flex-none bg-red-700 hover:bg-red-800"
                    disabled={pending}
                    onClick={() =>
                      start(async () => {
                        try {
                          await logoutAction();
                        } finally {
                          setConfirmLogout(false);
                          router.replace("/login");
                        }
                      })
                    }
                  >
                    {pending ? "Logging out…" : "Log out"}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
        </div>
      </header>

      <main
        className={cn(
          "flex-1 min-h-0 w-full mx-auto max-w-[1600px] flex flex-col",
          /* phones: bottom nav; POS under-xl also has cart bar (handled in PosTerminal) */
          isPos
            ? "pb-0"
            : "pb-[calc(3.5rem+env(safe-area-inset-bottom))] lg:pb-0"
        )}
      >
        {children}
      </main>

      {/* Hide footer on POS — reclaim height on short laptop screens */}
      <footer
        className={cn(
          "hidden shrink-0 border-t bg-white/80",
          !isPos && "lg:block"
        )}
      >
        <div className="mx-auto max-w-[1600px] px-3 py-2 flex items-center justify-between gap-2 flex-wrap">
          <div className="text-[11px] text-muted-foreground">Yaadro POS · UAE</div>
          <PoweredBy compact />
        </div>
      </footer>

      {/* Phone / small tablet bottom nav */}
      <nav
        className={cn(
          "lg:hidden fixed inset-x-0 bottom-0 z-50 border-t bg-white/95 backdrop-blur safe-bottom",
          isPos && "shadow-[0_-4px_12px_rgba(0,0,0,0.04)]"
        )}
        aria-label="Main"
      >
        <div
          className="mx-auto max-w-[1600px] grid"
          style={{ gridTemplateColumns: `repeat(${Math.max(filtered.length, 1)}, minmax(0, 1fr))` }}
        >
          {filtered.map((item) => {
            const Icon = item.icon;
            const active = pathname === item.href || pathname.startsWith(item.href + "/");
            return (
              <Link
                key={item.href}
                href={item.href}
                prefetch
                className={cn(
                  "flex flex-col items-center justify-center gap-0.5 h-14 text-[10px] font-medium",
                  active ? "text-emerald-700" : "text-muted-foreground"
                )}
              >
                <Icon className={cn("size-5", active && "stroke-[2.25px]")} />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}

export function Money({ value }: { value: number | string }) {
  return <span>{formatCurrency(Number(value) || 0)}</span>;
}
