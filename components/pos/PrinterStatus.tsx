"use client";

import { useEffect, useState, useTransition } from "react";
import type { PaperWidth, PrintMode, ShopSettingsDTO } from "@/lib/types";
import {
  connectBluetoothPrinter,
  disconnectBluetoothPrinter,
  getBluetoothStatus,
} from "@/lib/print/bluetooth";
import { loadPrinterPrefs, mergePrintSettings, savePrinterPrefs } from "@/lib/print/localPrefs";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { Bluetooth, Printer } from "lucide-react";

export function PrinterStatusChip({
  settings,
  onSettingsChange,
}: {
  settings: ShopSettingsDTO;
  onSettingsChange: (s: ShopSettingsDTO) => void;
}) {
  const [effective, setEffective] = useState(() => mergePrintSettings(settings));
  const [ble, setBle] = useState(getBluetoothStatus());
  const [pending, start] = useTransition();

  useEffect(() => {
    setEffective(mergePrintSettings(settings));
  }, [settings]);

  useEffect(() => {
    const t = setInterval(() => setBle(getBluetoothStatus()), 2000);
    return () => clearInterval(t);
  }, []);

  const patchLocal = (paperWidth?: PaperWidth, printMode?: PrintMode) => {
    const prefs = {
      ...loadPrinterPrefs(),
      ...(paperWidth ? { paperWidth } : {}),
      ...(printMode ? { printMode } : {}),
    };
    savePrinterPrefs(prefs);
    const next = mergePrintSettings(settings);
    setEffective(next);
    onSettingsChange(next);
  };

  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      <Select
        value={effective.paperWidth}
        onValueChange={(v) => patchLocal(v as PaperWidth, undefined)}
      >
        <SelectTrigger className="h-11 w-[100px]">
          <SelectValue placeholder="Paper" />
        </SelectTrigger>
        <SelectContent position="popper" className="z-[100]">
          <SelectItem value="MM_58">58mm</SelectItem>
          <SelectItem value="MM_80">80mm</SelectItem>
        </SelectContent>
      </Select>

      <Select
        value={effective.printMode}
        onValueChange={(v) => patchLocal(undefined, v as PrintMode)}
      >
        <SelectTrigger className="h-11 w-[130px]">
          <SelectValue placeholder="Mode" />
        </SelectTrigger>
        <SelectContent position="popper" className="z-[100]">
          <SelectItem value="SYSTEM">System Print</SelectItem>
          <SelectItem value="BLUETOOTH">Bluetooth</SelectItem>
        </SelectContent>
      </Select>

      {effective.printMode === "BLUETOOTH" ? (
        <Button
          type="button"
          variant={ble.connected ? "secondary" : "outline"}
          className="h-11 gap-1.5"
          disabled={pending}
          onClick={() =>
            start(async () => {
              if (ble.connected) {
                await disconnectBluetoothPrinter();
                setBle(getBluetoothStatus());
                toast.message("Printer disconnected");
                return;
              }
              const res = await connectBluetoothPrinter();
              setBle(getBluetoothStatus());
              if (!res.ok) toast.error(res.error || "Connect failed");
              else toast.success(`Connected: ${res.name}`);
            })
          }
        >
          <Bluetooth className="size-4" />
          {ble.connected ? `Connected: ${ble.deviceName || "Printer"}` : "Connect Printer"}
        </Button>
      ) : (
        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground px-2 h-11">
          <Printer className="size-3.5" /> System
        </span>
      )}
    </div>
  );
}
