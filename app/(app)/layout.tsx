import { AppShell } from "@/components/pos/AppShell";
import { ShopSettingsProvider } from "@/components/pos/ShopSettingsContext";

export default function AuthenticatedLayout({ children }: { children: React.ReactNode }) {
  return (
    <ShopSettingsProvider>
      <AppShell>{children}</AppShell>
    </ShopSettingsProvider>
  );
}
