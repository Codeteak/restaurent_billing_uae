"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { updateShopSettingsAction } from "@/app/actions/settings";
import { useShopSettings } from "@/components/pos/ShopSettingsContext";
import type { ShopSettingsDTO } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageSkeleton } from "@/components/pos/PageSkeleton";
import { PAPER_WIDTH_OPTIONS } from "@/lib/print/types";
import { toast } from "sonner";

export function SettingsClient() {
  const router = useRouter();
  const { settings, loading, setSettings, refreshSettings } = useShopSettings();
  const [draft, setDraft] = useState<ShopSettingsDTO | null>(null);
  const [pending, start] = useTransition();
  const form = draft ?? settings;

  useEffect(() => {
    if (!settings && !loading) {
      refreshSettings().then((s) => {
        if (!s) toast.error("Failed to load settings");
      });
    }
  }, [settings, loading, refreshSettings]);

  if (!form) {
    return <PageSkeleton title="Loading settings" />;
  }

  return (
    <div className="p-3 sm:p-4 max-w-xl space-y-4 overflow-y-auto min-h-0 flex-1 w-full">
      <h1 className="text-lg sm:text-xl font-semibold">Shop Settings</h1>
      <div className="grid gap-3">
        <div className="grid gap-1">
          <Label>Shop Name</Label>
          <Input
            className="h-11"
            value={form.shopName}
            onChange={(e) => setDraft({ ...form, shopName: e.target.value })}
          />
        </div>
        <div className="grid gap-1">
          <Label>Arabic Shop Name</Label>
          <Input
            className="h-11"
            dir="rtl"
            value={form.shopNameAr}
            onChange={(e) => setDraft({ ...form, shopNameAr: e.target.value })}
          />
        </div>
        <div className="grid gap-1">
          <Label>Address (optional)</Label>
          <Input
            className="h-11"
            value={form.address}
            onChange={(e) => setDraft({ ...form, address: e.target.value })}
            placeholder="Leave blank to hide on bills"
          />
        </div>
        <div className="grid gap-1">
          <Label>Phone (optional)</Label>
          <Input
            className="h-11"
            inputMode="tel"
            value={form.phone}
            onChange={(e) => setDraft({ ...form, phone: e.target.value })}
            placeholder="Leave blank to hide on bills"
          />
        </div>
        <div className="grid gap-1">
          <Label>UAE TRN (optional)</Label>
          <Input
            className="h-11"
            inputMode="numeric"
            maxLength={20}
            value={form.trn}
            onChange={(e) => setDraft({ ...form, trn: e.target.value })}
            placeholder="Leave blank if not VAT-registered"
          />
          {(() => {
            const digits = (form.trn || "").replace(/[\s-]/g, "");
            if (!digits) {
              return (
                <p className="text-xs text-muted-foreground">
                  Blank: TRN is not printed on bills.
                </p>
              );
            }
            if (!/^\d{15}$/.test(digits)) {
              return (
                <p className="text-xs text-amber-700">
                  TRN must be exactly 15 digits (now {digits.length}).
                </p>
              );
            }
            return null;
          })()}
        </div>
        <div className="grid gap-1">
          <Label>Default Tax Rate (%)</Label>
          <Input
            type="number"
            step="0.01"
            className="h-11"
            value={form.defaultTaxRate}
            onChange={(e) => setDraft({ ...form, defaultTaxRate: Number(e.target.value) })}
          />
        </div>
        <div className="grid gap-1">
          <Label>Currency</Label>
          <Input className="h-11" value="AED" disabled />
        </div>
        <div className="flex gap-2">
          {PAPER_WIDTH_OPTIONS.map(([width, label]) => (
            <Button
              key={width}
              type="button"
              className="h-11 flex-1"
              variant={form.paperWidth === width ? "default" : "outline"}
              onClick={() => setDraft({ ...form, paperWidth: width })}
            >
              {label}
            </Button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          {(
            [
              ["SYSTEM", "System (USB/Wi‑Fi OS)"],
              ["BLUETOOTH", "Bluetooth"],
              ["USB", "USB WebUSB"],
              ["NETWORK", "Wi‑Fi / Network"],
            ] as const
          ).map(([mode, label]) => (
            <Button
              key={mode}
              type="button"
              className="h-11"
              variant={form.printMode === mode ? "default" : "outline"}
              onClick={() => setDraft({ ...form, printMode: mode })}
            >
              {label}
            </Button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          Default for new devices. Each counter can override in the header. Wi‑Fi raw ESC/POS needs{" "}
          <code>npm run print:bridge</code> on the counter PC (or use System mode with an installed
          printer).
        </p>
        <Button
          className="h-11"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const res = await updateShopSettingsAction({
                shopName: form.shopName,
                shopNameAr: form.shopNameAr,
                address: form.address,
                phone: form.phone,
                trn: form.trn,
                defaultTaxRate: form.defaultTaxRate,
                currency: "AED",
                paperWidth: form.paperWidth,
                printMode: form.printMode,
              });
              if (!res.ok) {
                toast.error(res.error);
                return;
              }
              setDraft(res.settings);
              setSettings(res.settings);
              toast.success("Shop settings saved");
              router.refresh();
            })
          }
        >
          Save Settings
        </Button>
      </div>
    </div>
  );
}
