"use client";

import { useEffect, useState, useSyncExternalStore, useTransition } from "react";
import type { PaperWidth, PrintMode, ShopSettingsDTO } from "@/lib/types";
import {
  connectBluetoothPrinter,
  disconnectBluetoothPrinter,
  getBluetoothStatus,
  tryReconnectBluetoothPrinter,
} from "@/lib/print/bluetooth";
import { connectUsbPrinter, disconnectUsbPrinter, getUsbStatus } from "@/lib/print/usb";
import { getNetworkStatus } from "@/lib/print/network";
import {
  DEFAULT_JOB_GAP_MS,
  getJobGapMs,
  loadPrinterPrefs,
  mergePrintSettings,
  savePrinterPrefs,
} from "@/lib/print/localPrefs";
import { getPrintCapabilities } from "@/lib/print/capabilities";
import { PAPER_WIDTH_OPTIONS } from "@/lib/print/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import { Bluetooth, Cable, Printer, Wifi } from "lucide-react";

const noSubscribe = () => () => {};
/** false while the server renders and while the page hydrates, true afterwards. */
const useInBrowser = () => useSyncExternalStore(noSubscribe, () => true, () => false);

export function PrinterStatusChip({
  settings,
  onSettingsChange,
}: {
  settings: ShopSettingsDTO;
  onSettingsChange: (s: ShopSettingsDTO) => void;
}) {
  const caps = getPrintCapabilities();
  // The server cannot see Bluetooth/USB or this device's saved printer, so anything
  // that depends on them is drawn only once the page is running in the browser —
  // otherwise React reports a hydration mismatch and redraws the whole page.
  const inBrowser = useInBrowser();
  const [effective, setEffective] = useState(() => mergePrintSettings(settings));
  const [ble, setBle] = useState(getBluetoothStatus());
  const [usb, setUsb] = useState(getUsbStatus());
  const [net, setNet] = useState(getNetworkStatus());
  const [netHost, setNetHost] = useState(net.host || "");
  const [netPort, setNetPort] = useState(String(net.port || 9100));
  const [bridgeUrl, setBridgeUrl] = useState(net.bridgeUrl);
  const [open, setOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [pending, start] = useTransition();
  const [jobGapMs, setJobGapMs] = useState(getJobGapMs);

  useEffect(() => {
    const next = mergePrintSettings(settings);
    setEffective(next);
    // Persist coerced SYSTEM on iPhone so prefs stop pointing at Bluetooth
    const prefs = loadPrinterPrefs();
    const raw = prefs.printMode || settings.printMode;
    if (raw !== next.printMode) {
      savePrinterPrefs({ ...prefs, printMode: next.printMode });
      onSettingsChange(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only re-sync when shop settings change
  }, [settings]);

  // Android/desktop: silent reconnect previously paired BLE printer
  useEffect(() => {
    if (!caps.bluetooth) return;
    let cancelled = false;
    (async () => {
      const res = await tryReconnectBluetoothPrinter();
      if (cancelled) return;
      setBle(getBluetoothStatus());
      if (res.ok) {
        patchLocal({ printMode: "BLUETOOTH" });
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const t = setInterval(() => {
      setBle(getBluetoothStatus());
      setUsb(getUsbStatus());
      setNet(getNetworkStatus());
    }, 2000);
    return () => clearInterval(t);
  }, []);

  const patchLocal = (patch: Parameters<typeof savePrinterPrefs>[0]) => {
    const prefs = { ...loadPrinterPrefs(), ...patch };
    savePrinterPrefs(prefs);
    const next = mergePrintSettings(settings);
    setEffective(next);
    onSettingsChange(next);
    setNet(getNetworkStatus());
  };

  const modeHint = caps.ios
    ? "iPhone · AirPrint — Bill prints, cuts, then KOT after a short delay"
    : effective.printMode === "BLUETOOTH"
      ? ble.connected
        ? `Silent BT · ${ble.deviceName}`
        : "Connect Bluetooth for silent Bill → cut → KOT"
      : effective.printMode === "USB"
        ? usb.connected
          ? `Silent USB · ${usb.deviceName}`
          : "Connect USB for silent Bill → cut → KOT"
        : effective.printMode === "NETWORK"
          ? net.configured
            ? `Silent LAN · ${net.host}:${net.port}`
            : "Set printer IP + run print bridge"
          : caps.summary;

  const renderPaperSelect = (fullWidth?: boolean) => (
    <Select
      value={effective.paperWidth}
      onValueChange={(v) => patchLocal({ paperWidth: v as PaperWidth })}
    >
      <SelectTrigger className={fullWidth ? "h-11 w-full" : "h-11 w-[100px]"}>
        <SelectValue placeholder="Paper" />
      </SelectTrigger>
      <SelectContent position="popper" className="z-[100]">
        {PAPER_WIDTH_OPTIONS.map(([width, label]) => (
          <SelectItem key={width} value={width}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  const renderModeSelect = (fullWidth?: boolean) => (
    <Select
      value={effective.printMode}
      onValueChange={(v) => patchLocal({ printMode: v as PrintMode })}
    >
      <SelectTrigger className={fullWidth ? "h-11 w-full" : "h-11 w-[150px]"}>
        <SelectValue placeholder="Mode" />
      </SelectTrigger>
      <SelectContent position="popper" className="z-[100]">
        <SelectItem value="SYSTEM">System (AirPrint / OS)</SelectItem>
        {caps.bluetooth && <SelectItem value="BLUETOOTH">Bluetooth</SelectItem>}
        {caps.usb && <SelectItem value="USB">USB (WebUSB)</SelectItem>}
        {!caps.ios && <SelectItem value="NETWORK">Wi‑Fi / Network</SelectItem>}
      </SelectContent>
    </Select>
  );

  const renderGapSelect = (fullWidth?: boolean) => (
    <Select
      value={String(jobGapMs)}
      onValueChange={(v) => {
        const ms = Number(v) || DEFAULT_JOB_GAP_MS;
        setJobGapMs(ms);
        patchLocal({ jobGapMs: ms });
      }}
    >
      <SelectTrigger
        className={fullWidth ? "h-11 w-full" : "h-11 w-[120px]"}
        aria-label="Gap after customer cut (before KOT)"
        title="Gap after customer cut (before KOT)"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" className="z-[100]">
        <SelectItem value="1500">{fullWidth ? "1.5 sec" : "KOT after 1.5s"}</SelectItem>
        <SelectItem value="3000">{fullWidth ? "3 sec (recommended)" : "KOT after 3s"}</SelectItem>
        <SelectItem value="5000">{fullWidth ? "5 sec" : "KOT after 5s"}</SelectItem>
        <SelectItem value="8000">{fullWidth ? "8 sec" : "KOT after 8s"}</SelectItem>
      </SelectContent>
    </Select>
  );

  const connectActions = (
    <>
      {effective.printMode === "BLUETOOTH" && (
        <Button
          type="button"
          variant={ble.connected ? "secondary" : "outline"}
          className="h-11 gap-1.5 w-full sm:w-auto"
          disabled={pending}
          onClick={() =>
            start(async () => {
              if (ble.connected) {
                await disconnectBluetoothPrinter();
                setBle(getBluetoothStatus());
                toast.message("Bluetooth disconnected");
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
          {ble.connected ? "BT Connected" : "Connect BT"}
        </Button>
      )}

      {effective.printMode === "USB" && (
        <Button
          type="button"
          variant={usb.connected ? "secondary" : "outline"}
          className="h-11 gap-1.5 w-full sm:w-auto"
          disabled={pending}
          onClick={() =>
            start(async () => {
              if (usb.connected) {
                await disconnectUsbPrinter();
                setUsb(getUsbStatus());
                toast.message("USB disconnected");
                return;
              }
              const res = await connectUsbPrinter();
              setUsb(getUsbStatus());
              if (!res.ok) toast.error(res.error || "USB connect failed");
              else toast.success(`Connected: ${res.name}`);
            })
          }
        >
          <Cable className="size-4" />
          {usb.connected ? "USB Connected" : "Connect USB"}
        </Button>
      )}

      {effective.printMode === "NETWORK" && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button type="button" variant="outline" className="h-11 gap-1.5 w-full sm:w-auto">
              <Wifi className="size-4" />
              {net.configured ? "Network IP" : "Set Wi‑Fi IP"}
            </Button>
          </DialogTrigger>
          <DialogContent className="max-h-[90dvh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Wi‑Fi / LAN thermal printer</DialogTitle>
            </DialogHeader>
            <div className="space-y-3 text-sm">
              <p className="text-muted-foreground">
                For raw ESC/POS over the LAN, run a local bridge on this PC:{" "}
                <code className="text-xs">npm run print:bridge</code>. Or install the printer in
                Windows/macOS and use <strong>System (USB/Wi‑Fi)</strong> mode instead.
              </p>
              <div className="grid gap-1">
                <label className="text-xs font-medium">Printer IP</label>
                <Input
                  className="h-11"
                  placeholder="192.168.1.50"
                  value={netHost}
                  onChange={(e) => setNetHost(e.target.value)}
                />
              </div>
              <div className="grid gap-1">
                <label className="text-xs font-medium">Port (usually 9100)</label>
                <Input
                  className="h-11"
                  inputMode="numeric"
                  value={netPort}
                  onChange={(e) => setNetPort(e.target.value.replace(/\D/g, "").slice(0, 5))}
                />
              </div>
              <div className="grid gap-1">
                <label className="text-xs font-medium">Local bridge URL</label>
                <Input
                  className="h-11"
                  value={bridgeUrl}
                  onChange={(e) => setBridgeUrl(e.target.value)}
                />
              </div>
              <Button
                className="h-11 w-full"
                onClick={() => {
                  patchLocal({
                    printMode: "NETWORK",
                    networkHost: netHost.trim(),
                    networkPort: Number(netPort) || 9100,
                    bridgeUrl: bridgeUrl.trim() || "http://127.0.0.1:39100/print",
                  });
                  setOpen(false);
                  toast.success("Network printer saved on this device");
                }}
              >
                Save network printer
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );

  return (
    <div className="flex items-center gap-1 sm:gap-1.5">
      {/* Paper / mode / KOT gap live in this dialog at every width so the
          header never pushes "Log out" off screen. */}
      <Dialog open={mobileOpen} onOpenChange={setMobileOpen}>
        <DialogTrigger asChild>
          <Button
            type="button"
            variant="outline"
            className="h-10 sm:h-11 gap-1.5 px-2.5 sm:px-3"
            aria-label="Printer settings"
            title={inBrowser ? modeHint : "Printer settings"}
          >
            <Printer className="size-4" />
            <span className="hidden xl:inline text-sm">Printer</span>
          </Button>
        </DialogTrigger>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Printer</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-xs text-muted-foreground">{modeHint}</p>
            <p className="text-xs rounded-md bg-emerald-50 text-emerald-900 px-2 py-1.5">
              Create Bill auto-prints: <strong>Customer</strong> → paper cut → wait{" "}
              {jobGapMs / 1000}s → <strong>KOT</strong>. No extra confirm taps in the
              app.
              {caps.ios
                ? " Safari still shows its print sheet once per ticket (Apple rule)."
                : ble.connected || usb.connected || (effective.printMode === "NETWORK" && net.configured)
                  ? " Silent ESC/POS — no browser print dialog."
                  : " Connect BT/USB (Android/Chrome) for silent printing."}
            </p>
            <div className="grid gap-2">
              <label className="text-xs font-medium">Paper</label>
              {renderPaperSelect(true)}
            </div>
            <div className="grid gap-2">
              <label className="text-xs font-medium">Mode</label>
              {renderModeSelect(true)}
            </div>
            <div className="grid gap-2">
              <label className="text-xs font-medium">Gap after customer cut (before KOT)</label>
              {renderGapSelect(true)}
            </div>
            {connectActions}
          </div>
        </DialogContent>
      </Dialog>

      {/* Wide screens: keep the one-tap connect button in the header */}
      <div className="hidden min-[1280px]:flex items-center">{inBrowser && connectActions}</div>
    </div>
  );
}
