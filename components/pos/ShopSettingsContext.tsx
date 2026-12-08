"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { getShopSettingsAction } from "@/app/actions/settings";
import type { ShopSettingsDTO } from "@/lib/types";

type ShopSettingsContextValue = {
  settings: ShopSettingsDTO | null;
  loading: boolean;
  setSettings: (s: ShopSettingsDTO | null) => void;
  refreshSettings: () => Promise<ShopSettingsDTO | null>;
};

const ShopSettingsContext = createContext<ShopSettingsContextValue | null>(null);

export function ShopSettingsProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<ShopSettingsDTO | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshSettings = useCallback(async () => {
    try {
      const s = await getShopSettingsAction();
      setSettings(s);
      return s;
    } catch {
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshSettings();
  }, [refreshSettings]);

  const value = useMemo(
    () => ({ settings, loading, setSettings, refreshSettings }),
    [settings, loading, refreshSettings]
  );

  return (
    <ShopSettingsContext.Provider value={value}>{children}</ShopSettingsContext.Provider>
  );
}

export function useShopSettings() {
  const ctx = useContext(ShopSettingsContext);
  if (!ctx) {
    throw new Error("useShopSettings must be used within ShopSettingsProvider");
  }
  return ctx;
}

/** Safe for components that may render outside provider (returns null settings). */
export function useShopSettingsOptional() {
  return useContext(ShopSettingsContext);
}
