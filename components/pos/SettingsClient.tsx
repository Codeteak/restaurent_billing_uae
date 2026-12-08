"use client";

import { useEffect, useState, useTransition } from "react";
import { updateShopSettingsAction } from "@/app/actions/settings";
import { useShopSettings } from "@/components/pos/ShopSettingsContext";
import type { ShopSettingsDTO } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";

export function SettingsClient() {
  const { settings, loading, setSettings, refreshSettings } = useShopSettings();
  const [form, setForm] = useState<ShopSettingsDTO | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (settings) setForm(settings);
  }, [settings]);

  useEffect(() => {
    if (!settings && !loading) {
      refreshSettings().then((s) => {
        if (!s) toast.error("Failed to load settings");
      });
    }
  }, [settings, loading, refreshSettings]);

  if (!form) {
    return <div className="p-4 text-muted-foreground">Loading settings…</div>;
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
            onChange={(e) => setForm({ ...form, shopName: e.target.value })}
          />
        </div>
        <div className="grid gap-1">
          <Label>Arabic Shop Name</Label>
          <Input
            className="h-11"
            dir="rtl"
            value={form.shopNameAr}
            onChange={(e) => setForm({ ...form, shopNameAr: e.target.value })}
          />
        </div>
        <div className="grid gap-1">
          <Label>Address</Label>
          <Input
            className="h-11"
            value={form.address}
            onChange={(e) => setForm({ ...form, address: e.target.value })}
          />
        </div>
        <div className="grid gap-1">
          <Label>Phone</Label>
          <Input
            className="h-11"
            value={form.phone}
            onChange={(e) => setForm({ ...form, phone: e.target.value })}
          />
        </div>
        <div className="grid gap-1">
          <Label>UAE TRN (optional)</Label>
          <Input
            className="h-11"
            value={form.trn}
            onChange={(e) => setForm({ ...form, trn: e.target.value })}
            placeholder="Leave blank to hide TRN on receipts"
          />
        </div>
        <div className="grid gap-1">
          <Label>Default Tax Rate (%)</Label>
          <Input
            type="number"
            step="0.01"
            className="h-11"
            value={form.defaultTaxRate}
            onChange={(e) => setForm({ ...form, defaultTaxRate: Number(e.target.value) })}
          />
        </div>
        <div className="grid gap-1">
          <Label>Currency</Label>
          <Input className="h-11" value="AED" disabled />
        </div>
        <div className="flex gap-2">
          <Button
            type="button"
            className="h-11 flex-1"
            variant={form.paperWidth === "MM_58" ? "default" : "outline"}
            onClick={() => setForm({ ...form, paperWidth: "MM_58" })}
          >
            58mm
          </Button>
          <Button
            type="button"
            className="h-11 flex-1"
            variant={form.paperWidth === "MM_80" ? "default" : "outline"}
            onClick={() => setForm({ ...form, paperWidth: "MM_80" })}
          >
            80mm
          </Button>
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
              onClick={() => setForm({ ...form, printMode: mode })}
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
              const res = await updateShopSettingsAction(form);
              if (!res.ok) {
                toast.error(res.error);
                return;
              }
              setForm(res.settings);
              setSettings(res.settings);
              toast.success("Settings saved");
            })
          }
        >
          Save Settings
        </Button>
      </div>
    </div>
  );
}
