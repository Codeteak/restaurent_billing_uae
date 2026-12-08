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
import { getShopSettingsAction } from "@/app/actions/settings";
import type { SessionUser, ShopSettingsDTO } from "@/lib/types";
import { cn, formatCurrency } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { PrinterStatusChip } from "@/components/pos/PrinterStatus";
import { PoweredBy, YaadroMark } from "@/components/brand/PoweredBy";
import { toast } from "sonner";
import {
  LayoutGrid,
  ClipboardList,
  Package,
  BarChart3,
  Settings,
  LogOut,
  UserRound,
} from "lucide-react";

const nav = [
  { href: "/pos", label: "POS", icon: LayoutGrid, roles: ["ADMIN", "CASHIER"] },
  { href: "/orders", label: "Orders", icon: ClipboardList, roles: ["ADMIN", "CASHIER"] },
  { href: "/products", label: "Products", icon: Package, roles: ["ADMIN"] },
  { href: "/reports", label: "Reports", icon: BarChart3, roles: ["ADMIN"] },
  { href: "/settings", label: "Settings", icon: Settings, roles: ["ADMIN"] },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [settings, setSettings] = useState<ShopSettingsDTO | null>(null);
  const [pin, setPin] = useState("");
  const [adminEmail, setAdminEmail] = useState("admin@yaadro.ae");
  const [adminPass, setAdminPass] = useState("");
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();

  useEffect(() => {
    getCurrentUser().then(setUser);
    getShopSettingsAction().then(setSettings).catch(() => null);
  }, [pathname]);

  const filtered = nav.filter((n) => (user ? n.roles.includes(user.role) : false));

  return (
    <div className="min-h-dvh flex flex-col bg-background">
      <header className="sticky top-0 z-40 border-b bg-white/90 backdrop-blur">
        <div className="mx-auto max-w-[1600px] px-3 py-2 flex items-center gap-2 flex-wrap">
          <div className="min-w-0 flex items-center gap-2">
            <YaadroMark variant="icon" className="size-9 shrink-0" />
            <div className="min-w-0">
              <div className="font-semibold truncate">{settings?.shopName || "Yaadro Kitchen"}</div>
              <div className="text-xs text-muted-foreground truncate" dir="rtl">
                {settings?.shopNameAr}
              </div>
            </div>
          </div>

          <nav className="flex items-center gap-1 flex-1 justify-center flex-wrap">
            {filtered.map((item) => {
              const Icon = item.icon;
              const active = pathname === item.href || pathname.startsWith(item.href + "/");
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md px-3 h-11 text-sm font-medium transition-colors",
                    active
                      ? "bg-emerald-700 text-white"
                      : "hover:bg-muted text-foreground"
                  )}
                >
                  <Icon className="size-4" />
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div className="flex items-center gap-2">
            {settings && <PrinterStatusChip settings={settings} onSettingsChange={setSettings} />}
            <Dialog open={open} onOpenChange={setOpen}>
              <DialogTrigger asChild>
                <Button variant="outline" className="h-11 gap-2">
                  <UserRound className="size-4" />
                  <span className="max-w-[120px] truncate">{user?.name || "…"}</span>
                </Button>
              </DialogTrigger>
              <DialogContent>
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
              variant="ghost"
              className="h-11"
              onClick={() =>
                start(async () => {
                  await logoutAction();
                  router.replace("/login");
                })
              }
            >
              <LogOut className="size-4" />
            </Button>
          </div>
        </div>
      </header>
      <main className="flex-1 mx-auto w-full max-w-[1600px]">{children}</main>
      <footer className="border-t bg-white/80">
        <div className="mx-auto max-w-[1600px] px-3 py-2 flex items-center justify-between gap-2 flex-wrap">
          <div className="text-[11px] text-muted-foreground">Yaadro Kitchen POS · UAE</div>
          <PoweredBy compact />
        </div>
      </footer>
    </div>
  );
}

export function Money({ value }: { value: number | string }) {
  return <span>{formatCurrency(Number(value) || 0)}</span>;
}
