"use client";

import { useEffect, useState, useTransition } from "react";
import { getShopSettingsAction, updateShopSettingsAction } from "@/app/actions/settings";
import type { ShopSettingsDTO } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";

export function SettingsClient() {
  const [form, setForm] = useState<ShopSettingsDTO | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    getShopSettingsAction()
      .then((s) => {
        if (s) setForm(s);
        else toast.error("Failed to load settings");
      })
      .catch(() => toast.error("Failed to load settings"));
  }, []);

  if (!form) {
    return <div className="p-4 text-muted-foreground">Loading settings…</div>;
  }

  return (
    <div className="p-4 max-w-xl space-y-4">
      <h1 className="text-xl font-semibold">Shop Settings</h1>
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
          <Label>UAE TRN</Label>
          <Input
            className="h-11"
            value={form.trn}
            onChange={(e) => setForm({ ...form, trn: e.target.value })}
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
        <div className="flex gap-2">
          <Button
            type="button"
            className="h-11 flex-1"
            variant={form.printMode === "SYSTEM" ? "default" : "outline"}
            onClick={() => setForm({ ...form, printMode: "SYSTEM" })}
          >
            System Print
          </Button>
          <Button
            type="button"
            className="h-11 flex-1"
            variant={form.printMode === "BLUETOOTH" ? "default" : "outline"}
            onClick={() => setForm({ ...form, printMode: "BLUETOOTH" })}
          >
            Bluetooth ESC/POS
          </Button>
        </div>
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
